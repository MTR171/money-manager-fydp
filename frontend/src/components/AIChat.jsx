import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Sparkles, Mic, Square } from 'lucide-react';
import AppIcon from './AppIcon';
import VoiceEntryBar from './VoiceEntryBar';
import EntryConfirmationSheet from './EntryConfirmationSheet';
import CopilotActionCard from './CopilotActionCard';
import { useI18n } from '../i18n/I18nContext';
import {
  aiAPI,
  transactionsAPI,
  categoriesAPI,
  walletsAPI,
  updateCachedTransactions,
  updateCachedDashboard,
  readCachedResponse,
  writeCachedResponse,
  getCurrentUserEmail,
} from '../api/client';
import { enqueue, isHardOffline } from '../services/offlineSyncService';
import { readVaultSync, patchLocalVault, scheduleVaultSnapshot } from '../services/vaultService';

let _aiModalScrollLockCount = 0;
let _aiModalPrevOverflow = '';

function lockBodyScroll() {
  if (typeof document === 'undefined') return;
  if (_aiModalScrollLockCount === 0) {
    _aiModalPrevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  _aiModalScrollLockCount += 1;
}

function unlockBodyScroll() {
  if (typeof document === 'undefined') return;
  if (_aiModalScrollLockCount > 0) {
    _aiModalScrollLockCount -= 1;
    if (_aiModalScrollLockCount === 0) {
      document.body.style.overflow = _aiModalPrevOverflow;
    }
  }
}

const DEFAULT_CATEGORIES = [
  'Food/Dining',
  'Tea/Snacks',
  'Housing/Rent',
  'Transport',
  'Entertainment',
  'Utilities',
  'Healthcare',
  'Shopping',
  'Education',
  'Other',
];

const CURRENCY_SYMBOLS = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  BDT: '৳',
  PKR: '₨',
};

const COPILOT_CHIPS = [
  {
    id: 'plan_5k',
    labelEn: 'Plan month with ৳5k',
    labelBn: '৳৫,০০০ দিয়ে মাসের প্ল্যান',
    mode: 'chat',
    prompt: '5k amar kache ache, ei mash kmne cholbo?',
  },
  {
    id: 'log_today',
    labelEn: "Log today's expenses",
    labelBn: 'আজকের খরচ লিখুন',
    mode: 'quick_add',
    sample: 'aj cha 25, bus 30, dupure khawa 120',
  },
  {
    id: 'afford_check',
    labelEn: 'Can I afford a purchase?',
    labelBn: 'এই কেনাকাটা সম্ভব?',
    mode: 'chat',
    prompt: '1,800 tk diye headphone kinbo? Can I afford it?',
  },
  {
    id: 'pending_reviews',
    labelEn: 'Show pending reviews',
    labelBn: 'পেন্ডিং রিভিউ দেখাও',
    mode: 'chat',
    prompt: 'Show my pending review or untagged transactions',
  },
];

function formatSourceBadge(provider, modelUsed, offTopicBlocked, fastPath) {
  if (offTopicBlocked || fastPath || provider === 'instant') return 'Instant';
  if (provider === 'groq') return 'Groq';
  if (provider === 'coach') return 'Coach';
  if (provider === 'gemini') return 'Gemini';
  if (String(modelUsed || '').toLowerCase().includes('groq')) return 'Groq';
  return 'Gemini';
}

const QUICK_ADD_EXAMPLES = [
  'Ajke burger khelam 450 taka',
  'Paid 630 WiFi bill',
  'Got 5000 freelance income today',
];

const INITIAL_ASSISTANT_MESSAGE = {
  id: 'welcome-1',
  role: 'assistant',
  text:
    'আমি **Money Manager AI** — আপনার পার্সোনাল ফাইন্যান্স অ্যাডভাইজর।\n' +
    '- বাংলা, Banglish বা English-এ খরচ, বাজেট (50/30/20), সঞ্চয় বা বিল নিয়ে জিজ্ঞাসা করুন।\n' +
    '- একাধিক খরচ দ্রুত যোগ করতে **Smart Quick Add** ব্যবহার করুন।',
};

function renderInlineMarkdown(text, keyPrefix = 'in') {
  if (!text) return null;
  const tokenRe = /(`[^`]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  return String(text).split(tokenRe).map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={key}
          className="rounded px-1 py-0.5 font-mono text-[11px] bg-black/5 dark:bg-white/10 text-emerald-700 dark:text-emerald-200"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={key} className="font-semibold text-slate-900 dark:text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length >= 2) {
      return <em key={key} className="italic">{part.slice(1, -1)}</em>;
    }
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

function SafeMarkdownText({ text }) {
  const lines = String(text || '').split(/\r?\n/);
  const blocks = [];
  let listItems = [];
  let listOrdered = false;

  const flushList = (keyIdx) => {
    if (listItems.length === 0) return;
    const Tag = listOrdered ? 'ol' : 'ul';
    blocks.push(
      <Tag
        key={`list-${keyIdx}`}
        className={`my-1 space-y-1 pl-4 ${listOrdered ? 'list-decimal' : 'list-disc'}`}
      >
        {listItems.map((itemText, liIdx) => (
          <li key={liIdx} className="break-words">
            {renderInlineMarkdown(itemText, `li-${keyIdx}-${liIdx}`)}
          </li>
        ))}
      </Tag>
    );
    listItems = [];
  };

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) {
      flushList(idx);
      return;
    }
    const bulletMatch = trimmed.match(/^(?:[-*•])\s+(.*)$/);
    const orderedMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (bulletMatch) {
      if (listItems.length > 0 && listOrdered) flushList(idx);
      listOrdered = false;
      listItems.push(bulletMatch[1]);
    } else if (orderedMatch) {
      if (listItems.length > 0 && !listOrdered) flushList(idx);
      listOrdered = true;
      listItems.push(orderedMatch[1]);
    } else {
      flushList(idx);
      blocks.push(
        <p key={`p-${idx}`} className="break-words">
          {renderInlineMarkdown(trimmed, `p-${idx}`)}
        </p>
      );
    }
  });
  flushList(lines.length);

  return <div className="space-y-1">{blocks}</div>;
}

