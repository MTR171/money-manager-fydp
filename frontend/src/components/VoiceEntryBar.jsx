import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Mic, Square, X, Sparkles, Loader2, AlertCircle } from 'lucide-react';
import { aiAPI } from '../api/client';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';

const getClientIsoDate = () => {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};

const mapParseError = (err) => {
  const detail = err?.response?.data?.detail;
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (err?.isOfflineError || !err?.response) {
    return 'Network unavailable. Please reconnect to parse entries.';
  }
  return 'Could not parse entries right now. Please check your text and try again.';
};

export default function VoiceEntryBar({
  onParsed,
  disabled = false,
  autoFocus = false,
  initialValue = '',
}) {
  const [text, setText] = useState(initialValue);
  const [lang, setLang] = useState('bn'); // 'bn' | 'en'
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState('');

  const textareaRef = useRef(null);

  const handleTranscribed = useCallback((transcript) => {
    const clean = String(transcript || '').trim();
    if (!clean) return;
    setError('');
    setText((prev) => {
      const base = prev.trim();
      return base ? `${base} ${clean}` : clean;
    });
    textareaRef.current?.focus();
  }, []);

  const {
    isRecording,
    isTranscribing,
    recordSeconds,
    maxSeconds,
    error: voiceError,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError: clearVoiceError,
  } = useVoiceRecorder({
    language: lang,
    maxSeconds: 25,
    onTranscribed: handleTranscribed,
  });

  useEffect(() => {
    if (autoFocus && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [autoFocus]);

  // Auto-grow textarea softly for multiline Bangla/Banglish entry
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text]);

  const parseText = useCallback(async (rawText) => {
    if (isRecording) stopRecording();
    const cleaned = (rawText ?? text).trim();
    if (!cleaned || parsing || disabled || isTranscribing) return;
    setError('');
    clearVoiceError();
    setParsing(true);
    try {
      const res = await aiAPI.parseEntries({
        text: cleaned,
        client_date: getClientIsoDate(),
        timezone: 'Asia/Dhaka',
      });
      if (res.data?.items?.length > 0) {
        onParsed?.(res.data, cleaned);
        setText('');
      } else {
        setError('কোনো লেনদেন পাওয়া যায়নি। পরিমাণসহ পরিষ্কারভাবে লিখুন।');
      }
    } catch (err) {
      setError(mapParseError(err));
    } finally {
      setParsing(false);
    }
  }, [clearVoiceError, disabled, isRecording, isTranscribing, onParsed, parsing, stopRecording, text]);

  const activeError = error || voiceError;
  const busy = parsing || isTranscribing;

  return (
    <div className="rounded-2xl border border-white/10 bg-[#121A17] p-3 space-y-2.5 text-slate-100 shadow-sm">
      {/* Header row with compact BN/EN toggle */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
          <Sparkles size={13} strokeWidth={2} className="text-[#34D399]" aria-hidden="true" />
          <span>{lang === 'bn' ? 'ভয়েস বা টেক্সটে একাধিক খরচ লিখুন' : 'Voice or multi-entry quick log'}</span>
        </div>

        <div className="inline-flex rounded-lg border border-white/10 bg-[#0B0F0E] p-0.5">
          {[
            { code: 'bn', label: 'BN' },
            { code: 'en', label: 'EN' },
          ].map((opt) => (
            <button
              key={opt.code}
              type="button"
              disabled={isRecording || busy}
              onClick={() => setLang(opt.code)}
              aria-label={`Set voice language to ${opt.label}`}
              className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition-colors ${
                lang === opt.code
                  ? 'bg-[#10B981] text-[#052016]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Multiline input (16px on mobile prevents iOS Safari zoom) */}
      <textarea
        ref={textareaRef}
        rows={2}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (error) setError('');
          if (voiceError) clearVoiceError();
        }}
        disabled={disabled || busy}
        placeholder={lang === 'bn' ? 'উদা: রিকশা ৬০, নাস্তা ৩৫০ বিকাশে, রফিককে ৫০০ ধার' : 'Ex: rickshaw 60, lunch 180 bkash, lent 500 to Rafiq'}
        className="w-full resize-none rounded-xl border border-white/[0.08] bg-[#18221E] px-3 py-2.5 text-[16px] leading-snug text-white placeholder:text-slate-400/80 focus:border-emerald-400/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:opacity-60"
      />

      {/* Live recording feedback */}
      {isRecording && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500 animate-pulse shrink-0" />
            <span className="truncate font-medium tabular-nums">
              {lang === 'bn'
                ? `রেকর্ডিং… ${String(recordSeconds).padStart(2, '0')}s / ${maxSeconds}s`
                : `Recording… ${String(recordSeconds).padStart(2, '0')}s / ${maxSeconds}s`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={cancelRecording}
              aria-label="Cancel voice recording"
              className="rounded-lg p-1 text-rose-200/80 hover:bg-white/10 hover:text-white"
            >
              <X size={14} />
            </button>
            <button
              type="button"
              onClick={stopRecording}
              aria-label="Stop recording"
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-400"
            >
              <Square size={10} fill="currentColor" />
              <span>Stop</span>
            </button>
          </div>
        </div>
      )}

      {/* Transcribing / Parsing feedback */}
      {busy && !isRecording && (
        <div className="rounded-xl border border-emerald-500/25 bg-[#0B0F0E]/70 px-3 py-2.5 space-y-2 animate-pulse" aria-live="polite">
          <div className="flex items-center gap-2 text-[11px] font-medium text-emerald-300">
            <Loader2 size={13} className="animate-spin" />
            <span>
              {isTranscribing
                ? (lang === 'bn' ? 'ভয়েস টেক্সটে রূপান্তর করা হচ্ছে…' : 'Transcribing audio…')
                : (lang === 'bn' ? 'এন্ট্রি বিশ্লেষণ করা হচ্ছে…' : 'Parsing entries…')}
            </span>
          </div>
          <div className="h-2.5 w-4/5 rounded-full bg-white/10" />
        </div>
      )}

      {activeError && (
        <div className="flex items-start gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
          <AlertCircle size={13} className="shrink-0 mt-0.5 text-amber-300" />
          <span>{activeError}</span>
        </div>
      )}

      {/* Action Row: Mic + Clear + Explicit Parse Button */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled || busy}
            onClick={isRecording ? stopRecording : startRecording}
            aria-label={isRecording ? 'Stop voice input' : 'Start voice input'}
            aria-pressed={isRecording}
            style={{ touchAction: 'manipulation' }}
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-all active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
              isRecording
                ? 'border-rose-400 bg-rose-500 text-white shadow-[0_0_16px_rgba(244,63,94,0.45)]'
                : 'border-white/10 bg-[#18221E] text-emerald-300 hover:border-emerald-400/45 hover:bg-[#1E2B26]'
            } disabled:opacity-50`}
          >
            {isTranscribing ? (
              <Loader2 size={16} className="animate-spin" />
            ) : isRecording ? (
              <Square size={15} fill="currentColor" />
            ) : (
              <Mic size={17} strokeWidth={1.75} />
            )}
          </button>

          {text.trim().length > 0 && !isRecording && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setText('');
                setError('');
                clearVoiceError();
              }}
              aria-label="Clear text"
              className="rounded-xl px-2.5 py-2 text-[11px] font-medium text-slate-400 hover:bg-white/5 hover:text-white"
            >
              Clear
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={!text.trim() || busy || disabled || isRecording}
          onClick={() => parseText()}
          style={{ touchAction: 'manipulation' }}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#10B981] px-4 text-xs font-bold text-[#052016] shadow-[0_4px_14px_rgba(16,185,129,0.28)] transition-all hover:bg-[#34D399] active:scale-95 disabled:opacity-45 disabled:shadow-none focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
        >
          {parsing ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} strokeWidth={2.2} />}
          <span>{lang === 'bn' ? 'বিশ্লেষণ করো' : 'Parse'}</span>
        </button>
      </div>
    </div>
  );
}
