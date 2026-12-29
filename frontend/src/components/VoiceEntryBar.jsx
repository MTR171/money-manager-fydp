import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Mic, Square, X, Sparkles, Loader2, AlertCircle } from 'lucide-react';
import { aiAPI } from '../api/client';

const MAX_RECORD_SECONDS = 20;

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

const getSpeechRecognitionCtor = () => {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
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
  const [lang, setLang] = useState('bn-BD'); // 'bn-BD' | 'en-US'
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');

  // Recording states: 'idle' | 'speech' | 'audio'
  const [recordMode, setRecordMode] = useState('idle');
  const [interimText, setInterimText] = useState('');
  const [recordSeconds, setRecordSeconds] = useState(0);

  const textareaRef = useRef(null);
  const recognitionRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const chunksRef = useRef([]);
  const cancelAudioRef = useRef(false);
  const timerRef = useRef(null);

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

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setRecordSeconds(0);
  }, []);

  const stopMediaStream = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  }, []);

  const cleanupRecording = useCallback(() => {
    stopTimer();
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore stopped recognition errors
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        cancelAudioRef.current = true;
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore
      }
    }
    mediaRecorderRef.current = null;
    stopMediaStream();
    setRecordMode('idle');
    setInterimText('');
  }, [stopMediaStream, stopTimer]);

  useEffect(() => cleanupRecording, [cleanupRecording]);

  const parseText = useCallback(async (rawText) => {
    const cleaned = (rawText ?? text).trim();
    if (!cleaned || parsing || disabled) return;
    setError('');
    setHint('');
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
        setError('কোনো লেনদেন পাওয়া যায়নি। পরিমাণসহ পরিষ্কারভাবে লিখুন।');
      }
    } catch (err) {
      setError(mapParseError(err));
    } finally {
      setParsing(false);
    }
  }, [disabled, onParsed, parsing, text]);

  const uploadAudioBlob = useCallback(async (blob, mimeType) => {
    if (!blob || blob.size === 0) return;
    setError('');
    setParsing(true);
    try {
      const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('wav') ? 'wav' : 'webm';
      const fd = new FormData();
      fd.append('audio', blob, `voice-entry.${ext}`);
      fd.append('client_date', getClientIsoDate());
      fd.append('timezone', 'Asia/Dhaka');
      fd.append('language', lang);
      const res = await aiAPI.parseVoice(fd);
      if (res.data?.items?.length > 0) {
        onParsed?.(res.data, res.data?.transcript || '');
      } else {
        setError('ভয়েস ক্লিপ থেকে কোনো লেনদেন পাওয়া যায়নি।');
      }
    } catch (err) {
      setError(mapParseError(err));
    } finally {
      setParsing(false);
    }
  }, [lang, onParsed]);

  const startMediaRecorderFallback = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('এই ব্রাউজারে ভয়েস রেকর্ডিং সাপোর্ট করছে না। অনুগ্রহ করে টাইপ করুন।');
      return;
    }

    setError('');
    setHint('ভয়েস রেকর্ড হচ্ছে (সর্বোচ্চ ২০ সেকেন্ড)… থামাতে স্টপ চাপুন।');
    cancelAudioRef.current = false;
    chunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg'];
      const chosenType = preferredTypes.find((t) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t)) || '';
      const recorder = chosenType ? new MediaRecorder(stream, { mimeType: chosenType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        stopTimer();
        stopMediaStream();
        const wasCancelled = cancelAudioRef.current;
        cancelAudioRef.current = false;
        const mime = recorder.mimeType || chosenType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: mime });
        chunksRef.current = [];
        mediaRecorderRef.current = null;
        setRecordMode('idle');
        setHint('');
        if (!wasCancelled && blob.size > 0) {
          uploadAudioBlob(blob, mime);
        }
      };

      recorder.start();
      setRecordMode('audio');
      setRecordSeconds(0);
      timerRef.current = setInterval(() => {
        setRecordSeconds((prev) => {
          const next = prev + 1;
          if (next >= MAX_RECORD_SECONDS) {
            if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
              mediaRecorderRef.current.stop();
            }
            return MAX_RECORD_SECONDS;
          }
          return next;
        });
      }, 1000);
    } catch (err) {
      stopMediaStream();
      setRecordMode('idle');
      setHint('');
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        setError('মাইক্রোফোন পারমিশন বন্ধ আছে। ব্রাউজার সেটিংস থেকে চালু করুন বা টাইপ করুন।');
      } else {
        setError('মাইক্রোফোন চালু করা যায়নি। অনুগ্রহ করে টাইপ করে লিখুন।');
      }
    }
  }, [stopMediaStream, stopTimer, uploadAudioBlob]);

  const startVoiceCapture = useCallback(() => {
    if (disabled || parsing) return;
    setError('');
    setHint('');

    const SpeechCtor = getSpeechRecognitionCtor();
    if (!SpeechCtor) {
      // Graceful iOS Safari / PWA fallback
      startMediaRecorderFallback();
      return;
    }

    try {
      const recognition = new SpeechCtor();
      recognitionRef.current = recognition;
      recognition.lang = lang;
      recognition.continuous = true;
      recognition.interimResults = true;
      let finalTranscript = '';
      let switchedToFallback = false;

      recognition.onstart = () => {
        setRecordMode('speech');
        setInterimText('');
      };

      recognition.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const chunk = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finalTranscript += (finalTranscript ? ' ' : '') + chunk.trim();
          } else {
            interim += chunk;
          }
        }
        setInterimText(interim.trim());
        if (finalTranscript) {
          setText((prev) => {
            const base = prev.trim();
            return base ? `${base} ${finalTranscript}` : finalTranscript;
          });
          finalTranscript = '';
        }
      };

      recognition.onerror = (event) => {
        const code = event?.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setError('মাইক্রোফোন পারমিশন দেওয়া হয়নি। সেটিংস থেকে অনুমোদন দিন বা টাইপ করুন।');
          cleanupRecording();
          return;
        }
        if (code === 'audio-capture') {
          setError('কোনো মাইক্রোফোন পাওয়া যায়নি।');
          cleanupRecording();
          return;
        }
        if (code === 'network' || code === 'language-not-supported' || code === 'aborted') {
          if (!switchedToFallback && code !== 'aborted') {
            switchedToFallback = true;
            try { recognition.stop(); } catch {}
            recognitionRef.current = null;
            setRecordMode('idle');
            setInterimText('');
            startMediaRecorderFallback();
          }
        }
      };

      recognition.onend = () => {
        recognitionRef.current = null;
        if (!switchedToFallback) {
          setRecordMode('idle');
          setInterimText('');
        }
      };

      recognition.start();
    } catch {
      startMediaRecorderFallback();
    }
  }, [cleanupRecording, disabled, lang, parsing, startMediaRecorderFallback]);

  const stopRecording = () => {
    if (recordMode === 'speech' && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore
      }
      setRecordMode('idle');
      setInterimText('');
    } else if (recordMode === 'audio' && mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      cancelAudioRef.current = false;
      mediaRecorderRef.current.stop();
    }
  };

  const cancelRecording = () => {
    cleanupRecording();
    setHint('');
  };

  const isRecording = recordMode !== 'idle';

  return (
    <div className="rounded-2xl border border-white/10 bg-[#121A17] p-3 space-y-2.5 text-slate-100 shadow-sm">
      {/* Header row with compact BN/EN toggle */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
          <Sparkles size={13} strokeWidth={2} className="text-[#34D399]" aria-hidden="true" />
          <span>{lang === 'bn-BD' ? 'ভয়েস বা টেক্সটে একাধিক খরচ লিখুন' : 'Voice or multi-entry quick log'}</span>
        </div>

        <div className="inline-flex rounded-lg border border-white/10 bg-[#0B0F0E] p-0.5">
          {[
            { code: 'bn-BD', label: 'BN' },
            { code: 'en-US', label: 'EN' },
          ].map((opt) => (
            <button
              key={opt.code}
              type="button"
              disabled={isRecording || parsing}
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
        }}
        disabled={disabled || parsing}
        placeholder="উদা: রিকশা ৬০, নাস্তা ৩৫০ বিকাশে, রফিককে ৫০০ ধার"
        className="w-full resize-none rounded-xl border border-white/[0.08] bg-[#18221E] px-3 py-2.5 text-[16px] leading-snug text-white placeholder:text-slate-400/80 focus:border-emerald-400/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:opacity-60"
      />

      {/* Live recording feedback */}
      {isRecording && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500 animate-pulse shrink-0" />
            <span className="truncate font-medium">
              {recordMode === 'audio'
                ? `Recording… ${String(recordSeconds).padStart(2, '0')}s / ${MAX_RECORD_SECONDS}s`
                : interimText || (lang === 'bn-BD' ? 'শুনছি… বলুন' : 'Listening… speak now')}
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

      {/* Instant skeleton loader while parsing */}
      {parsing && (
        <div className="rounded-xl border border-emerald-500/25 bg-[#0B0F0E]/70 px-3 py-2.5 space-y-2 animate-pulse" aria-live="polite">
          <div className="flex items-center gap-2 text-[11px] font-medium text-emerald-300">
            <Loader2 size={13} className="animate-spin" />
            <span>{lang === 'bn-BD' ? 'এন্ট্রি বিশ্লেষণ করা হচ্ছে…' : 'Parsing entries…'}</span>
          </div>
          <div className="h-2.5 w-4/5 rounded-full bg-white/10" />
          <div className="h-2.5 w-1/2 rounded-full bg-white/10" />
        </div>
      )}

      {hint && !error && !isRecording && (
        <p className="text-[11px] text-emerald-300/80">{hint}</p>
      )}

      {error && (
        <div className="flex items-start gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
          <AlertCircle size={13} className="shrink-0 mt-0.5 text-amber-300" />
          <span>{error}</span>
        </div>
      )}

      {/* Action Row: Mic + Clear + Explicit Parse Button */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled || parsing}
            onClick={isRecording ? stopRecording : startVoiceCapture}
            aria-label={isRecording ? 'Stop voice input' : 'Start voice input'}
            style={{ touchAction: 'manipulation' }}
            className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border transition-all active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
              isRecording
                ? 'border-rose-400 bg-rose-500 text-white shadow-[0_0_16px_rgba(244,63,94,0.45)]'
                : 'border-white/10 bg-[#18221E] text-emerald-300 hover:border-emerald-400/45 hover:bg-[#1E2B26]'
            } disabled:opacity-50`}
          >
            {isRecording ? <Square size={15} fill="currentColor" /> : <Mic size={17} />}
          </button>

          {text.trim().length > 0 && !isRecording && (
            <button
              type="button"
              disabled={parsing}
              onClick={() => {
                setText('');
                setError('');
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
          disabled={!text.trim() || parsing || disabled || isRecording}
          onClick={() => parseText()}
          style={{ touchAction: 'manipulation' }}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#10B981] px-4 text-xs font-bold text-[#052016] shadow-[0_4px_14px_rgba(16,185,129,0.28)] transition-all hover:bg-[#34D399] active:scale-95 disabled:opacity-45 disabled:shadow-none focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
        >
          {parsing ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} strokeWidth={2.2} />}
          <span>{lang === 'bn-BD' ? 'বিশ্লেষণ করো' : 'Parse'}</span>
        </button>
      </div>
    </div>
  );
}