function formatApiError(err) {
  if (!err) return 'Unable to reach Gemini AI right now. Please try again.';
  if (err.isOfflineError || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return 'You appear to be offline. Gemini AI requires an active internet connection.';
  }
  const detail = err?.response?.data?.detail;
  if (typeof detail === 'string' && detail.trim()) return detail.trim();
  if (detail && typeof detail === 'object' && detail.message) return String(detail.message);
  if (err.code === 'ECONNABORTED' || (err.message && err.message.toLowerCase().includes('timeout'))) {
    return 'Gemini AI took too long to respond (timeout). Please retry in a few seconds.';
  }
  if (!err.response) {
    return 'Server did not respond (cold start or network error). Tap Retry in a few seconds.';
  }
  return 'AI service is busy right now. Please try again in a few seconds.';
}

/**
 * Editable 1-tap confirmation card rendered after `/api/ai/parse-transaction`.
 */
function ParsedTransactionConfirmCard({
  messageId,
  initialData,
  categories,
  wallets,
  currencySymbol,
  status,
  savedInfo,
  errorText,
  saving,
  onConfirm,
  onDiscard,
}) {
  const [draft, setDraft] = useState({
    amount: initialData.amount ?? '',
    type: initialData.type === 'income' ? 'income' : 'expense',
    category: initialData.category || 'Other',
    description: initialData.description || '',
    date: initialData.date || new Date().toISOString().split('T')[0],
    wallet_id: '',
  });

  const mergedCategories = Array.from(
    new Set([...(categories || DEFAULT_CATEGORIES), draft.category].filter(Boolean))
  );

  if (status === 'saved') {
    return (
      <div className="mt-2 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-400/50 text-xs text-emerald-800 dark:text-emerald-200 space-y-1 min-w-0 w-full max-w-full break-words">
        <div className="flex items-center justify-between gap-2 flex-wrap font-bold min-w-0">
          <span className="inline-flex items-center gap-1.5">
            <AppIcon name="check" size={15} className="text-emerald-500 flex-shrink-0" />
            Saved to Transactions
          </span>
          {savedInfo?.offline && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-600 dark:text-amber-300 flex-shrink-0">
              Offline Queue
            </span>
          )}
        </div>
        <p className="text-[11px] opacity-90 break-words flex items-center gap-1 flex-wrap mm-tabular">
          <AppIcon name={draft.type === 'income' ? 'trending-up' : 'trending-down'} size={13} />
          <span>{draft.type === 'income' ? 'Income' : 'Expense'}</span>
          <span>• {currencySymbol}{Number(draft.amount).toLocaleString()} • {draft.category} • {draft.date}</span>
        </p>
        {draft.description && <p className="text-[11px] opacity-75 break-words">Note: {draft.description}</p>}
      </div>
    );
  }

  if (status === 'discarded') {
    return (
      <div className="mt-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 dark:text-slate-400 min-w-0 w-full max-w-full break-words">
        Draft discarded — nothing was saved.
      </div>
    );
  }

  return (
    <div className="mt-2 p-3 rounded-xl bg-slate-50 dark:bg-[#0c1a13] border border-cyan-400/45 shadow-[0_0_16px_rgba(6,182,212,0.14)] space-y-2.5 text-xs min-w-0 w-full max-w-full break-words">
      <div className="flex items-center justify-between gap-2 min-w-0">
        <span className="font-bold text-slate-800 dark:text-emerald-50 flex items-center gap-1.5 min-w-0">
          <AppIcon name="zap" size={15} className="text-amber-400 flex-shrink-0" />
          <span className="truncate">Review Parsed Transaction</span>
        </span>
        {initialData.model_used && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 font-mono flex-shrink-0 truncate max-w-[120px]">
            {initialData.model_used}
          </span>
        )}
      </div>

      {/* Expense / Income Toggle */}
      <div className="grid grid-cols-2 gap-1.5 min-w-0">
        {['expense', 'income'].map((t) => (
          <button
            key={t}
            type="button"
            disabled={saving}
            onClick={() => setDraft((p) => ({ ...p, type: t }))}
            className={`inline-flex items-center justify-center gap-1 py-1.5 rounded-lg text-[11px] font-semibold transition-all min-w-0 ${
              draft.type === t
                ? t === 'expense'
                  ? 'bg-rose-500 text-white shadow-[0_0_12px_rgba(244,63,94,0.35)]'
                  : 'bg-emerald-500 text-white shadow-[0_0_12px_rgba(16,185,129,0.35)]'
                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
            }`}
          >
            <AppIcon name={t === 'expense' ? 'trending-down' : 'trending-up'} size={13} />
            <span>{t === 'expense' ? 'Expense' : 'Income'}</span>
          </button>
        ))}
      </div>

      {/* Amount & Date */}
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 min-w-0">
        <div className="min-w-0">
          <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5">
            Amount ({currencySymbol})
          </label>
          <input
            type="number"
            step="0.01"
            min="0.01"
            value={draft.amount}
            disabled={saving}
            onChange={(e) => setDraft((p) => ({ ...p, amount: e.target.value }))}
            className="w-full min-w-0 h-[36px] sm:h-[32px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
        </div>
        <div className="min-w-0">
          <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center gap-1">
            <AppIcon name="calendar" size={11} /> Date
          </label>
          <input
            type="date"
            value={draft.date}
            disabled={saving}
            onChange={(e) => setDraft((p) => ({ ...p, date: e.target.value }))}
            className="w-full min-w-0 max-w-full h-[36px] sm:h-[32px] px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500 appearance-none"
          />
        </div>
      </div>

      {/* Category & Optional Wallet */}
      <div className={`grid ${wallets.length > 0 ? 'grid-cols-2' : 'grid-cols-1'} gap-2 min-w-0`}>
        <div className="min-w-0">
          <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5">
            Category
          </label>
          <select
            value={draft.category}
            disabled={saving}
            onChange={(e) => setDraft((p) => ({ ...p, category: e.target.value }))}
            className="w-full min-w-0 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            {mergedCategories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>
        {wallets.length > 0 && (
          <div className="min-w-0">
            <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center gap-1">
              <AppIcon name="wallet" size={11} /> Wallet
            </label>
            <select
              value={draft.wallet_id}
              disabled={saving}
              onChange={(e) => setDraft((p) => ({ ...p, wallet_id: e.target.value }))}
              className="w-full min-w-0 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="">None / General</option>
              {wallets.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.icon} {w.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Description / Note */}
      <div className="min-w-0">
        <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5">
          Description
        </label>
        <input
          type="text"
          value={draft.description}
          disabled={saving}
          onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))}
          placeholder="Short description..."
          className="w-full min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
        />
      </div>

      {errorText && (
        <p className="text-[11px] text-rose-500 dark:text-rose-400 break-words">{errorText}</p>
      )}

      <div className="flex items-center gap-2 pt-0.5 min-w-0">
        <button
          type="button"
          disabled={saving || !draft.amount || Number(draft.amount) <= 0}
          onClick={() => onConfirm(messageId, draft)}
          className="mm-neon-btn flex-1 min-w-0 py-2 px-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 text-white font-semibold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          {saving ? <AppIcon name="loader-2" size={14} className="animate-spin" /> : <AppIcon name="check" size={14} />}
          {saving ? 'Saving...' : 'Confirm & Save'}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => onDiscard(messageId)}
          className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium flex items-center gap-1 flex-shrink-0"
          aria-label="Discard draft"
        >
          <AppIcon name="trash-2" size={14} />
        </button>
      </div>
    </div>
  );
}

