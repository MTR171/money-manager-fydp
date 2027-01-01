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
_PROVIDER_LOGGER = logging.getLogger("money_manager.ai_provider")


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
    payload: Dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": 0.15,
        "max_tokens": safe_max_tokens,
    }
    if tools:
        payload["tools"] = tools
        payload["tool_choice"] = "auto"

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    resp = client.post(_GROQ_ENDPOINT, headers=headers, json=payload)
    if resp.status_code >= 400:
        err = RuntimeError(f"Groq HTTP {resp.status_code}")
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
    return re.sub(r"^```(?:json)?\s*|\s*```$", "", (raw or "").strip(), flags=re.IGNORECASE).strip()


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
    convo_text = "\n".join(
        f"{m.get('role', 'user').upper()}: {m.get('content', '')}"
        for m in messages
        if m.get("role") != "system" and (m.get("content") or m.get("tool_calls"))
    )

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
            "You may respond with EITHER:\n"
            "1. Strict JSON: {\"tool_calls\":[{\"name\":\"<tool>\",\"arguments\":{...}}],\"content\":\"\"}\n"
            "2. Strict JSON: {\"tool_calls\":[],\"content\":\"<final concise answer>\"}\n"
            f"AVAILABLE_TOOLS:{json.dumps(compact_tools, ensure_ascii=False, separators=(',', ':'))}"
        )
        raw_out, model_used = gemini_caller(
            input_data=convo_text or "Hello",
            system_instruction=wrapped_system,
            max_output_tokens=max_tokens,
            timeout_s=timeout_s,
        )
        cleaned = _strip_json_fences(raw_out)
        parsed: Optional[Dict[str, Any]] = None
        if cleaned.startswith("{"):
            try:
                obj = json.loads(cleaned)
                if isinstance(obj, dict) and ("tool_calls" in obj or "content" in obj):
                    parsed = obj
            except Exception:
                parsed = None
        if parsed is not None:
            tcs: List[Dict[str, Any]] = []
            for idx, tc in enumerate(parsed.get("tool_calls") or [], start=1):
                if isinstance(tc, dict) and tc.get("name"):
                    args = tc.get("arguments")
                    tcs.append({
                        "id": str(tc.get("id") or f"gem_tc_{idx}"),
                        "name": str(tc["name"]).strip(),
                        "arguments": args if isinstance(args, dict) else {},
                    })
            return {
                "content": str(parsed.get("content") or "").strip(),
                "tool_calls": tcs,
                "provider": "gemini",
                "model_used": model_used,
            }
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
            _PROVIDER_LOGGER.warning(json.dumps(log_payload))
            if next_prov is not None:
                continue

    assert last_error is not None
    raise last_error
