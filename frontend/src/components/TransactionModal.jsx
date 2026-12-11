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

const DEFAULT_CATEGORIES = ['Food/Dining', 'Housing/Rent', 'Transport', 'Entertainment', 'Utilities', 'Healthcare', 'Shopping', 'Other'];

const TransactionModal = ({ isOpen, onClose, onSuccess, currency = 'BDT' }) => {
  const [form, setForm] = useState({
    amount: '',
    type: 'expense',
    category: 'Food/Dining',
    date: new Date().toISOString().split('T')[0],
    note: '',
    wallet_id: '',
  });
  const [categories, setCategories] = useState(DEFAULT_CATEGORIES);
  const [wallets, setWallets] = useState([]);
  const [aiSuggestion, setAiSuggestion] = useState(null);
  const [userOverrodeCat, setUserOverrodeCat] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const debounceRef = useRef(null);

  const currencySymbol = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[currency] || '৳';

  useEffect(() => {
    if (!isOpen) return;
    setUserOverrodeCat(false);
    setAiSuggestion(null);
    // Immediately hydrate cached/vault categories & wallets so they work offline or on slow cold starts
    const vault = readVaultSync(getCurrentUserEmail());
    const cachedCats = readCachedResponse({ url: '/api/categories' });
    const cachedCatNames = (cachedCats?.categories || []).map(c => c.name);
    const vaultCatNames = [...DEFAULT_CATEGORIES, ...((vault?.custom_categories || []).map(c => c.name))];
    const initCats = cachedCatNames.length > 0 ? cachedCatNames : vaultCatNames;
    if (initCats.length > 0) setCategories(Array.from(new Set(initCats)));

    const cachedWallets = readCachedResponse({ url: '/api/wallets' });
    const initWallets = cachedWallets?.wallets || vault?.wallets || [];
    if (initWallets.length > 0) setWallets(initWallets);

    if (!isHardOffline()) {
      categoriesAPI.list()
        .then((res) => {
          const list = (res.data?.categories || []).map((c) => c.name);
          if (list.length > 0) setCategories(list);
        })
        .catch(() => {});
      walletsAPI.list()
        .then((res) => setWallets(res.data?.wallets || []))
        .catch(() => {});
    }
  }, [isOpen]);

  // Debounced NLP auto-categorization when note changes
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
          if (!userOverrodeCat) {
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
  }, [form.note, form.amount, isOpen, userOverrodeCat]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    if (name === 'category') {
      setUserOverrodeCat(true);
    }
    setForm((prev) => ({ ...prev, [name]: value }));
    if (error) setError('');
  };

  const resetForm = () => {
    setForm({
      amount: '',
      type: 'expense',
      category: 'Food/Dining',
      date: new Date().toISOString().split('T')[0],
      note: '',
      wallet_id: '',
    });
    setAiSuggestion(null);
    setUserOverrodeCat(false);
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
    if (!form.amount || parseFloat(form.amount) <= 0) {
      setError('Please enter a valid amount greater than 0');
      return;
    }
    const payload = {
      amount: parseFloat(form.amount),
      type: form.type,
      category: form.category,
      date: new Date(form.date).toISOString(),
      note: form.note || null,
      wallet_id: form.wallet_id ? parseInt(form.wallet_id, 10) : null,
    };

    if (isHardOffline()) {
      saveOffline(payload);
      return;
    }

    setLoading(true);
    try {
      await transactionsAPI.create(payload);
      resetForm();
      if (onSuccess) onSuccess({ offline: false });
      onClose();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        saveOffline(payload);
      } else {
        const detail = err.response && err.response.data && err.response.data.detail;
        setError(detail || 'Failed to add transaction. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="mm-neon-card mm-neon-cyan bg-white dark:bg-[#102119] rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-md border border-slate-100 dark:border-cyan-500/35 overflow-hidden max-h-[92dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="h-[3px] w-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(34,211,238,0.7)]" />
        <div className="sm:hidden flex justify-center pt-2.5">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-emerald-700/60" />
        </div>
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-gray-100 dark:border-emerald-900/50">
          <h2 className="text-xl font-bold text-gray-800 dark:text-emerald-50 flex items-center gap-2.5">
            <div className="p-2 bg-emerald-100 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-500/35 rounded-xl shadow-[0_0_14px_rgba(16,185,129,0.25)]">
              <AppIcon name="plus" size={18} className="text-emerald-600 dark:text-emerald-400" />
            </div>
            Add Transaction
          </h2>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 dark:hover:bg-emerald-950/60 rounded-lg transition-colors">
            <AppIcon name="x" size={20} className="text-gray-500 dark:text-emerald-300" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] sm:pb-5 space-y-4">
          {error && (
            <div className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-300 text-sm">
              {error}
            </div>
          )}

          {/* Type Toggle */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200 mb-1.5">Transaction Type</label>
            <div className="flex gap-2">
              {['expense', 'income'].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, type: t }))}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
                    form.type === t
                      ? t === 'expense'
                        ? 'bg-gradient-to-r from-rose-500 to-orange-500 text-white shadow-[0_0_16px_rgba(244,63,94,0.4)]'
                        : 'bg-gradient-to-r from-emerald-500 to-teal-500 text-white shadow-[0_0_16px_rgba(16,185,129,0.4)]'
                      : 'bg-gray-100 dark:bg-[#0d1c15] border border-transparent dark:border-emerald-900/50 text-gray-600 dark:text-emerald-200/70 hover:bg-gray-200 dark:hover:bg-emerald-950/50'
                  }`}
                >
                  <AppIcon name={t === 'expense' ? 'trending-down' : 'trending-up'} size={16} />
                  <span>{t === 'expense' ? 'Expense' : 'Income'}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Amount + Date */}
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
            <div className="min-w-0">
              <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200 mb-1.5">Amount</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 dark:text-emerald-400 font-bold">{currencySymbol}</span>
                <input
                  type="number"
                  name="amount"
                  value={form.amount}
                  onChange={handleChange}
                  placeholder="0.00"
                  step="0.01"
                  min="0.01"
                  className="w-full min-w-0 h-[44px] pl-8 pr-3 py-2 border border-gray-200 dark:border-emerald-900/60 bg-white dark:bg-[#0d1c15] text-gray-900 dark:text-emerald-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 mm-tabular font-semibold"
                  required
                />
              </div>
            </div>
            <div className="min-w-0">
              <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200 mb-1.5">Date</label>
              <input
                type="date"
                name="date"
                value={form.date}
                onChange={handleChange}
                className="w-full min-w-0 max-w-full h-[44px] px-3 py-2 border border-gray-200 dark:border-emerald-900/60 bg-white dark:bg-[#0d1c15] text-gray-900 dark:text-emerald-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 appearance-none"
              />
            </div>
          </div>

          {/* Note (with AI Auto-Category detection) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200">Note (AI auto-categorizes)</label>
              {aiSuggestion && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-700/60">
                  <AppIcon name="sparkles" size={12} className="text-amber-500 dark:text-amber-400" />
                  AI: {aiSuggestion.category} ({Math.round(aiSuggestion.confidence * 100)}%)
                </span>
              )}
            </div>
            <input
              type="text"
              name="note"
              value={form.note}
              onChange={handleChange}
              placeholder="e.g. Pathao ride, Kacchi lunch, WiFi bill..."
              className="w-full px-4 py-2.5 border border-gray-200 dark:border-emerald-900/60 bg-white dark:bg-[#0d1c15] text-gray-900 dark:text-emerald-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          {/* Category + Optional Wallet */}
          <div className={`grid gap-3 ${wallets.length > 0 ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : 'grid-cols-1'}`}>
            <div className="min-w-0">
              <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200 mb-1.5">Category</label>
              <select
                name="category"
                value={form.category}
                onChange={handleChange}
                className="w-full min-w-0 h-[44px] px-3 py-2 border border-gray-200 dark:border-emerald-900/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-[#0d1c15] text-gray-900 dark:text-emerald-50 text-sm"
              >
                {categories.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>

            {wallets.length > 0 && (
              <div className="min-w-0">
                <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200 mb-1.5 flex items-center gap-1">
                  <AppIcon name="wallet" size={14} className="text-emerald-500 dark:text-emerald-400" /> Wallet
                </label>
                <select
                  name="wallet_id"
                  value={form.wallet_id}
                  onChange={handleChange}
                  className="w-full min-w-0 h-[44px] px-3 py-2 border border-gray-200 dark:border-emerald-900/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-[#0d1c15] text-gray-900 dark:text-emerald-50 text-sm"
                >
                  <option value="">None / Unlinked</option>
                  {wallets.map((w) => (
                    <option key={w.id} value={w.id}>{w.icon} {w.name}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Submit */}
          <button
            type="submit"
            disabled={loading}
            className={`mm-neon-btn w-full py-3 rounded-xl font-semibold text-white transition-all ${
              loading ? 'bg-gray-400 cursor-not-allowed' : 'bg-gradient-to-r from-emerald-600 via-teal-500 to-cyan-500 hover:from-emerald-500 hover:to-cyan-400 active:scale-[0.98]'
            }`}
          >
            {loading ? 'Adding...' : 'Add Transaction'}
          </button>
        </form>
      </div>
    </div>
  );
};

export default TransactionModal;
