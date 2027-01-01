"""
ai_provider.py — Layer 2 Provider-Agnostic Fast LLM Adapter (Groq / Gemini / Auto).

Design guarantees:
- Zero extra SDK packages: uses installed `httpx.Client` singleton for Groq's
  OpenAI-compatible chat-completions API (with native tool calling) and delegates
  Gemini fallback to the existing cached client in `routers.ai_routes`.
- Env-configurable (names only; zero hardcoded secrets or deprecated model IDs):
    AI_PROVIDER = "auto" | "groq" | "gemini"   (default "auto")
    GROQ_API_KEY = optional
    GROQ_MODEL   = optional (defaults to "llama-3.3-70b-versatile")
    GEMINI_API_KEY / GEMINI_MODEL / GEMINI_FALLBACK_MODEL (existing)
- Hard 9s Gemini cutoff, 15s Groq timeout, guaranteed fallback on timeout / 429 / 5xx / network error.
- Logs compact timing & scrubbed fallback reason metadata ONLY (never secrets or user payloads).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
import time
import traceback
from typing import Any, Callable, Dict, List, Optional, Tuple

import httpx

_GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions"
_DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile"
_GEMINI_MAX_TIMEOUT_S = 9.0
_GROQ_TIMEOUT_S = 15.0
_MAX_OUTPUT_TOKENS_CAP = 700
_PLACEHOLDER_KEYS = {"", "PASTE_MY_KEY_HERE", "YOUR_GROQ_API_KEY", "YOUR_GEMINI_API_KEY", "your-api-key-here"}
_GROQ_CLIENT_CACHE: Dict[str, httpx.Client] = {}
_GROQ_CLIENT_LOCK = threading.Lock()
_USAGE_LOCK = threading.Lock()
_AI_USAGE_MEM: Dict[str, int] = {"gemini": 0, "groq": 0}
_PROVIDER_LOGGER = logging.getLogger("money_manager.ai_provider")


def record_ai_usage(provider: str, db: Any = None) -> None:
    """Best-effort lightweight Gemini vs Groq usage counter (mem + optional SystemMeta persistence)."""
    key = (provider or "").strip().lower()
    if key not in ("gemini", "groq"):
        return
    with _USAGE_LOCK:
        _AI_USAGE_MEM[key] = _AI_USAGE_MEM.get(key, 0) + 1
    if db is not None:
        meta_key = f"ai_usage_{key}"
        try:
            from models import SystemMeta
            row = db.query(SystemMeta).filter(SystemMeta.key == meta_key).first()
            if row:
                try:
                    cur = int(row.value or 0)
                except (ValueError, TypeError):
                    cur = 0
                row.value = str(cur + 1)
            else:
                db.add(SystemMeta(key=meta_key, value="1"))
            db.commit()
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass


def get_ai_usage_counts(db: Any = None) -> Dict[str, int]:
    """Return cumulative Gemini vs Groq invocation counts without exposing user payloads."""
    with _USAGE_LOCK:
        counts = {"gemini": int(_AI_USAGE_MEM.get("gemini", 0)), "groq": int(_AI_USAGE_MEM.get("groq", 0))}
    if db is not None:
        try:
            from models import SystemMeta
            rows = db.query(SystemMeta).filter(SystemMeta.key.in_(["ai_usage_gemini", "ai_usage_groq"])).all()
            for r in rows:
                prov = "gemini" if r.key == "ai_usage_gemini" else "groq"
                try:
                    db_val = int(r.value or 0)
                except (ValueError, TypeError):
                    db_val = 0
                counts[prov] = max(counts[prov], db_val)
        except Exception:
            pass
    counts["total"] = counts["gemini"] + counts["groq"]
    return counts


def _scrub_secret(msg: Any, *secrets: str) -> str:
    """Return a compact, single-line error reason with API keys redacted."""
    text = str(msg or "")
    for secret in secrets:
        if secret and len(secret) >= 6:
            text = text.replace(secret, "[REDACTED]")
    text = " ".join(text.split())
    return text[:240]


def get_ai_provider_config() -> Dict[str, str]:
    """Read AI provider config names from environment without ever logging values."""
    provider = (os.getenv("AI_PROVIDER") or "auto").strip().lower()
    if provider not in ("auto", "groq", "gemini"):
        provider = "auto"
    groq_key = (os.getenv("GROQ_API_KEY") or "").strip()
    groq_model = (os.getenv("GROQ_MODEL") or _DEFAULT_GROQ_MODEL).strip() or _DEFAULT_GROQ_MODEL
    gemini_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    gemini_model = (os.getenv("GEMINI_MODEL") or "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
    return {
        "provider": provider,
        "groq_key": "" if groq_key in _PLACEHOLDER_KEYS else groq_key,
        "groq_model": groq_model,
        "gemini_key": "" if gemini_key in _PLACEHOLDER_KEYS else gemini_key,
        "gemini_model": gemini_model,
    }


def _get_groq_client(timeout_s: float = _GROQ_TIMEOUT_S) -> httpx.Client:
    """Return a cached singleton httpx.Client for Groq API calls."""
    bucket = f"groq:{int(timeout_s)}"
    with _GROQ_CLIENT_LOCK:
        cached = _GROQ_CLIENT_CACHE.get(bucket)
        if cached is not None and not cached.is_closed:
            return cached
        client = httpx.Client(
            timeout=httpx.Timeout(timeout_s, connect=5.0),
            limits=httpx.Limits(max_connections=10, max_keepalive_connections=5),
        )
        _GROQ_CLIENT_CACHE[bucket] = client
        return client


def _resolve_provider_order(cfg: Dict[str, str]) -> List[str]:
    mode = cfg["provider"]
    has_groq = bool(cfg["groq_key"] and cfg["groq_model"])
    has_gemini = bool(cfg["gemini_key"])
    if mode == "groq":
        order = ["groq"]
        if has_gemini:
            order.append("gemini")
        return order
    if mode == "gemini":
        order = ["gemini"]
        if has_groq:
            order.append("groq")
        return order
    # auto: prefer Groq when BOTH key & env-configured model are present, else Gemini
    if has_groq:
        return ["groq", "gemini"]
    return ["gemini"]


def _is_transient_or_retryable_status(code: int) -> bool:
    return code in (408, 429, 500, 502, 503, 504)


def _sanitize_groq_messages(
    messages: List[Dict[str, Any]],
    tools: Optional[List[Dict[str, Any]]],
) -> Tuple[List[Dict[str, Any]], Optional[List[Dict[str, Any]]]]:
    """
    Guarantee Groq OpenAI-compatible message roles/content are strictly valid:
    - When `tools` is None OR messages contain Gemini-originated `gem_tc_` tool IDs,
      flatten tool turns into plain `system`/`user`/`assistant` string messages and disable tools.
    - When Groq native `tool_calls` are present, send `content: None` instead of `""`.
    """
    has_non_groq_tool_id = any(
        str(m.get("tool_call_id") or "").startswith("gem_tc_")
        or any(str(tc.get("id") or "").startswith("gem_tc_") for tc in (m.get("tool_calls") or []))
        for m in messages
    )
    if not tools or has_non_groq_tool_id:
        sys_msgs = [
            {"role": "system", "content": str(m.get("content") or "")}
            for m in messages
            if str(m.get("role") or "").lower() == "system" and str(m.get("content") or "").strip()
        ]
        flat = _flatten_messages_for_synthesis(messages)
        return sys_msgs + flat, None

    cleaned: List[Dict[str, Any]] = []
    for m in messages:
        role = str(m.get("role") or "user").lower()
        if role == "tool":
            cleaned.append({
                "role": "tool",
                "tool_call_id": str(m.get("tool_call_id") or "tc_1"),
                "name": str(m.get("name") or "tool"),
                "content": str(m.get("content") or "{}"),
            })
        elif role == "assistant" and m.get("tool_calls"):
            raw_content = str(m.get("content") or "").strip()
            cleaned.append({
                "role": "assistant",
                "content": raw_content if raw_content else None,
                "tool_calls": m["tool_calls"],
            })
        else:
            mapped_role = role if role in ("system", "user", "assistant") else "user"
            content = str(m.get("content") or "").strip()
            if content:
                cleaned.append({"role": mapped_role, "content": content})
    return cleaned, tools


def _call_groq_chat(
    *,
    messages: List[Dict[str, Any]],
    tools: Optional[List[Dict[str, Any]]],
    api_key: str,
    model: str,
    timeout_s: float = _GROQ_TIMEOUT_S,
    max_tokens: int = _MAX_OUTPUT_TOKENS_CAP,
) -> Dict[str, Any]:
    """Single Groq OpenAI-compatible chat-completions call with tool-calling support."""
    client = _get_groq_client(timeout_s=timeout_s)
    safe_max_tokens = min(int(max_tokens or _MAX_OUTPUT_TOKENS_CAP), _MAX_OUTPUT_TOKENS_CAP)
    safe_messages, safe_tools = _sanitize_groq_messages(messages, tools)
    payload: Dict[str, Any] = {
        "model": model,
        "messages": safe_messages,
        "temperature": 0.15,
        "max_tokens": safe_max_tokens,
    }
    if safe_tools:
        payload["tools"] = safe_tools
        payload["tool_choice"] = "auto"

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    resp = client.post(_GROQ_ENDPOINT, headers=headers, json=payload)
    if resp.status_code >= 400:
        body_snippet = _scrub_secret(resp.text[:300], api_key)
        err = RuntimeError(f"Groq HTTP {resp.status_code}: {body_snippet}" if body_snippet else f"Groq HTTP {resp.status_code}")
        setattr(err, "status_code", resp.status_code)
        raise err

    data = resp.json()
    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError("Groq returned empty choices")
    message = choices[0].get("message") or {}
    content = (message.get("content") or "").strip()
    tool_calls: List[Dict[str, Any]] = []
    for tc in (message.get("tool_calls") or []):
        fn = tc.get("function") or {}
        name = str(fn.get("name") or "").strip()
        raw_args = fn.get("arguments") or "{}"
        try:
            args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args)
        except Exception:
            args = {}
        if name:
            tool_calls.append({
                "id": str(tc.get("id") or f"tc_{hashlib.md5(name.encode()).hexdigest()[:6]}"),
                "name": name,
                "arguments": args if isinstance(args, dict) else {},
            })
    return {
        "content": content,
        "tool_calls": tool_calls,
        "provider": "groq",
        "model_used": data.get("model") or model,
        "raw_assistant_message": message,
    }


def _strip_json_fences(raw: str) -> str:
    """Strip full or partial markdown code fences (including stray trailing backticks)."""
    text = (raw or "").strip()
    # Strip leading fence like ```json, ```JSON, ``, `
    text = re.sub(r"^\s*`{1,}\s*(?:json)?\s*", "", text, flags=re.IGNORECASE)
    # Strip trailing fence like ```, ``, `
    text = re.sub(r"\s*`{1,}\s*$", "", text)
    return text.strip()


def _parse_tool_args(raw_args: Any) -> Dict[str, Any]:
    if isinstance(raw_args, dict):
        return raw_args
    if isinstance(raw_args, str):
        try:
            obj = json.loads(raw_args)
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return {}


def _is_envelope_dict(obj: Any) -> bool:
    return isinstance(obj, dict) and ("tool_calls" in obj or "content" in obj)


def extract_tool_call_envelope(raw: str) -> Optional[Dict[str, Any]]:
    """
    Robustly extract the first valid JSON envelope containing `tool_calls` (preferred)
    or `content` from raw LLM text, tolerating full/partial markdown fences, stray
    trailing backticks, and surrounding prose.
    """
    if not raw:
        return None

    candidates: List[str] = []
    stripped = _strip_json_fences(raw)
    if stripped:
        candidates.append(stripped)
    raw_trimmed = raw.strip()
    if raw_trimmed and raw_trimmed != stripped:
        candidates.append(raw_trimmed)

    # 1. Direct full-string parse
    for cand in candidates:
        if cand.startswith("{"):
            try:
                obj = json.loads(cand)
                if _is_envelope_dict(obj):
                    return obj
            except Exception:
                pass

    # 2. Balanced JSON scan via raw_decode starting at every '{'
    decoder = json.JSONDecoder()
    first_content_only: Optional[Dict[str, Any]] = None
    for cand in candidates:
        search_from = 0
        while True:
            brace_idx = cand.find("{", search_from)
            if brace_idx < 0:
                break
            try:
                obj, _end_idx = decoder.raw_decode(cand, brace_idx)
                if isinstance(obj, dict) and "tool_calls" in obj:
                    return obj
                if first_content_only is None and isinstance(obj, dict) and "content" in obj:
                    first_content_only = obj
            except Exception:
                pass
            search_from = brace_idx + 1

    if first_content_only is not None:
        return first_content_only

    # 3. Regex fallback targeting a `"tool_calls"` JSON block with stray text/backticks
    for cand in candidates:
        m = re.search(r'(\{\s*"tool_calls"\s*:.*\})', cand, flags=re.DOTALL)
        if m:
            snippet = m.group(1)
            for trim_end in range(len(snippet), 0, -1):
                if snippet[trim_end - 1] != "}":
                    continue
                try:
                    obj = json.loads(snippet[:trim_end])
                    if isinstance(obj, dict) and "tool_calls" in obj:
                        return obj
                except Exception:
                    continue
                if len(snippet) - trim_end > 200:
                    break

    return None


def looks_like_raw_tool_json(text: str) -> bool:
    """Return True if `text` contains a raw `tool_calls` JSON payload that must never leak to UI."""
    if not text:
        return False
    env = extract_tool_call_envelope(text)
    if isinstance(env, dict) and "tool_calls" in env:
        return True
    cleaned = _strip_json_fences(text)
    if re.search(r'"tool_calls"\s*:\s*\[', cleaned):
        return True
    return False


def _flatten_messages_for_synthesis(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Convert a multi-role conversation (possibly containing tool_calls / tool messages)
    into plain system/user/assistant turns safe for `tools=None` Groq synthesis.
    """
    flat: List[Dict[str, Any]] = []
    for m in messages:
        role = str(m.get("role") or "user").lower()
        if role == "system":
            continue
        if role == "tool":
            t_name = str(m.get("name") or "tool")
            t_content = str(m.get("content") or "{}")
            flat.append({
                "role": "user",
                "content": f"[Tool Result: {t_name}] {t_content}\nUse these exact numbers to answer the user concisely without outputting JSON or tool_calls.",
            })
            continue
        content = str(m.get("content") or "").strip()
        if role == "assistant" and not content and m.get("tool_calls"):
            continue
        if role == "assistant" and looks_like_raw_tool_json(content):
            continue
        if content:
            flat.append({"role": "assistant" if role == "assistant" else "user", "content": content})
    return flat