/**
 * Shared Gemini AI Assistant & Smart Quick Add workspace used in both
 * the dedicated navigation tab and the floating slide-over drawer.
 */
function AIChatWorkspace({
  mode = 'drawer',
  onTransactionCreated,
  onBatchSaved,
  currency = 'BDT',
  onClose,
}) {
  const { lang } = useI18n();
  const isBn = String(lang || 'en').toLowerCase().startsWith('bn');
  const [composeMode, setComposeMode] = useState('chat'); // 'chat' | 'quick_add'
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [savingCardId, setSavingCardId] = useState(null);
  const [actionStates, setActionStates] = useState({}); // actionId -> { status, receipt, error, busy }
  const [messages, setMessages] = useState([INITIAL_ASSISTANT_MESSAGE]);
  const [categories, setCategories] = useState(DEFAULT_CATEGORIES);
  const [wallets, setWallets] = useState([]);
  const [previewResult, setPreviewResult] = useState(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  // Voice Input (Web Speech API) states
  const [isListening, setIsListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState('');
  const recognitionRef = useRef(null);
  const voiceBaseInputRef = useRef('');
  const voiceNoticeTimerRef = useRef(null);
  const isSpeechSupported =
    typeof window !== 'undefined' &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  const showVoiceNotice = (msg) => {
    setVoiceNotice(msg);
    if (voiceNoticeTimerRef.current) clearTimeout(voiceNoticeTimerRef.current);
    voiceNoticeTimerRef.current = setTimeout(() => setVoiceNotice(''), 4200);
  };

  const stopVoiceInput = () => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        try { rec.abort(); } catch {}
      }
    }
    setIsListening(false);
  };

  const toggleVoiceInput = () => {
    if (isListening) {
      stopVoiceInput();
      return;
    }
    if (!isSpeechSupported) {
      showVoiceNotice(
        isBn
          ? 'ভয়েস ইনপুট Safari বা ডেস্কটপ Chrome-এ সবচেয়ে ভালো কাজ করে; কীবোর্ডের মাইক চেপে বলুন'
          : 'Voice input works best in Safari/Chrome desktop; tap your keyboard mic to dictate'
      );
      return;
    }
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    try {
      const rec = new SpeechRec();
      rec.lang = isBn ? 'bn-BD' : 'en-US';
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      voiceBaseInputRef.current = input.trim();
      setVoiceNotice('');

      rec.onresult = (event) => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = 0; i < event.results.length; i++) {
          const res = event.results[i];
          const transcript = (res[0]?.transcript || '').trim();
          if (!transcript) continue;
          if (res.isFinal) {
            finalChunk += (finalChunk ? ' ' : '') + transcript;
          } else {
            interimChunk += (interimChunk ? ' ' : '') + transcript;
          }
        }
        const spoken = [finalChunk, interimChunk].filter(Boolean).join(' ').trim();
        const combined = [voiceBaseInputRef.current, spoken].filter(Boolean).join(' ').trim();
        setInput(combined);
      };

      rec.onerror = (event) => {
        const err = event?.error || '';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          showVoiceNotice(
            isBn
              ? 'মাইক্রোফোনের অনুমতি দেওয়া হয়নি। ব্রাউজার সেটিংস থেকে অনুমতি দিন।'
              : 'Microphone permission denied. Please allow mic access in browser settings.'
          );
        } else if (err === 'audio-capture') {
          showVoiceNotice(
            isBn
              ? 'কোনো মাইক্রোফোন পাওয়া যায়নি।'
              : 'No microphone detected on this device.'
          );
        } else if (err === 'no-speech') {
          showVoiceNotice(
            isBn ? 'কোনো কথা শোনা যায়নি, আবার চেষ্টা করুন।' : 'No speech detected. Please try again.'
          );
        } else if (err === 'network') {
          showVoiceNotice(
            isBn ? 'নেটওয়ার্ক সমস্যার কারণে ভয়েস ইনপুট ব্যর্থ হয়েছে।' : 'Network error during voice recognition.'
          );
        } else if (err && err !== 'aborted') {
          showVoiceNotice(
            isBn ? 'ভয়েস ইনপুট চালু করা যায়নি।' : 'Could not start voice input.'
          );
        }
        stopVoiceInput();
      };

      rec.onend = () => {
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
          setIsListening(false);
        }
      };

      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
      inputRef.current?.focus();
    } catch {
      stopVoiceInput();
      showVoiceNotice(
        isBn ? 'ভয়েস ইনপুট চালু করা যায়নি।' : 'Could not start voice recognition.'
      );
    }
  };

  useEffect(() => {
    return () => {
      if (voiceNoticeTimerRef.current) clearTimeout(voiceNoticeTimerRef.current);
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        try { rec.abort(); } catch {}
      }
    };
  }, []);

  // Stop active listening cleanly if user switches compose mode or language
  useEffect(() => {
    if (isListening) stopVoiceInput();
  }, [composeMode, lang]);

  const endRef = useRef(null);
  const inputRef = useRef(null);
  const abortRef = useRef(null);
  const currencySymbol = CURRENCY_SYMBOLS[currency] || '৳';

  useEffect(() => {
    const vault = readVaultSync(getCurrentUserEmail());
    const cachedCats = readCachedResponse({ url: '/api/categories' });
    const cachedNames = (cachedCats?.categories || []).map((c) => c.name);
    const vaultNames = [...DEFAULT_CATEGORIES, ...((vault?.custom_categories || []).map((c) => c.name))];
    const initCats = cachedNames.length > 0 ? cachedNames : vaultNames;
    if (initCats.length > 0) setCategories(Array.from(new Set(initCats)));

    const cachedWallets = readCachedResponse({ url: '/api/wallets' });
    const initWallets = cachedWallets?.wallets || vault?.wallets || [];
    if (initWallets.length > 0) setWallets(initWallets);

    if (!isHardOffline()) {
      categoriesAPI
        .list()
        .then((res) => {
          const names = (res.data?.categories || []).map((c) => c.name);
          if (names.length > 0) setCategories(Array.from(new Set(names)));
        })
        .catch(() => {});
      walletsAPI
        .list()
        .then((res) => setWallets(res.data?.wallets || []))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (endRef.current) {
      endRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, sending]);

  const submitChat = async (textOverride) => {
    if (isListening) stopVoiceInput();
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;

    const history = messages
      .filter((m) => !m.isError && !m.parsedTx && m.id !== 'welcome-1' && (m.text || '').trim())
      .slice(-6)
      .map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: m.text,
      }));

    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', text },
    ]);
    if (textOverride === undefined) setInput('');
    setSending(true);
    setStatusText(isBn ? 'ডেটা যাচাই করা হচ্ছে...' : 'Checking data...');

    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), 19000);

    try {
      let res;
      try {
        res = await aiAPI.chatStream(text, history, {
          signal: controller.signal,
          onStatus: (step) => setStatusText(step),
        });
      } catch (streamErr) {
        if (controller.signal.aborted) throw streamErr;
        // Clean non-streaming JSON fallback if SSE is unavailable through proxy
        res = await aiAPI.chat(text, history);
      }

      const data = res.data || {};
      const reply = data.reply || 'Sorry, I could not generate a response.';
      const modelUsed = data.model_used || '';
      const latencyMs = typeof data.latency_ms === 'number' ? data.latency_ms : null;
      const offTopicBlocked = Boolean(data.off_topic_blocked);
      const fastPath = Boolean(data.fast_path);
      const provider = data.provider || 'gemini';
      const pendingActions = Array.isArray(data.pending_actions) ? data.pending_actions : [];

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: reply,
          modelUsed,
          provider,
          fastPath,
          latencyMs,
          offTopicBlocked,
          pendingActions,
        },
      ]);
    } catch (err) {
      const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text: isAbort
            ? (isBn ? 'উত্তর আসতে বেশি সময় লেগেছে। আবার চেষ্টা করুন।' : 'Request timed out. Tap Retry to try again.')
            : formatApiError(err),
          isError: true,
          retryPayload: { mode: 'chat', text },
        },
      ]);
    } finally {
      clearTimeout(timeoutId);
      if (abortRef.current === controller) abortRef.current = null;
      setStatusText('');
      setSending(false);
    }
  };

  const syncAfterActionMutation = (result, idemKey) => {
    if (!isHardOffline()) {
      walletsAPI.list().then((res) => setWallets(res.data?.wallets || [])).catch(() => {});
      categoriesAPI
        .list()
        .then((res) => {
          const names = (res.data?.categories || []).map((c) => c.name);
          if (names.length > 0) setCategories(Array.from(new Set(names)));
        })
        .catch(() => {});
      // Critical vault sync: keep server authoritative so local backup/IDB never revert confirmed rows
      scheduleVaultSnapshot({ forceBackup: true, markTransactionsAuthoritative: true });
    }
    if (onBatchSaved) onBatchSaved(result, idemKey);
    else if (onTransactionCreated) onTransactionCreated({ offline: false, batch: result });
  };

  const handleConfirmCopilotAction = async (action, payload) => {
    const id = action.id;
    setActionStates((prev) => ({ ...prev, [id]: { ...prev[id], busy: true, error: '' } }));
    try {
      const res = await aiAPI.confirmAction({
        action_id: action.id,
        idempotency_key: action.idempotency_key || `ai-${Date.now()}`,
        action_type: action.type,
        payload,
      });
      const receipt = res.data || {};
      setActionStates((prev) => ({
        ...prev,
        [id]: { status: 'confirmed', receipt, busy: false, error: '' },
      }));
      syncAfterActionMutation(receipt, action.idempotency_key);
    } catch (err) {
      const detail = err?.response?.data?.detail;
      const msg =
        typeof detail === 'string'
          ? detail
          : detail?.message || 'Failed to confirm action. Please retry.';
      setActionStates((prev) => ({
        ...prev,
        [id]: { ...prev[id], status: 'pending', busy: false, error: msg },
      }));
    }
  };

  const handleCancelCopilotAction = (action) => {
    setActionStates((prev) => ({ ...prev, [action.id]: { status: 'cancelled', busy: false, error: '' } }));
  };

  const handleUndoCopilotAction = async (action, receipt) => {
    if (!receipt?.undo_token) return;
    const id = action.id;
    setActionStates((prev) => ({ ...prev, [id]: { ...prev[id], busy: true, error: '' } }));
    try {
      await aiAPI.undoAction(receipt.undo_token);
      setActionStates((prev) => ({
        ...prev,
        [id]: { status: 'undone', receipt: null, busy: false, error: '' },
      }));
      syncAfterActionMutation({ undone: true }, action.idempotency_key);
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setActionStates((prev) => ({
        ...prev,
        [id]: {
          ...prev[id],
          busy: false,
          error: typeof detail === 'string' ? detail : 'Undo window expired or failed.',
        },
      }));
    }
  };

  const submitQuickAddParse = async (textOverride) => {
    if (isListening) stopVoiceInput();
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;

    setMessages((prev) => [
      ...prev,
      { id: `uq-${Date.now()}`, role: 'user', text: `⚡ Quick Add: ${text}` },
    ]);
    if (textOverride === undefined) setInput('');
    setSending(true);

    try {
      const res = await aiAPI.parseEntries({
        text,
        timezone: 'Asia/Dhaka',
      });
      const data = res.data;
      if (data?.items?.length > 0) {
        setPreviewResult(data);
        setPreviewOpen(true);
        setMessages((prev) => [
          ...prev,
          {
            id: `pq-${Date.now()}`,
            role: 'assistant',
            text: `${data.items.length}টি এন্ট্রি প্রস্তুত — রিভিউ শীটে এডিট করে সেভ করুন।`,
            modelUsed: data.model_used || 'fast_rule',
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `eq-${Date.now()}`,
            role: 'assistant',
            text: 'কোনো লেনদেন পাওয়া যায়নি। পরিমাণসহ পরিষ্কারভাবে লিখুন।',
            isError: true,
          },
        ]);
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `eq-${Date.now()}`,
          role: 'assistant',
          text: formatApiError(err),
          isError: true,
          retryPayload: { mode: 'quick_add', text },
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleVoiceBarParsed = (data, rawText) => {
    if (!data?.items?.length) return;
    if (rawText) {
      setMessages((prev) => [
        ...prev,
        { id: `uq-${Date.now()}`, role: 'user', text: `⚡ Quick Add: ${rawText}` },
      ]);
    }
    setPreviewResult(data);
    setPreviewOpen(true);
    setMessages((prev) => [
      ...prev,
      {
        id: `pq-${Date.now()}`,
        role: 'assistant',
        text: `${data.items.length}টি এন্ট্রি প্রস্তুত — রিভিউ শীটে যাচাই করে সেভ করুন।`,
        modelUsed: data.model_used || 'fast_rule',
      },
    ]);
  };

  const handleBatchSheetSaved = (result, idemKey) => {
    const count = result?.created_count || 0;
    const msgText = result?.skipped_duplicate_batch
      ? 'ডুপ্লিকেট সাবমিট স্কিপ করা হয়েছে — এন্ট্রিগুলো আগেই সেভ আছে।'
      : `সফলভাবে ${count}টি এন্ট্রি সেভ হয়েছে!`;
    setMessages((prev) => [
      ...prev,
      { id: `sv-${Date.now()}`, role: 'assistant', text: msgText },
    ]);
    if (!isHardOffline()) {
      walletsAPI.list().then((res) => setWallets(res.data?.wallets || [])).catch(() => {});
    }
    if (onBatchSaved) onBatchSaved(result, idemKey);
    else if (onTransactionCreated) onTransactionCreated({ offline: false, batch: result });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (composeMode === 'quick_add') {
      submitQuickAddParse();
    } else {
      submitChat();
    }
  };

  const handleChipClick = (chip) => {
    if (chip.mode === 'quick_add') {
      setComposeMode('quick_add');
      if (chip.sample && !input.trim()) {
        setInput(chip.sample);
      }
      setTimeout(() => inputRef.current?.focus(), 60);
      return;
    }
    setComposeMode('chat');
    submitChat(chip.prompt);
  };

  const saveTxOfflineFallback = (payload) => {
    const entry = enqueue({ entity: 'transaction', op: 'CREATE', payload });
    const optimisticTx = {
      id: entry.localId,
      amount: payload.amount,
      type: payload.type,
      category: payload.category,
      date: payload.date,
      note: payload.note || '',
      wallet_id: payload.wallet_id || null,
      _offlinePending: true,
    };
    updateCachedTransactions((list) => [optimisticTx, ...list]);
    updateCachedDashboard(optimisticTx, 1);
    if (payload.wallet_id) {
      const delta = payload.type === 'income' ? Number(payload.amount) : -Number(payload.amount);
      const nextWallets = wallets.map((w) =>
        Number(w.id) === Number(payload.wallet_id)
          ? { ...w, balance: Math.round(((Number(w.balance) || 0) + delta) * 100) / 100 }
          : w
      );
      const totalBal = nextWallets.reduce((s, w) => s + Number(w.balance || 0), 0);
      writeCachedResponse({ url: '/api/wallets' }, { wallets: nextWallets, total_balance: totalBal });
      patchLocalVault((v) => ({ ...v, wallets: nextWallets }));
    }
    return optimisticTx;
  };

  const handleConfirmParsedTx = async (messageId, draft) => {
    const numericAmt = parseFloat(draft.amount);
    if (!numericAmt || numericAmt <= 0) return;

    const safeDateStr = draft.date || new Date().toISOString().split('T')[0];
    const payload = {
      amount: numericAmt,
      type: draft.type === 'income' ? 'income' : 'expense',
      category: draft.category || 'Other',
      date: new Date(`${safeDateStr}T12:00:00`).toISOString(),
      note: (draft.description || '').trim() || null,
      wallet_id: draft.wallet_id ? parseInt(draft.wallet_id, 10) : null,
    };

    setSavingCardId(messageId);
    const updateMsg = (patch) =>
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, ...patch } : m)));

    if (isHardOffline()) {
      const optimisticTx = saveTxOfflineFallback(payload);
      updateMsg({ txStatus: 'saved', savedInfo: { offline: true }, txError: '' });
      setSavingCardId(null);
      if (onTransactionCreated) onTransactionCreated({ offline: true, transaction: optimisticTx });
      return;
    }

    try {
      await transactionsAPI.create(payload);
      updateMsg({ txStatus: 'saved', savedInfo: { offline: false }, txError: '' });
      if (onTransactionCreated) onTransactionCreated({ offline: false });
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        const optimisticTx = saveTxOfflineFallback(payload);
        updateMsg({ txStatus: 'saved', savedInfo: { offline: true }, txError: '' });
        if (onTransactionCreated) onTransactionCreated({ offline: true, transaction: optimisticTx });
      } else {
        const detail = err?.response?.data?.detail;
        updateMsg({ txError: typeof detail === 'string' ? detail : 'Failed to save transaction. Try again.' });
      }
    } finally {
      setSavingCardId(null);
    }
  };

  const handleDiscardParsedTx = (messageId) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, txStatus: 'discarded' } : m))
    );
  };

  const handleRetry = (retryPayload) => {
    if (!retryPayload) return;
    if (retryPayload.mode === 'quick_add') {
      submitQuickAddParse(retryPayload.text);
    } else {
      submitChat(retryPayload.text);
    }
  };

  const isPage = mode === 'page';

  return (
    <div className="flex flex-col h-full min-h-0 min-w-0 w-full overflow-x-hidden">
      {/* Header (drag handle integrated cleanly inside rounded sheet top on mobile drawer) */}
      <div
        className={`bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 text-white flex-shrink-0 ${
          !isPage ? 'rounded-t-2xl md:rounded-t-none' : ''
        }`}
      >
        {!isPage && (
          <div className="md:hidden pt-2 pb-0.5 w-full flex items-center justify-center">
            <div className="h-1 w-10 rounded-full bg-white/35" />
          </div>
        )}
        <div className="px-4 py-3 flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="p-1.5 rounded-xl bg-white/15 ring-1 ring-white/25 flex-shrink-0">
              <Sparkles size={17} strokeWidth={2} className="text-emerald-100" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold leading-tight truncate">Money Manager AI</p>
              <p className="text-[10px] text-emerald-100 truncate">
                Gemini FinTech Assistant • Bengali, Banglish & English
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            {messages.length > 1 && (
              <button
                type="button"
                onClick={() => setMessages([INITIAL_ASSISTANT_MESSAGE])}
                title="Reset conversation"
                className="p-1.5 hover:bg-white/15 rounded-lg transition-colors text-emerald-100 hover:text-white"
                aria-label="Reset conversation"
              >
                <AppIcon name="rotate-ccw" size={15} />
              </button>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 hover:bg-white/15 rounded-lg transition-colors"
                aria-label="Close AI Assistant"
              >
                <AppIcon name="x" size={17} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Mode Switcher Bar */}
      <div className="px-3 py-2 border-b border-slate-100 dark:border-emerald-900/50 bg-white/80 dark:bg-[#0d1c15]/90 flex items-center justify-between gap-2 flex-shrink-0 min-w-0 max-w-full overflow-x-hidden">
        <div className="inline-flex p-0.5 rounded-xl bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 min-w-0 max-w-full overflow-x-auto">
          <button
            type="button"
            onClick={() => setComposeMode('chat')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all flex-shrink-0 whitespace-nowrap ${
              composeMode === 'chat'
                ? 'bg-emerald-600 text-white shadow-[0_0_12px_rgba(16,185,129,0.4)]'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <AppIcon name="message-square" size={13} />
            <span>Ask AI</span>
          </button>
          <button
            type="button"
            onClick={() => setComposeMode('quick_add')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all flex-shrink-0 whitespace-nowrap ${
              composeMode === 'quick_add'
                ? 'bg-amber-500 text-slate-950 shadow-[0_0_12px_rgba(245,158,11,0.4)]'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <AppIcon name="zap" size={13} />
            <span>Smart Quick Add</span>
          </button>
        </div>

        <span className="text-[10px] font-medium text-slate-400 dark:text-emerald-300/70 hidden sm:inline">
          {composeMode === 'quick_add' ? '1-Tap Confirm Card' : 'BDT (৳) Context Active'}
        </span>
      </div>

      {/* Message Stream (hidden scrollbar on mobile, sleek thin scrollbar on desktop) */}
      <div
        className={`flex-1 overflow-y-auto overflow-x-hidden min-w-0 p-3.5 space-y-3 bg-slate-50/75 dark:bg-[#08130e]/85 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden md:[scrollbar-width:thin] md:[&::-webkit-scrollbar]:block md:[&::-webkit-scrollbar]:w-1.5 md:[&::-webkit-scrollbar-thumb]:rounded-full md:[&::-webkit-scrollbar-thumb]:bg-emerald-500/25 ${
          isPage ? 'min-h-[300px]' : 'min-h-0'
        }`}
      >
        {messages.map((m) => (
          <div key={m.id} className={`flex min-w-0 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`min-w-0 break-words max-w-[90%] sm:max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-xs ${
                m.role === 'user'
                  ? 'bg-gradient-to-br from-emerald-600 to-teal-600 text-white rounded-br-sm'
                  : m.isError
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700/70 rounded-bl-sm'
                  : 'bg-white dark:bg-[#102119] text-slate-700 dark:text-slate-100 border border-slate-200/80 dark:border-emerald-500/25 rounded-bl-sm'
              }`}
            >
              {m.isError && (
                <div className="flex items-center gap-1.5 font-semibold mb-1 text-amber-700 dark:text-amber-300">
                  <AppIcon name="alert-triangle" size={14} />
                  <span>AI Notice</span>
                </div>
              )}

              {m.role === 'assistant' && !m.isError ? (
                <SafeMarkdownText text={m.text} />
              ) : (
                <p className="whitespace-pre-wrap break-words">{m.text}</p>
              )}

              {m.parsedTx && (
                <ParsedTransactionConfirmCard
                  messageId={m.id}
                  initialData={m.parsedTx}
                  categories={categories}
                  wallets={wallets}
                  currencySymbol={currencySymbol}
                  status={m.txStatus || 'pending'}
                  savedInfo={m.savedInfo}
                  errorText={m.txError}
                  saving={savingCardId === m.id}
                  onConfirm={handleConfirmParsedTx}
                  onDiscard={handleDiscardParsedTx}
                />
              )}

              {m.isError && m.retryPayload && (
                <button
                  type="button"
                  onClick={() => handleRetry(m.retryPayload)}
                  disabled={sending}
                  className="mt-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 text-[11px] font-semibold transition-colors"
                >
                  <AppIcon name="rotate-ccw" size={12} />
                  Retry
                </button>
              )}

              {Array.isArray(m.pendingActions) && m.pendingActions.length > 0 && (
                <div className="space-y-2 mt-1">
                  {m.pendingActions.map((act) => {
                    const st = actionStates[act.id] || {};
                    return (
                      <CopilotActionCard
                        key={act.id}
                        action={act}
                        status={st.status || 'pending'}
                        receipt={st.receipt || null}
                        errorText={st.error || ''}
                        busy={Boolean(st.busy)}
                        wallets={wallets}
                        currencySymbol={currencySymbol}
                        onConfirm={handleConfirmCopilotAction}
                        onCancel={handleCancelCopilotAction}
                        onUndo={handleUndoCopilotAction}
                      />
                    );
                  })}
                </div>
              )}

              {m.modelUsed && !m.parsedTx && (
                <div className="mt-1.5 flex justify-end">
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#10B981]/10 text-[#10B981] border border-[#10B981]/20 tabular-nums">
                    {formatSourceBadge(m.provider, m.modelUsed, m.offTopicBlocked, m.fastPath)}
                    {typeof m.latencyMs === 'number'
                      ? ` · ${m.latencyMs >= 1000 ? `${(m.latencyMs / 1000).toFixed(1)}s` : `${m.latencyMs}ms`}`
                      : ''}
                  </span>
                </div>
              )}
            </div>
          </div>
        ))}

        {/* Typing Indicator + Loading Skeleton */}
        {sending && (
          <div className="flex min-w-0 justify-start">
            <div className="min-w-0 w-[78%] sm:w-[68%] bg-white dark:bg-[#102119] border border-emerald-400/30 rounded-2xl rounded-bl-sm px-3.5 py-2.5 space-y-2 shadow-xs">
              <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-300 font-medium">
                <AppIcon name="loader-2" size={14} className="animate-spin" />
                <span>
                  {composeMode === 'quick_add'
                    ? (isBn ? 'এন্ট্রি বিশ্লেষণ করা হচ্ছে...' : 'Parsing entries...')
                    : (statusText || (isBn ? 'ডেটা যাচাই করা হচ্ছে...' : 'Checking data...'))}
                </span>
              </div>
              <div className="space-y-1.5 animate-pulse">
                <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700/80 w-11/12" />
                <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700/80 w-7/12" />
              </div>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Starter / Smart Quick Add Chips */}
      <div className="px-3 py-2 border-t border-slate-100 dark:border-slate-800 flex gap-1.5 overflow-x-auto bg-white dark:bg-[#102119] flex-shrink-0 w-full min-w-0 max-w-full [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
        {composeMode === 'quick_add'
          ? QUICK_ADD_EXAMPLES.map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => submitQuickAddParse(sample)}
                disabled={sending}
                className="text-[11px] whitespace-nowrap flex-shrink-0 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-300/70 dark:border-amber-700/70 hover:bg-amber-100 dark:hover:bg-amber-900/60 transition-colors"
              >
                ⚡ {sample}
              </button>
            ))
          : COPILOT_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => handleChipClick(chip)}
                disabled={sending}
                className={`text-[11px] whitespace-nowrap flex-shrink-0 px-2.5 py-1 rounded-full border transition-colors ${
                  chip.mode === 'quick_add'
                    ? 'bg-[#F97316]/10 text-[#F97316] border-[#F97316]/35 hover:bg-[#F97316]/20'
                    : 'bg-[#18221E] text-[#DCE7E2] border-[#1F2D27] hover:border-[#10B981]/50 hover:text-[#10B981]'
                }`}
              >
                {chip.mode === 'quick_add' ? '⚡ ' : ''}
                {isBn ? chip.labelBn : chip.labelEn}
              </button>
            ))}
      </div>

      {/* Input Composer / Voice Entry Bar */}
      <div
        className={`border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-[#102119] flex-shrink-0 ${
          !isPage ? 'pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-0' : ''
        }`}
      >
        {composeMode === 'quick_add' ? (
          <div className="p-2.5">
            <VoiceEntryBar
              onParsed={handleVoiceBarParsed}
              disabled={sending}
              autoFocus={composeMode === 'quick_add'}
            />
          </div>
        ) : (
        <form
          onSubmit={handleSubmit}
          className="relative p-2.5 flex items-center gap-2 w-full min-w-0"
        >
          {(voiceNotice || isListening) && (
            <div
              role="status"
              aria-live="polite"
              className={`absolute bottom-full left-2.5 right-2.5 mb-1.5 px-3 py-1.5 rounded-xl border text-[11px] font-medium flex items-center justify-between gap-2 backdrop-blur-md shadow-lg ${
                isListening && !voiceNotice
                  ? 'bg-[#121A17]/95 border-[#F43F5E]/40 text-[#DCE7E2]'
                  : 'bg-[#121A17]/95 border-[#F97316]/35 text-[#F97316]'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0 truncate">
                {isListening && !voiceNotice && (
                  <span className="relative flex h-2 w-2 flex-shrink-0">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#F43F5E] opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-[#F43F5E]" />
                  </span>
                )}
                <span className="truncate">
                  {voiceNotice || (isBn ? 'শুনছি (বাংলা)… থামাতে মাইকে ট্যাপ করুন' : 'Listening (English)… tap mic to stop')}
                </span>
              </span>
              {voiceNotice && (
                <button
                  type="button"
                  onClick={() => setVoiceNotice('')}
                  className="text-[10px] text-[#8EA39A] hover:text-[#DCE7E2] flex-shrink-0"
                  aria-label="Dismiss"
                >
                  ×
                </button>
              )}
            </div>
          )}

          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              isListening
                ? (isBn ? 'বলুন…' : 'Speak now…')
                : 'Ask in বাংলা or English...'
            }
            className={`flex-1 min-w-0 px-3 py-2 text-[16px] sm:text-sm rounded-xl border bg-slate-50 dark:bg-[#0B0F0E] text-slate-800 dark:text-[#DCE7E2] focus:outline-none focus:ring-2 transition-colors ${
              isListening
                ? 'border-[#F43F5E]/60 focus:ring-[#F43F5E]/40'
                : 'border-slate-200 dark:border-[#1F2D27] focus:ring-emerald-500'
            }`}
          />

          {/* Quick Parse shortcut even while in Chat mode */}
          {input.trim().length > 0 && (
            <button
              type="button"
              disabled={sending}
              onClick={() => submitQuickAddParse()}
              title="Parse & confirm as entries"
              className="px-2.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-300 border border-amber-400/40 text-xs font-semibold flex items-center gap-1 transition-colors flex-shrink-0"
            >
              <AppIcon name="zap" size={14} />
              <span className="hidden sm:inline">Parse</span>
            </button>
          )}

          {/* Voice Input Mic Button (Web Speech API, EN/BN synced with app language toggle) */}
          <button
            type="button"
            disabled={sending}
            onClick={toggleVoiceInput}
            aria-label={isListening ? 'Stop voice input' : `Start voice input (${isBn ? 'Bangla' : 'English'})`}
            aria-pressed={isListening}
            title={
              !isSpeechSupported
                ? (isBn ? 'ভয়েস ইনপুট নির্দেশনা দেখুন' : 'Voice input info')
                : isListening
                ? (isBn ? 'রেকর্ডিং বন্ধ করুন' : 'Stop recording')
                : (isBn ? 'ভয়েস ইনপুট (বাংলা)' : 'Voice input (English)')
            }
            className={`relative p-2 rounded-xl border transition-all shrink-0 flex-shrink-0 disabled:opacity-40 ${
              isListening
                ? 'bg-[#F43F5E]/15 border-[#F43F5E]/60 text-[#F43F5E] shadow-[0_0_12px_rgba(244,63,94,0.3)]'
                : 'bg-slate-100 dark:bg-[#121A17] border-slate-200 dark:border-[#1F2D27] text-emerald-600 dark:text-[#10B981] hover:bg-emerald-50 dark:hover:bg-[#18221E] hover:border-[#10B981]/50'
            }`}
          >
            {isListening && (
              <span className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#F43F5E] opacity-75" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#F43F5E]" />
              </span>
            )}
            {isListening ? <Square size={15} strokeWidth={2} className="fill-current" /> : <Mic size={16} strokeWidth={1.75} />}
          </button>

          <button
            type="submit"
            disabled={!input.trim() || sending}
            className="mm-neon-btn p-2 rounded-xl disabled:opacity-40 text-white transition-colors flex-shrink-0 bg-gradient-to-r from-emerald-600 to-teal-500 hover:from-emerald-500 hover:to-teal-400"
            aria-label="Send message"
          >
            <AppIcon name="send" size={16} />
          </button>
        </form>
        )}
      </div>

      <EntryConfirmationSheet
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        parseResult={previewResult}
        wallets={wallets}
        categories={categories}
        onSaved={handleBatchSheetSaved}
      />
    </div>
  );
}

/**
 * Full-page AI Assistant view rendered when the user selects AI Assistant
 * from the sidebar or mobile More navigation drawer.
 */
export function AIAssistantView({ onTransactionCreated, onBatchSaved, currency = 'BDT' }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="max-w-4xl mx-auto"
    >
      <div className="mm-neon-card mm-neon-cyan relative overflow-hidden overflow-x-hidden rounded-2xl bg-white dark:bg-[#102119] border border-emerald-400/40 shadow-xl h-[calc(100dvh-11.5rem)] md:h-[calc(100vh-8.5rem)] min-h-[440px] flex flex-col">
        <div className="h-[3px] w-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(6,182,212,0.7)] flex-shrink-0" />
        <AIChatWorkspace
          mode="page"
          currency={currency}
          onTransactionCreated={onTransactionCreated}
          onBatchSaved={onBatchSaved}
        />
      </div>
    </motion.div>
  );
}

/**
 * Floating AI Assistant trigger & sleek non-overlapping slide-over drawer.
 * Supports controlled open/onOpenChange so header and side-by-side FAB share one drawer portal.
 */
export default function AIChat({
  onTransactionCreated,
  onBatchSaved,
  stacked = false,
  hidden = false,
  currency = 'BDT',
  variant = 'fab',
  open: controlledOpen,
  onOpenChange,
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = typeof controlledOpen === 'boolean';
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = (next) => {
    const value = typeof next === 'function' ? next(open) : next;
    if (!isControlled) setInternalOpen(value);
    if (onOpenChange) onOpenChange(value);
  };

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    if (!open || hidden) return undefined;

    lockBodyScroll();
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !document.body.querySelector('[data-vaul-drawer][data-state="open"]')) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      unlockBodyScroll();
    };
  }, [open, hidden]);

  if (hidden) return null;

  const drawer = (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="ai-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setOpen(false)}
            aria-hidden="true"
            className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm md:bg-black/30"
          />
          <motion.div
            key="ai-panel"
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 360, damping: 30 }}
            role="dialog"
            aria-modal="true"
            aria-label="AI Finance Assistant"
            className="fixed bottom-0 left-0 right-0 z-[80] w-full max-w-full h-[88dvh] max-h-[92dvh] rounded-t-2xl md:inset-auto md:bottom-6 md:right-6 md:w-[410px] md:max-w-[calc(100vw-2rem)] md:h-[580px] md:max-h-[calc(100dvh-5rem)] md:rounded-2xl flex flex-col bg-[#121A17] shadow-2xl border-t md:border border-[#1F2D27] overflow-hidden overflow-x-hidden"
          >
            <AIChatWorkspace
              mode="drawer"
              currency={currency}
              onTransactionCreated={onTransactionCreated}
              onBatchSaved={onBatchSaved}
              onClose={() => setOpen(false)}
            />
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );

  return (
    <>
      {variant === 'none' ? null : variant === 'header' ? (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label="Toggle AI Assistant"
          aria-expanded={open}
          title="AI Finance Assistant"
          className={`relative p-2 rounded-xl transition-colors flex-shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
            open
              ? 'bg-emerald-50 dark:bg-white/10 text-[#10B981] dark:text-[#34D399]'
              : 'hover:bg-[#efe8d8] dark:hover:bg-white/10 text-[#10B981] dark:text-[#34D399]'
          }`}
        >
          {open ? <AppIcon name="x" size={19} /> : <Sparkles size={19} strokeWidth={2} />}
        </button>
      ) : (
        <motion.button
          type="button"
          whileHover={{ scale: 1.04 }}
          whileTap={{ scale: 0.95 }}
          onClick={() => setOpen((o) => !o)}
          aria-label="Ask AI Assistant"
          title="AI Finance Assistant"
          style={{ touchAction: 'manipulation' }}
          className={`${
            stacked ? 'h-12 px-4' : 'fixed right-4 sm:right-6 z-30 h-12 px-4 mm-fab-anchor'
          } rounded-full bg-[#131F1B]/[0.92] backdrop-blur-md text-white border border-emerald-400/50 shadow-[0_8px_24px_rgba(0,0,0,0.34)] flex items-center gap-2 text-[13px] font-semibold tracking-tight transition-transform outline-none focus-visible:ring-2 focus-visible:ring-emerald-400`}
        >
          {open ? <AppIcon name="x" size={18} /> : <Sparkles size={18} strokeWidth={2} className="text-[#34D399]" />}
          <span>{open ? 'Close' : 'Ask AI'}</span>
        </motion.button>
      )}

      {typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer}
    </>
  );
}
