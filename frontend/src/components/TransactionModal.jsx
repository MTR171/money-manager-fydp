import React, { useState, useEffect, useRef } from 'react';
import AppIcon from './AppIcon';
import {
  transactionsAPI,
  analyticsAPI,
  categoriesAPI,
  walletsAPI,
  updateCachedTransactions,
  updateCachedDashboard,
  readCachedResponse,
  writeCachedResponse,
  getCurrentUserEmail,
} from '../api/client';
import { enqueue, isHardOffline } from '../services/offlineSyncService';
import { readVaultSync, patchLocalVault } from '../services/vaultService';
import { normalizeCategory } from '../utils/categories';

const EXPENSE_INLINE_CHIPS = [
  'Food/Dining',
  'Tea/Snacks',
  'Transport',
  'Housing/Rent',
  'Utilities',
  'Education',
  'Entertainment',
  'Shopping',
];

const EXPENSE_MORE_CHIPS = [
  'Groceries',
  'Healthcare',
  'Personal Care',
  'Gaming/Subs',
  'Trips/Gifts',
  'Semester/Exam Fees',
  'Academic',
  'Savings',
];

const INCOME_CHIPS = [
  'Home Allowance',
  'Tuition/Part-time',
  'Edu Fee (Separate)',
  'Gift/Salami',
  'Cashback/Refund',
  'Other',
];

const localSuggestSectors = (note = '', amount = 0, type = 'expense') => {
  const text = String(note || '').toLowerCase();
  if (type === 'income') {
    if (/(edu|semester|reg|exam|meem|fee)/.test(text)) return ['Edu Fee (Separate)', 'Home Allowance', 'Gift/Salami'];
    if (/(tuition|student|part)/.test(text)) return ['Tuition/Part-time', 'Home Allowance', 'Cashback/Refund'];
    return Number(amount) >= 10000
      ? ['Edu Fee (Separate)', 'Home Allowance', 'Gift/Salami']
      : ['Home Allowance', 'Tuition/Part-time', 'Cashback/Refund'];
  }
  if (/(tea|cha|চা|snack|নাস্তা|coffee)/.test(text)) return ['Tea/Snacks', 'Food/Dining', 'Entertainment'];
  if (/(rickshaw|রিকশা|bus|pathao|cng|uber|fare)/.test(text)) return ['Transport', 'Food/Dining', 'Entertainment'];
  if (/(semester|exam|retake|reg|fee|tuition|education|books|photocopy)/.test(text)) return ['Education', 'Semester/Exam Fees', 'Utilities'];
  return Number(amount) > 0 && Number(amount) <= 80
    ? ['Tea/Snacks', 'Transport', 'Food/Dining']
    : ['Food/Dining', 'Transport', 'Entertainment'];
};