def synthesize_reply_with_groq(
    *,
    messages: List[Dict[str, Any]],
    system_instruction: str,
    max_tokens: int = _MAX_OUTPUT_TOKENS_CAP,
) -> Optional[Dict[str, Any]]:
    """
    Hard guardrail helper: synthesize a clean human-readable answer via Groq
    (`llama-3.3-70b-versatile` by default) with `tools=None` when Gemini leaked
    or stalled on raw tool_calls JSON.
    """
    cfg = get_ai_provider_config()
    if not cfg["groq_key"] or not cfg["groq_model"]:
        return None
    clean_turns = _flatten_messages_for_synthesis(messages)
    if not clean_turns:
        return None
    synth_system = (
        f"{system_instruction}\n\n"
        "IMPORTANT: Respond in natural human-readable Bangla, Banglish, or English matching the user. "
        "Do NOT output JSON, code fences, or `tool_calls`."
    )
    groq_messages = [{"role": "system", "content": synth_system}] + clean_turns
    t0 = time.perf_counter()
    try:
        res = _call_groq_chat(
            messages=groq_messages,
            tools=None,
            api_key=cfg["groq_key"],
            model=cfg["groq_model"],
            timeout_s=_GROQ_TIMEOUT_S,
            max_tokens=min(int(max_tokens or _MAX_OUTPUT_TOKENS_CAP), _MAX_OUTPUT_TOKENS_CAP),
        )
        reply = str(res.get("content") or "").strip()
        if not reply or looks_like_raw_tool_json(reply):
            return None
        res["content"] = reply
        res["llm_ms"] = int((time.perf_counter() - t0) * 1000)
        res["fallback_used"] = True
        return res
    except Exception as exc:
        safe_reason = _scrub_secret(str(exc) or exc.__class__.__name__, cfg["groq_key"], cfg["gemini_key"])
        _PROVIDER_LOGGER.warning(json.dumps({
            "event": "ai_raw_json_guard_groq_failed",
            "error_type": exc.__class__.__name__,
            "reason": safe_reason,
        }, default=str))
        return None


