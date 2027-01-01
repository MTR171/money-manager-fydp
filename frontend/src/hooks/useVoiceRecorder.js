import { useState, useRef, useEffect, useCallback } from 'react';
import { aiAPI } from '../api/client';

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/mp4',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

const pickSupportedMimeType = () => {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  return PREFERRED_MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || '';
};

const mimeToExtension = (mime = '') => {
  const m = String(mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a')) return 'm4a';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  return 'webm';
};

/**
 * Unified MediaRecorder -> POST /api/ai/transcribe (Groq Whisper large-v3-turbo / Gemini audio) hook.
 * Works reliably across iPhone Safari (audio/mp4), Android Chrome, and Desktop (audio/webm;codecs=opus).
 * Avoids iOS Safari's broken webkitSpeechRecognition bn-BD service-not-allowed error completely.
 */
export function useVoiceRecorder({
  language = 'bn',
  maxSeconds = 25,
  onTranscribed,
} = {}) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [error, setError] = useState('');

  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const chunksRef = useRef([]);
  const cancelRef = useRef(false);
  const timerRef = useRef(null);
  const mountedRef = useRef(true);
  const langRef = useRef(language);
  const onTranscribedRef = useRef(onTranscribed);

  useEffect(() => { langRef.current = language; }, [language]);
  useEffect(() => { onTranscribedRef.current = onTranscribed; }, [onTranscribed]);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mountedRef.current) setRecordSeconds(0);
  }, []);

  const releaseTracks = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try { track.stop(); } catch {}
      });
      mediaStreamRef.current = null;
    }
  }, []);

  const cleanup = useCallback(() => {
    stopTimer();
    const rec = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      cancelRef.current = true;
      try { rec.stop(); } catch {}
    }
    releaseTracks();
    chunksRef.current = [];
    if (mountedRef.current) {
      setIsRecording(false);
    }
  }, [releaseTracks, stopTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanup();
    };
  }, [cleanup]);

  const uploadForTranscription = useCallback(async (blob, mimeType) => {
    if (!blob || blob.size === 0) return;
    const isBn = String(langRef.current || 'bn').toLowerCase().startsWith('bn');
    if (mountedRef.current) {
      setIsTranscribing(true);
      setError('');
    }
    try {
      const cleanMime = String(mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';
      const ext = mimeToExtension(cleanMime);
      const fd = new FormData();
      fd.append('file', blob, `voice-input.${ext}`);
      fd.append('language', String(langRef.current || 'bn'));
      const res = await aiAPI.transcribe(fd);
      const transcript = String(res?.data?.text || '').trim();
      if (!transcript) {
        if (mountedRef.current) {
          setError(
            isBn
              ? 'কোনো কথা পরিষ্কারভাবে শোনা যায়নি। আবার চেষ্টা করুন।'
              : 'No speech was clearly detected. Please try again.'
          );
        }
        return;
      }
      onTranscribedRef.current?.(transcript, res?.data);
    } catch (err) {
      if (!mountedRef.current) return;
      const detail = err?.response?.data?.detail;
      if (typeof detail === 'string' && detail.trim()) {
        setError(detail);
      } else if (err?.isOfflineError || !err?.response) {
        setError(
          isBn
            ? 'নেটওয়ার্ক সমস্যা — ইন্টারনেট সংযোগ চেক করে আবার চেষ্টা করুন।'
            : 'Network error during transcription. Please check your connection.'
        );
      } else {
        setError(
          isBn
            ? 'ভয়েস টেক্সটে রূপান্তর করা যায়নি। আবার চেষ্টা করুন।'
            : 'Could not transcribe audio right now. Please try again.'
        );
      }
    } finally {
      if (mountedRef.current) setIsTranscribing(false);
    }
  }, []);

  const startRecording = useCallback(async () => {
    const isBn = String(langRef.current || 'bn').toLowerCase().startsWith('bn');
    setError('');

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError(
        isBn
          ? 'এই ব্রাউজারে অডিও রেকর্ডিং সমর্থিত নয়। কীবোর্ডের মাইক চেপে বলুন।'
          : 'Audio recording is not supported in this browser. Tap your keyboard mic to dictate.'
      );
      return;
    }

    cancelRef.current = false;
    chunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
        return;
      }
      mediaStreamRef.current = stream;

      const chosenMime = pickSupportedMimeType();
      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        stopTimer();
        releaseTracks();
        const wasCancelled = cancelRef.current;
        cancelRef.current = false;
        const finalMime = recorder.mimeType || chosenMime || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: finalMime });
        chunksRef.current = [];
        mediaRecorderRef.current = null;
        if (mountedRef.current) setIsRecording(false);
        if (!wasCancelled && blob.size > 0) {
          uploadForTranscription(blob, finalMime);
        }
      };

      recorder.start();
      setIsRecording(true);
      setRecordSeconds(0);
      timerRef.current = setInterval(() => {
        setRecordSeconds((prev) => {
          const next = prev + 1;
          if (next >= maxSeconds) {
            if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
              try { mediaRecorderRef.current.stop(); } catch {}
            }
            return maxSeconds;
          }
          return next;
        });
      }, 1000);
    } catch (err) {
      stopTimer();
      releaseTracks();
      if (mountedRef.current) setIsRecording(false);

      const errName = err?.name || '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setError(
          isBn
            ? 'মাইক্রোফোন পারমিশন বন্ধ আছে। ব্রাউজার সেটিংস থেকে Allow করুন।'
            : 'Microphone permission denied. Please allow mic access in browser settings.'
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setError(
          isBn
            ? 'এই ডিভাইসে কোনো মাইক্রোফোন পাওয়া যায়নি।'
            : 'No microphone found on this device.'
        );
      } else {
        setError(
          isBn
            ? 'মাইক্রোফোন চালু করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।'
            : `Could not start microphone (${errName || 'error'}). Please try again.`
        );
      }
    }
  }, [maxSeconds, releaseTracks, stopTimer, uploadForTranscription]);

  const stopRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      cancelRef.current = false;
      try { rec.stop(); } catch {}
    } else {
      cleanup();
    }
  }, [cleanup]);

  const cancelRecording = useCallback(() => {
    cleanup();
    setError('');
  }, [cleanup]);

  const clearError = useCallback(() => setError(''), []);

  return {
    isRecording,
    isTranscribing,
    recordSeconds,
    maxSeconds,
    error,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError,
  };
}

export default useVoiceRecorder;