const TransactionModal = ({ isOpen, onClose, onSuccess, currency = 'BDT' }) => {
  const [form, setForm] = useState({
    amount: '',
    type: 'expense',
    category: '',
    date: new Date().toISOString().split('T')[0],
    note: '',
    wallet_id: '',
  });
  const [customCategories, setCustomCategories] = useState([]);
  const [showMoreCats, setShowMoreCats] = useState(false);
  const [wallets, setWallets] = useState([]);
  const [aiSuggestion, setAiSuggestion] = useState(null);
  const [suggestedOnError, setSuggestedOnError] = useState([]);
  const [userOverrodeCat, setUserOverrodeCat] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const debounceRef = useRef(null);

  const currencySymbol = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[currency] || '৳';

  useEffect(() => {
    if (!isOpen) return;
    setUserOverrodeCat(false);
    setAiSuggestion(null);
    setSuggestedOnError([]);
    setShowMoreCats(false);
    setError('');

    const vault = readVaultSync(getCurrentUserEmail());
    const cachedCats = readCachedResponse({ url: '/api/categories' });
    const initCustom = (cachedCats?.custom_categories || vault?.custom_categories || []).map(c => c.name).filter(Boolean);
    if (initCustom.length > 0) setCustomCategories(Array.from(new Set(initCustom)));

    const cachedWallets = readCachedResponse({ url: '/api/wallets' });
    const initWallets = cachedWallets?.wallets || vault?.wallets || [];
    if (initWallets.length > 0) setWallets(initWallets);

    if (!isHardOffline()) {
      categoriesAPI.list()
        .then((res) => {
          const list = (res.data?.custom_categories || []).map((c) => c.name).filter(Boolean);
          setCustomCategories(Array.from(new Set(list)));
        })
        .catch(() => {});
      walletsAPI.list()
        .then((res) => setWallets(res.data?.wallets || []))
        .catch(() => {});
    }
  }, [isOpen]);

  // Debounced NLP auto-categorization hint (never overwrites explicit chip choice)
  useEffect(() => {
    if (!isOpen) return;
    const noteTrimmed = (form.note || '').trim();
    if (noteTrimmed.length < 2 || isHardOffline()) {
      setAiSuggestion(null);
      return;
    }
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await analyticsAPI.predictCategory(noteTrimmed, parseFloat(form.amount) || 0);
        const { category, confidence } = res.data || {};
        if (category && confidence >= 0.7) {
          setAiSuggestion({ category, confidence });
          if (!userOverrodeCat && !form.category) {
            setForm((prev) => ({ ...prev, category }));
          }
        } else {
          setAiSuggestion(null);
        }
      } catch {
        setAiSuggestion(null);
      }
    }, 350);
    return () => clearTimeout(debounceRef.current);
  }, [form.note, form.amount, form.category, isOpen, userOverrodeCat]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    if (error) setError('');
  };

  const handlePickCategory = (cat) => {
    setUserOverrodeCat(true);
    setSuggestedOnError([]);
    setError('');
    setForm((prev) => ({ ...prev, category: cat }));
  };

  const handleSwitchType = (nextType) => {
    setUserOverrodeCat(false);
    setSuggestedOnError([]);
    setError('');
    setShowMoreCats(false);
    setForm((prev) => ({ ...prev, type: nextType, category: '' }));
  };

  const resetForm = () => {
    setForm({
      amount: '',
      type: 'expense',
      category: '',
      date: new Date().toISOString().split('T')[0],
      note: '',
      wallet_id: '',
    });
    setAiSuggestion(null);
    setSuggestedOnError([]);
    setUserOverrodeCat(false);
    setShowMoreCats(false);
    setError('');
  };

  const saveOffline = (payload) => {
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
      const nextWallets = wallets.map(w => (
        Number(w.id) === Number(payload.wallet_id)
          ? { ...w, balance: Math.round(((Number(w.balance) || 0) + delta) * 100) / 100 }
          : w
      ));
      const totalBal = nextWallets.reduce((s, w) => s + Number(w.balance || 0), 0);
      writeCachedResponse({ url: '/api/wallets' }, { wallets: nextWallets, total_balance: totalBal });
      patchLocalVault((v) => ({ ...v, wallets: nextWallets }));
    }
    resetForm();
    if (onSuccess) onSuccess({ offline: true, transaction: optimisticTx });
    onClose();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const amt = parseFloat(form.amount);
    if (!amt || amt <= 0) {
      setError('Please enter a valid amount greater than 0');
      return;
    }

    const payload = {
      amount: amt,
      type: form.type,
      category: (form.category || '').trim() || undefined,
      date: new Date(form.date).toISOString(),
      note: (form.note || '').trim() || null,
      wallet_id: form.wallet_id ? parseInt(form.wallet_id, 10) : null,
    };

    if (isHardOffline()) {
      if (!payload.category) {
        setError('Pick a quick sector chip to save.');
        setSuggestedOnError(localSuggestSectors(form.note, amt, form.type));
        return;
      }
      saveOffline(payload);
      return;
    }

    setLoading(true);
    try {
      const res = await transactionsAPI.create(payload);
      resetForm();
      if (onSuccess) onSuccess({ offline: false, transaction: res?.data || null });
      onClose();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        if (!payload.category) {
          setError('Pick a quick sector chip to save.');
          setSuggestedOnError(localSuggestSectors(form.note, amt, form.type));
        } else {
          saveOffline(payload);
        }
      } else {
        const detail = err.response?.data?.detail;
        if (detail && typeof detail === 'object') {
          setError(detail.message || 'Please choose a sector.');
          if (Array.isArray(detail.suggested_categories)) {
            setSuggestedOnError(detail.suggested_categories);
          }
        } else {
          setError(detail || 'Failed to add transaction. Please try again.');
        }
      }
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  const extraExpenseChips = Array.from(
    new Set([
      ...EXPENSE_MORE_CHIPS,
      ...customCategories.filter(
        (c) => !EXPENSE_INLINE_CHIPS.includes(c) && !EXPENSE_MORE_CHIPS.includes(c)
      ),
    ])
  );
  const activeInlineChips = form.type === 'income' ? INCOME_CHIPS : EXPENSE_INLINE_CHIPS;
  const chipSelectedIsInMore = form.type === 'expense' && extraExpenseChips.includes(form.category);

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#121A17] rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-md border border-slate-100 dark:border-[#1F2D27] overflow-hidden max-h-[92dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden flex justify-center pt-2.5 flex-shrink-0">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-white/20" />
        </div>
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 dark:border-[#1F2D27] flex-shrink-0">
          <h2 className="text-lg font-bold text-gray-800 dark:text-emerald-50 flex items-center gap-2.5">
            <div className="p-2 bg-emerald-100 dark:bg-[#18221E] border border-emerald-200 dark:border-[#1F2D27] rounded-xl">
              <AppIcon name="plus" size={17} className="text-emerald-600 dark:text-[#10B981]" />
            </div>
            Quick Add
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 hover:bg-gray-100 dark:hover:bg-white/10 rounded-lg transition-colors"
          >
            <AppIcon name="x" size={19} className="text-gray-500 dark:text-slate-300" />
          </button>
        </div>

        {/* Form */}
        <form
          onSubmit={handleSubmit}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))] sm:pb-5 space-y-4"
        >
          {error && (
            <div className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/70 rounded-xl text-red-700 dark:text-red-300 text-xs space-y-2">
              <p className="font-medium">{error}</p>
              {suggestedOnError.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {suggestedOnError.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => handlePickCategory(cat)}
                      className="px-2.5 py-1 rounded-full bg-white dark:bg-[#18221E] border border-emerald-500/60 text-emerald-700 dark:text-[#10B981] font-semibold text-xs hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                    >
                      + {cat}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Type Toggle */}
          <div className="flex gap-2">
            {['expense', 'income'].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => handleSwitchType(t)}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
                  form.type === t
                    ? t === 'expense'
                      ? 'bg-rose-500 text-white'
                      : 'bg-[#10B981] text-[#052016]'
                    : 'bg-gray-100 dark:bg-[#18221E] border border-transparent dark:border-[#1F2D27] text-gray-600 dark:text-slate-300 hover:bg-gray-200 dark:hover:bg-white/10'
                }`}
              >
                <AppIcon name={t === 'expense' ? 'trending-down' : 'trending-up'} size={15} />
                <span>{t === 'expense' ? 'Expense' : 'Income'}</span>
              </button>
            ))}
          </div>

          {/* Amount + Date */}
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
            <div className="min-w-0">
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5">Amount</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 dark:text-[#10B981] font-bold">{currencySymbol}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  name="amount"
                  value={form.amount}
                  onChange={handleChange}
                  placeholder="0"
                  step="0.01"
                  min="0.01"
                  autoFocus
                  className="w-full min-w-0 h-[44px] pl-8 pr-3 py-2 border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-sm rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 mm-tabular font-semibold"
                  required
                />
              </div>
            </div>
            <div className="min-w-0">
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5">Date</label>
              <input
                type="date"
                name="date"
                value={form.date}
                onChange={handleChange}
                className="w-full min-w-0 max-w-full h-[44px] px-3 py-2 border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-sm rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 appearance-none"
              />
            </div>
          </div>

          {/* 1-Tap Sector Chips */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-400">
                Sector {form.category ? <span className="text-emerald-600 dark:text-[#10B981] font-semibold">· {form.category}</span> : ''}
              </label>
              {aiSuggestion && (
                <button
                  type="button"
                  onClick={() => handlePickCategory(aiSuggestion.category)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-[#18221E] text-emerald-700 dark:text-[#10B981] border border-emerald-200 dark:border-[#10B981]/40"
                >
                  <AppIcon name="sparkles" size={11} />
                  {aiSuggestion.category}
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {activeInlineChips.map((chip) => {
                const active = form.category === chip;
                return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handlePickCategory(chip)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all active:scale-95 ${
                      active
                        ? 'bg-[#10B981] text-[#052016] border-[#10B981]'
                        : 'bg-gray-50 dark:bg-[#18221E] text-gray-700 dark:text-slate-200 border-gray-200 dark:border-[#1F2D27] hover:border-emerald-500/60'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}

              {form.type === 'expense' && (
                <button
                  type="button"
                  onClick={() => setShowMoreCats((v) => !v)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                    showMoreCats || chipSelectedIsInMore
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-[#10B981] border-emerald-400/60'
                      : 'bg-transparent text-gray-500 dark:text-slate-400 border-dashed border-gray-300 dark:border-white/15 hover:border-emerald-500/50'
                  }`}
                >
                  {showMoreCats ? 'Less' : 'More +'}
                </button>
              )}
            </div>

            {form.type === 'expense' && (showMoreCats || chipSelectedIsInMore) && (
              <div className="flex flex-wrap gap-1.5 mt-2 pt-2 border-t border-gray-100 dark:border-[#1F2D27]">
                {extraExpenseChips.map((chip) => {
                  const active = form.category === chip;
                  return (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => handlePickCategory(chip)}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-all active:scale-95 ${
                        active
                          ? 'bg-[#10B981] text-[#052016] border-[#10B981]'
                          : 'bg-gray-50 dark:bg-[#0B0F0E] text-gray-600 dark:text-slate-300 border-gray-200 dark:border-[#1F2D27] hover:border-emerald-500/50'
                      }`}
                    >
                      {chip}
                    </button>
                  );
                })}
              </div>
            )}

            {form.category === 'Other' && (
              <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-300/90">
                Optional: add a quick 1–2 word note below so forecasts stay accurate.
              </p>
            )}
          </div>

          {/* Optional Note + Wallet */}
          <div className={`grid gap-3 ${wallets.length > 0 ? 'grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]' : 'grid-cols-1'}`}>
            <div className="min-w-0">
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5">Note (optional)</label>
              <input
                type="text"
                name="note"
                value={form.note}
                onChange={handleChange}
                placeholder="e.g. চা, rickshaw..."
                className="w-full h-[44px] px-3 py-2 border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-sm rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {wallets.length > 0 && (
              <div className="min-w-0">
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5 flex items-center gap-1">
                  <AppIcon name="wallet" size={12} className="text-[#10B981]" /> Wallet
                </label>
                <select
                  name="wallet_id"
                  value={form.wallet_id}
                  onChange={handleChange}
                  className="w-full min-w-0 h-[44px] px-2.5 py-2 border border-gray-200 dark:border-[#1F2D27] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-sm"
                >
                  <option value="">Unlinked</option>
                  {wallets.map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Submit */}
          <button
            type="submit"
            disabled={loading}
            className={`w-full py-3 rounded-xl font-semibold text-sm transition-all ${
              loading
                ? 'bg-gray-400 text-white cursor-not-allowed'
                : 'bg-[#10B981] hover:bg-[#34D399] text-[#052016] active:scale-[0.98]'
            }`}
          >
            {loading ? 'Saving...' : `Save ${form.type === 'income' ? 'Income' : 'Expense'}`}
          </button>
        </form>
      </div>
    </div>
  );
};

export default TransactionModal;