def _call_gemini_agent_turn(
    *,
    messages: List[Dict[str, Any]],
    system_instruction: str,
    tools: Optional[List[Dict[str, Any]]],
    gemini_caller: Callable[..., Tuple[str, str]],
    max_tokens: int = 420,
    timeout_s: float = 10.0,
) -> Dict[str, Any]:
    """
    Invoke existing cached Gemini client via `gemini_caller` using a compact JSON tool-call
    envelope when tools are supplied, keeping full compatibility across google-genai versions.
    """
    convo_lines: List[str] = []
    for m in messages:
        role = str(m.get("role") or "user").upper()
        if role == "SYSTEM":
            continue
        content = str(m.get("content") or "").strip()
        if role == "TOOL":
            t_name = str(m.get("name") or "tool")
            convo_lines.append(f"TOOL({t_name}): {content}")
        elif content:
            convo_lines.append(f"{role}: {content}")
        elif m.get("tool_calls"):
            names = [
                str((tc.get("function") or {}).get("name") or tc.get("name") or "")
                for tc in m.get("tool_calls") or []
            ]
            names = [n for n in names if n]
            if names:
                convo_lines.append(f"{role}: [called {', '.join(names)}]")
    convo_text = "\n".join(convo_lines)

    if tools:
        compact_tools = [
            {
                "name": t["function"]["name"],
                "desc": t["function"].get("description", ""),
                "params": list((t["function"].get("parameters", {}).get("properties") or {}).keys()),
            }
            for t in tools
            if "function" in t
        ]
        wrapped_system = (
            f"{system_instruction}\n\n"
            "TOOL_CALLING_PROTOCOL:\n"
            "Respond with raw JSON only (NO markdown code fences, NO backticks):\n"
            "1. {\"tool_calls\":[{\"name\":\"<tool>\",\"arguments\":{...}}],\"content\":\"\"}\n"
            "2. {\"tool_calls\":[],\"content\":\"<final concise answer>\"}\n"
            f"AVAILABLE_TOOLS:{json.dumps(compact_tools, ensure_ascii=False, separators=(',', ':'), default=str)}"
        )
        raw_out, model_used = gemini_caller(
            input_data=convo_text or "Hello",
            system_instruction=wrapped_system,
            max_output_tokens=max_tokens,
            timeout_s=timeout_s,
        )
        parsed = extract_tool_call_envelope(raw_out)
        if parsed is not None:
            tcs: List[Dict[str, Any]] = []
            for idx, tc in enumerate(parsed.get("tool_calls") or [], start=1):
                if isinstance(tc, dict) and tc.get("name"):
                    tcs.append({
                        "id": str(tc.get("id") or f"gem_tc_{idx}"),
                        "name": str(tc["name"]).strip(),
                        "arguments": _parse_tool_args(tc.get("arguments")),
                    })
            clean_content = str(parsed.get("content") or "").strip()
            # Never leak nested raw tool_calls JSON in content field
            if not tcs and looks_like_raw_tool_json(clean_content):
                raise RuntimeError("Malformed tool_calls JSON returned in content field")
            return {
                "content": clean_content,
                "tool_calls": tcs,
                "provider": "gemini",
                "model_used": model_used,
            }
        # Never leak unparseable raw tool_calls JSON to the user — trigger provider fallback
        if looks_like_raw_tool_json(raw_out):
            raise RuntimeError("Unparseable raw tool_calls JSON returned by Gemini")
        # Plain text fallback (e.g. if model skipped JSON envelope)
        return {
            "content": (raw_out or "").strip(),
            "tool_calls": [],
            "provider": "gemini",
            "model_used": model_used,
        }

    raw_out, model_used = gemini_caller(
        input_data=convo_text or "Hello",
        system_instruction=system_instruction,
        max_output_tokens=max_tokens,
        timeout_s=timeout_s,
    )
    if looks_like_raw_tool_json(raw_out):
        raise RuntimeError("Raw tool_calls JSON returned when tools were disabled")
    return {
        "content": (raw_out or "").strip(),
        "tool_calls": [],
        "provider": "gemini",
        "model_used": model_used,
    }


def run_agent_llm_turn(
    *,
    messages: List[Dict[str, Any]],
    system_instruction: str,
    tools: Optional[List[Dict[str, Any]]],
    gemini_caller: Callable[..., Tuple[str, str]],
    max_tokens: int = _MAX_OUTPUT_TOKENS_CAP,
    timeout_s: float = _GEMINI_MAX_TIMEOUT_S,
) -> Dict[str, Any]:
    """
    Execute one provider-agnostic agent turn with automatic fallback on
    timeout / 429 / transient 5xx / network errors.
    Gemini is strictly capped at 9.0s; Groq receives a 15.0s budget.
    """
    cfg = get_ai_provider_config()
    order = _resolve_provider_order(cfg)
    safe_max_tokens = min(int(max_tokens or _MAX_OUTPUT_TOKENS_CAP), _MAX_OUTPUT_TOKENS_CAP)
    gemini_timeout_s = min(float(timeout_s or _GEMINI_MAX_TIMEOUT_S), _GEMINI_MAX_TIMEOUT_S)
    last_error: Optional[Exception] = None
    fallback_used = False

    for idx, prov in enumerate(order):
        t0 = time.perf_counter()
        try:
            if prov == "groq":
                if not cfg["groq_key"] or not cfg["groq_model"]:
                    raise RuntimeError("Groq provider unavailable (missing GROQ_API_KEY)")
                groq_messages = [{"role": "system", "content": system_instruction}] + [
                    m for m in messages if m.get("role") != "system"
                ]
                res = _call_groq_chat(
                    messages=groq_messages,
                    tools=tools,
                    api_key=cfg["groq_key"],
                    model=cfg["groq_model"],
                    timeout_s=_GROQ_TIMEOUT_S,
                    max_tokens=safe_max_tokens,
                )
            else:
                res = _call_gemini_agent_turn(
                    messages=messages,
                    system_instruction=system_instruction,
                    tools=tools,
                    gemini_caller=gemini_caller,
                    max_tokens=safe_max_tokens,
                    timeout_s=gemini_timeout_s,
                )

            res["llm_ms"] = int((time.perf_counter() - t0) * 1000)
            res["fallback_used"] = fallback_used or idx > 0
            record_ai_usage(prov)
            return res
        except Exception as exc:
            last_error = exc
            fallback_used = True
            code = getattr(exc, "status_code", None)
            raw_reason = getattr(exc, "detail", None) or str(exc) or exc.__class__.__name__
            safe_reason = _scrub_secret(raw_reason, cfg["groq_key"], cfg["gemini_key"])
            next_prov = order[idx + 1] if idx + 1 < len(order) else None
            log_payload = {
                "event": "ai_provider_fallback",
                "failed_provider": prov,
                "fallback_to": next_prov,
                "status_code": code,
                "error_type": exc.__class__.__name__,
                "reason": safe_reason,
                "will_fallback": next_prov is not None,
            }
            _PROVIDER_LOGGER.warning(json.dumps(log_payload, default=str))
            if next_prov is None:
                _PROVIDER_LOGGER.error(_scrub_secret(traceback.format_exc(), cfg["groq_key"], cfg["gemini_key"]))
            if next_prov is not None:
                continue

    assert last_error is not None
    raise last_error
