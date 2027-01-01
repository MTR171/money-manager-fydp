import React, { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import AppIcon from './AppIcon';
import apiClient, { authAPI, budgetsAPI, categoriesAPI, writeCachedResponse, readCachedResponse, getCurrentUserEmail } from '../api/client';
import { enqueue, isHardOffline } from '../services/offlineSyncService';
import { patchLocalVault, readVaultSync, scheduleVaultSnapshot } from '../services/vaultService';
import { DEFAULT_CATEGORY_ITEMS } from '../utils/categories';

const fmt = (amount, currency = 'BDT') => {
  const symbols = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' };
  const sym = symbols[currency] || '৳';
  return `${sym}${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
};

const DEFAULT_CATEGORIES = DEFAULT_CATEGORY_ITEMS.map(({ name, icon }) => ({ name, icon }));

const MONTHS = [
  { val: 1, label: 'January' },  { val: 2, label: 'February' }, { val: 3, label: 'March' },
  { val: 4, label: 'April' },    { val: 5, label: 'May' },      { val: 6, label: 'June' },
  { val: 7, label: 'July' },     { val: 8, label: 'August' },   { val: 9, label: 'September' },
  { val: 10, label: 'October' }, { val: 11, label: 'November' },{ val: 12, label: 'December' },
];

const YEARS = Array.from({ length: Math.max(5, new Date().getFullYear() - 2024 + 3) }, (_, i) => 2024 + i);

const ProgressBar = ({ pct }) => {
  const color = pct >= 100
    ? 'bg-red-500 shadow-[0_0_12px_rgba(239,68,68,0.65)]'
    : pct >= 80
    ? 'bg-amber-500 shadow-[0_0_12px_rgba(245,158,11,0.65)]'
    : 'bg-emerald-500 shadow-[0_0_12px_rgba(16,185,129,0.65)]';
  const width = Math.min(pct, 100);
  return (
    <div className="w-full bg-slate-100 dark:bg-slate-700 rounded-full h-2.5 overflow-hidden">
      <motion.div
        initial={{ width: 0 }}
        animate={{ width: `${width}%` }}
        transition={{ duration: 0.55, ease: 'easeOut' }}
        className={`${color} h-2.5 rounded-full`}
      />
    </div>
  );
};

const MonthYearPicker = ({ month, year, onMonth, onYear }) => (
  <div className="flex gap-2">
    <select
      value={month}
      onChange={e => onMonth(Number(e.target.value))}
      className="p-2 border border-slate-200 dark:border-slate-600 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-sm"
    >
      {MONTHS.map(m => <option key={m.val} value={m.val}>{m.label}</option>)}
    </select>
    <select
      value={year}
      onChange={e => onYear(Number(e.target.value))}
      className="p-2 border border-slate-200 dark:border-slate-600 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-sm"
    >
      {YEARS.map(y => <option key={y} value={y}>{y}</option>)}
    </select>
  </div>
);

const MyBudgetsTab = ({ currency, user, onUserUpdate }) => {
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year,  setYear]  = useState(new Date().getFullYear());
  const [budgets, setBudgets] = useState({});
  const [categoryList, setCategoryList] = useState(DEFAULT_CATEGORIES);
  const [loading, setLoading] = useState(true);
  const [alerts,  setAlerts]  = useState([]);
  const [rolloverBanner, setRolloverBanner] = useState('');

  // Adaptive Draft v2.0 state
  const [adaptivePlan, setAdaptivePlan] = useState(null);
  const [hintInput, setHintInput] = useState(() => (user?.monthly_base_income_hint ? String(user.monthly_base_income_hint) : ''));
  const [savingHint, setSavingHint] = useState(false);
  const [applyingDraft, setApplyingDraft] = useState(false);
  const [editingDraft, setEditingDraft] = useState(false);
  const [showEventsPanel, setShowEventsPanel] = useState(false);
  const [expectedEvents, setExpectedEvents] = useState([]);
  const [eventForm, setEventForm] = useState({
    title: '',
    expected_amount_min: '',
    expected_amount_max: '',
    due_months: '1,5,9',
  });
  const [savingEvent, setSavingEvent] = useState(false);

  // Budget Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedCat, setSelectedCat] = useState(null);
  const [limitInput,  setLimitInput]  = useState('');
  const [rolloverEnabled, setRolloverEnabled] = useState(false);
  const [saving,      setSaving]      = useState(false);
  const [modalError,  setModalError]  = useState('');

  // Custom Category Modal state
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatForm, setNewCatForm] = useState({ name: '', icon: '📌', color: '#10b981' });
  const [catSaving, setCatSaving] = useState(false);
  const [catError, setCatError] = useState('');

  const fetchStatus = useCallback(async () => {
    try {
      setLoading(true);
      const cachedCats = readCachedResponse({ url: '/api/categories' });
      const vault = readVaultSync(getCurrentUserEmail());
      const vaultCustom = Array.isArray(vault?.custom_categories)
        ? vault.custom_categories.map(c => ({ ...c, is_custom: true }))
        : [];
      const fallbackCatPayload = cachedCats || { categories: [...DEFAULT_CATEGORIES, ...vaultCustom] };

      const [statusRes, catRes, adaptiveRes, eventsRes] = await Promise.all([
        budgetsAPI.status(month, year),
        categoriesAPI.list().catch(() => ({ data: fallbackCatPayload })),
        budgetsAPI.getAdaptivePlan(month, year).catch(() => ({ data: null })),
        budgetsAPI.getExpectedEvents().catch(() => ({ data: [] })),
      ]);

      if (adaptiveRes?.data) {
        setAdaptivePlan(adaptiveRes.data);
        if (adaptiveRes.data.monthly_base_income_hint > 0 && !hintInput) {
          setHintInput(String(adaptiveRes.data.monthly_base_income_hint));
        }
      }
      if (Array.isArray(eventsRes?.data)) {
        setExpectedEvents(eventsRes.data);
      }

      const fetchedCats = catRes.data?.categories || fallbackCatPayload.categories || DEFAULT_CATEGORIES;
      setCategoryList(fetchedCats);

      const data = Array.isArray(statusRes.data) ? statusRes.data : [];
      const budgetMap = {};
      const newAlerts = [];
      data.forEach(item => {
        budgetMap[item.category] = {
          limit:           item.monthly_limit,
          rolloverEnabled: Boolean(item.rollover_enabled),
          rolloverAmount:  Number(item.rollover_amount || 0),
          effectiveLimit:  Number(item.effective_limit || item.monthly_limit || 0),
          spent:           item.spent,
          status:          item.status,
          pct:             item.percentage,
        };
        const cap = Number(item.effective_limit || item.monthly_limit || 0);
        if (cap > 0 && item.spent >= cap) {
          newAlerts.push(item.category);
        }
      });
      setBudgets(budgetMap);
      setAlerts(newAlerts);
      if (catRes.data?.custom_categories && !catRes._fromOfflineCache) {
        patchLocalVault((v) => ({ ...v, custom_categories: catRes.data.custom_categories }));
      }
    } catch (err) {
      console.error('[BudgetsView] fetchStatus error:', err);
      const vault = readVaultSync(getCurrentUserEmail());
      if (vault) {
        if (Array.isArray(vault.custom_categories)) {
          setCategoryList([...DEFAULT_CATEGORIES, ...vault.custom_categories.map(c => ({ ...c, is_custom: true }))]);
        }
        if (Array.isArray(vault.category_budgets)) {
          const budgetMap = {};
          vault.category_budgets
            .filter(cb => Number(cb.month) === month && Number(cb.year) === year)
            .forEach(cb => {
              const eff = Number(cb.monthly_limit || 0) + (cb.rollover_enabled ? Number(cb.rollover_amount || 0) : 0);
              budgetMap[cb.category] = {
                limit: Number(cb.monthly_limit || 0),
                rolloverEnabled: Boolean(cb.rollover_enabled),
                rolloverAmount: Number(cb.rollover_amount || 0),
                effectiveLimit: eff,
                spent: 0,
                status: 'safe',
                pct: 0,
              };
            });
          setBudgets(budgetMap);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [month, year]);

  useEffect(() => {
    fetchStatus();
    const onSynced = () => fetchStatus();
    window.addEventListener('mm-data-synced', onSynced);
    return () => window.removeEventListener('mm-data-synced', onSynced);
  }, [fetchStatus]);

  const openModal = (catName, currentData = {}) => {
    setSelectedCat(catName);
    setLimitInput(currentData.limit > 0 ? String(currentData.limit) : '');
    setRolloverEnabled(Boolean(currentData.rolloverEnabled));
    setModalError('');
    setIsModalOpen(true);
  };

  const handleDeleteBudget = async (catName = selectedCat) => {
    if (!catName) return;
    setSaving(true);
    setModalError('');
    try {
      await budgetsAPI.deleteByCategory(catName, month, year);
      setIsModalOpen(false);
      await fetchStatus();
      scheduleVaultSnapshot();
    } catch (err) {
      if (err?.response?.status === 404) {
        setIsModalOpen(false);
        await fetchStatus();
      } else {
        setModalError(err?.response?.data?.detail || 'Failed to delete budget. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSetLimit = async e => {
    e.preventDefault();
    const trimmed = String(limitInput ?? '').trim();
    const val = Number(trimmed);
    if (trimmed === '' || Number.isNaN(val) || val < 0) {
      setModalError('Please enter a valid amount (0 to remove budget).');
      return;
    }
    if (val === 0) {
      if (budgets[selectedCat]?.limit > 0) {
        await handleDeleteBudget(selectedCat);
      } else {
        setIsModalOpen(false);
      }
      return;
    }
    setSaving(true);
    const payload = {
      category: selectedCat,
      monthly_limit: val,
      month,
      year,
      rollover_enabled: rolloverEnabled,
    };
    const saveOffline = () => {
      enqueue({ entity: 'budget', op: 'UPSERT', payload });
      setBudgets(prev => ({
        ...prev,
        [selectedCat]: {
          ...(prev[selectedCat] || { spent: 0, rolloverAmount: 0 }),
          limit: val,
          effectiveLimit: val,
          rolloverEnabled,
        },
      }));
      patchLocalVault((v) => {
        const list = Array.isArray(v.category_budgets) ? [...v.category_budgets] : [];
        const idx = list.findIndex(cb => cb.category === selectedCat && Number(cb.month) === month && Number(cb.year) === year);
        const item = { category: selectedCat, monthly_limit: val, month, year, rollover_enabled: rolloverEnabled, rollover_amount: 0 };
        if (idx >= 0) list[idx] = { ...list[idx], ...item };
        else list.push(item);
        return { ...v, category_budgets: list };
      });
      setIsModalOpen(false);
      setRolloverBanner('Budget saved locally — queued for cloud sync.');
      setTimeout(() => setRolloverBanner(''), 3500);
    };

    if (isHardOffline()) {
      saveOffline();
      setSaving(false);
      return;
    }

    try {
      await budgetsAPI.set(payload);
      setIsModalOpen(false);
      await fetchStatus();
      scheduleVaultSnapshot();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        saveOffline();
      } else {
        setModalError(err.response?.data?.detail || 'Failed to save budget. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRolloverFromLastMonth = async () => {
    if (isHardOffline()) {
      enqueue({ entity: 'budget', op: 'ROLLOVER', payload: { month, year } });
      setRolloverBanner('Rollover queued locally — will run when back online.');
      setTimeout(() => setRolloverBanner(''), 3500);
      return;
    }
    try {
      const res = await budgetsAPI.rollover(month, year);
      setRolloverBanner(res.data?.message || 'Rollover completed!');
      setTimeout(() => setRolloverBanner(''), 4000);
      await fetchStatus();
      scheduleVaultSnapshot();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        enqueue({ entity: 'budget', op: 'ROLLOVER', payload: { month, year } });
        setRolloverBanner('Rollover queued locally — will sync when online.');
      } else {
        setRolloverBanner('Failed to run rollover.');
      }
    }
  };

  const handleCreateCustomCategory = async (e) => {
    e.preventDefault();
    if (!newCatForm.name.trim()) return;
    setCatSaving(true);
    setCatError('');
    const payload = {
      name: newCatForm.name.trim(),
      icon: newCatForm.icon || '📌',
      color: newCatForm.color || '#10b981',
      type: 'expense',
    };
    const createOffline = () => {
      const entry = enqueue({ entity: 'category', op: 'CREATE', payload });
      const item = { id: entry.localId, ...payload, is_custom: true };
      const nextCats = [...categoryList, item];
      setCategoryList(nextCats);
      writeCachedResponse({ url: '/api/categories' }, {
        categories: nextCats,
        custom_categories: nextCats.filter(c => c.is_custom),
      });
      patchLocalVault((v) => ({ ...v, custom_categories: [...(v.custom_categories || []), payload] }));
      setCatModalOpen(false);
      setNewCatForm({ name: '', icon: '📌', color: '#10b981' });
      setRolloverBanner('Category saved locally — queued for cloud sync.');
      setTimeout(() => setRolloverBanner(''), 3500);
    };

    if (isHardOffline()) {
      createOffline();
      setCatSaving(false);
      return;
    }

    try {
      await categoriesAPI.create(payload);
      setCatModalOpen(false);
      setNewCatForm({ name: '', icon: '📌', color: '#10b981' });
      await fetchStatus();
      scheduleVaultSnapshot();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        createOffline();
      } else {
        setCatError(err.response?.data?.detail || 'Could not add category');
      }
    } finally {
      setCatSaving(false);
    }
  };

  const handleDeleteCustomCategory = async (catId) => {
    if (!window.confirm('Delete this custom category?')) return;
    const deleteOffline = () => {
      if (!String(catId).startsWith('local_')) {
        enqueue({ entity: 'category', op: 'DELETE', payload: { id: catId } });
      }
      const nextCats = categoryList.filter(c => c.id !== catId);
      setCategoryList(nextCats);
      writeCachedResponse({ url: '/api/categories' }, {
        categories: nextCats,
        custom_categories: nextCats.filter(c => c.is_custom),
      });
      patchLocalVault((v) => ({
        ...v,
        custom_categories: (v.custom_categories || []).filter(c => c.id !== catId),
      }));
    };

    if (isHardOffline() || String(catId).startsWith('local_')) {
      deleteOffline();
      return;
    }
    try {
      await categoriesAPI.delete(catId);
      await fetchStatus();
      scheduleVaultSnapshot();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        deleteOffline();
      } else {
        setRolloverBanner(err.response?.data?.detail || 'Failed to delete category');
        setTimeout(() => setRolloverBanner(''), 3500);
      }
    }
  };

  const totalLimit = Object.values(budgets).reduce((s, b) => s + (b.effectiveLimit || b.limit || 0), 0);
  const totalSpent = Object.values(budgets).reduce((s, b) => s + (b.spent || 0), 0);
  const handleSaveIncomeHint = async (e) => {
    e.preventDefault();
    const val = Number(hintInput);
    if (!val || val <= 0) return;
    setSavingHint(true);
    try {
      const res = await authAPI.updateMe({ monthly_base_income_hint: val });
      if (onUserUpdate && res?.data) onUserUpdate(res.data);
      setRolloverBanner(`Base allowance hint saved: ${fmt(val, currency)}. Adaptive draft refreshed.`);
      await fetchStatus();
    } catch {
      setRolloverBanner('Could not save base income hint right now.');
    } finally {
      setSavingHint(false);
    }
  };

  const handleApplyAdaptiveDraft = async () => {
    if (!adaptivePlan) return;
    setApplyingDraft(true);
    try {
      const res = await budgetsAPI.applyAdaptivePlan({
        month: adaptivePlan.target_month,
        year: adaptivePlan.target_year,
        overwrite_existing: false,
      });
      setRolloverBanner(res?.data?.message || 'Applied adaptive draft!');
      setEditingDraft(false);
      await fetchStatus();
    } catch {
      setRolloverBanner('Failed to apply adaptive draft.');
    } finally {
      setApplyingDraft(false);
    }
  };

  const handleDismissAdaptiveDraft = async () => {
    if (!adaptivePlan) return;
    try {
      await budgetsAPI.dismissAdaptivePlan({
        month: adaptivePlan.target_month,
        year: adaptivePlan.target_year,
      });
      setAdaptivePlan((prev) => (prev ? { ...prev, dismissed: true } : prev));
    } catch {
      // non-fatal
    }
  };

  const handleCreateExpectedEvent = async (e) => {
    e.preventDefault();
    if (!eventForm.title.trim()) return;
    setSavingEvent(true);
    try {
      await budgetsAPI.createExpectedEvent({
        title: eventForm.title.trim(),
        category: 'Semester/Exam Fees',
        expected_amount_min: Number(eventForm.expected_amount_min) || 0,
        expected_amount_max: Number(eventForm.expected_amount_max) || Number(eventForm.expected_amount_min) || 0,
        due_months: eventForm.due_months.trim(),
      });
      setEventForm({ title: '', expected_amount_min: '', expected_amount_max: '', due_months: '1,5,9' });
      await fetchStatus();
    } catch {
      setRolloverBanner('Check event title and due months (e.g. 1,5,9).');
    } finally {
      setSavingEvent(false);
    }
  };

  const handleDeleteExpectedEvent = async (id) => {
    try {
      await budgetsAPI.deleteExpectedEvent(id);
      await fetchStatus();
    } catch {
      // non-fatal
    }
  };

  const anyLimitSet = totalLimit > 0;

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3">
        <div>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Set custom limits per category, enable auto-rollover of unused balances, or add custom categories.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => { setCatModalOpen(true); setCatError(''); }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 transition-colors"
          >
            <AppIcon name="tag" size={14} /> + New Category
          </button>
          <button
            type="button"
            onClick={handleRolloverFromLastMonth}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition-colors"
            title="Copy last month limits and carry forward unused budget balances"
          >
            <AppIcon name="rotate-cw" size={14} /> Rollover Last Month
          </button>
          <MonthYearPicker month={month} year={year} onMonth={setMonth} onYear={setYear} />
        </div>
      </div>

      {rolloverBanner && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-medium">
          {rolloverBanner}
        </div>
      )}

      {/* Optional skip-able base allowance onboarding input */}
      {adaptivePlan && adaptivePlan.needs_income_hint && (
        <form
          onSubmit={handleSaveIncomeHint}
          className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-4 flex flex-col sm:flex-row sm:items-center gap-3"
        >
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-gray-800 dark:text-emerald-50">
              Monthly allowance / base income? <span className="text-xs font-normal text-gray-400">(Optional)</span>
            </p>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              Helps scale your student plan without distorting it with semester or edu fees.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min="1"
              step="100"
              value={hintInput}
              onChange={(e) => setHintInput(e.target.value)}
              placeholder="e.g. 15000"
              className="w-32 px-3 py-2 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-sm mm-tabular outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <button
              type="submit"
              disabled={savingHint}
              className="px-3.5 py-2 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-xs font-semibold whitespace-nowrap disabled:opacity-50"
            >
              {savingHint ? 'Saving…' : 'Set Hint'}
            </button>
          </div>
        </form>
      )}

      {/* Adaptive Next-Month Draft Card (Apply / Edit / Dismiss) */}
      {adaptivePlan && !adaptivePlan.dismissed && Array.isArray(adaptivePlan.adaptive_draft) && adaptivePlan.adaptive_draft.length > 0 && (
        <div className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-gray-800 dark:text-emerald-50 flex items-center gap-1.5">
                  <AppIcon name="sparkles" size={15} className="text-[#10B981]" />
                  Adaptive Draft · {MONTHS.find(m => m.val === adaptivePlan.target_month)?.label} {adaptivePlan.target_year}
                </h3>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#18221E] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-[#1F2D27]">
                  {adaptivePlan.learning_label}
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 mm-tabular">
                Base: {fmt(adaptivePlan.reference_income_used, currency)} · Buffer ({adaptivePlan.buffer_pct}%): {fmt(adaptivePlan.buffer_amount, currency)} · Savings target: {fmt(adaptivePlan.target_savings_amount, currency)}
                {adaptivePlan.rebalanced && (
                  <span className="ml-1.5 text-amber-600 dark:text-amber-300 font-medium">· Rebalanced wants</span>
                )}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleApplyAdaptiveDraft}
                disabled={applyingDraft}
                className="px-3 py-1.5 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-xs font-semibold disabled:opacity-50"
              >
                {applyingDraft ? 'Applying…' : 'Apply'}
              </button>
              <button
                type="button"
                onClick={() => setEditingDraft(v => !v)}
                className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#18221E] border border-slate-200 dark:border-[#1F2D27] text-slate-700 dark:text-slate-200 text-xs font-semibold"
              >
                {editingDraft ? 'Done' : 'Edit'}
              </button>
              <button
                type="button"
                onClick={handleDismissAdaptiveDraft}
                className="px-2.5 py-1.5 rounded-xl text-xs font-medium text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-white/10"
              >
                Dismiss
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {adaptivePlan.adaptive_draft.slice(0, editingDraft ? 12 : 4).map((item) => (
              <div
                key={item.category}
                className="rounded-xl bg-slate-50 dark:bg-[#18221E] border border-slate-100 dark:border-[#1F2D27] px-3 py-2"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-medium text-gray-600 dark:text-slate-300 truncate">{item.category}</span>
                  {item.user_locked && (
                    <span className="text-[9px] px-1 py-0.5 rounded bg-slate-200 dark:bg-white/10 text-slate-600 dark:text-slate-300">Kept</span>
                  )}
                </div>
                <p className="text-sm font-bold text-gray-900 dark:text-emerald-50 mm-tabular mt-0.5">
                  {fmt(item.recommended_amount, currency)}
                </p>
                {item.trim_amount > 0 && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-300 mm-tabular">
                    Trim -{fmt(item.trim_amount, currency)}
                  </p>
                )}
              </div>
            ))}
          </div>

          {editingDraft && (
            <p className="text-[11px] text-gray-400 dark:text-slate-400">
              Existing user-set category budgets are never overwritten when you click Apply. Click Edit on any sector card below to customize individual limits.
            </p>
          )}
        </div>
      )}

      {/* Hidden/collapsible optional Expected Periodic Events quick form */}
      <div className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] overflow-hidden">
        <button
          type="button"
          onClick={() => setShowEventsPanel(v => !v)}
          className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors"
        >
          <span className="text-xs font-semibold text-gray-700 dark:text-slate-200 flex items-center gap-2">
            <AppIcon name="calendar" size={14} className="text-[#10B981]" />
            Expected Periodic Events (Semester / Edu Fees)
            {(expectedEvents.length + (adaptivePlan?.periodic_warnings?.filter(w => w.source === 'auto').length || 0)) > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 dark:bg-[#18221E] text-emerald-700 dark:text-[#10B981] text-[10px]">
                {expectedEvents.length + (adaptivePlan?.periodic_warnings?.filter(w => w.source === 'auto').length || 0)}
              </span>
            )}
          </span>
          <AppIcon name={showEventsPanel ? 'chevron-up' : 'chevron-down'} size={15} className="text-gray-400" />
        </button>

        {showEventsPanel && (
          <div className="px-4 pb-4 pt-1 border-t border-slate-100 dark:border-[#1F2D27] space-y-3">
            <form onSubmit={handleCreateExpectedEvent} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="text"
                required
                value={eventForm.title}
                onChange={(e) => setEventForm(f => ({ ...f, title: e.target.value }))}
                placeholder="Title (e.g. Semester Fee)"
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-xs"
              />
              <input
                type="number"
                min="0"
                value={eventForm.expected_amount_min}
                onChange={(e) => setEventForm(f => ({ ...f, expected_amount_min: e.target.value }))}
                placeholder="Min ৳ (e.g. 20000)"
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-xs mm-tabular"
              />
              <input
                type="number"
                min="0"
                value={eventForm.expected_amount_max}
                onChange={(e) => setEventForm(f => ({ ...f, expected_amount_max: e.target.value }))}
                placeholder="Max ৳ (e.g. 30000)"
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-xs mm-tabular"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={eventForm.due_months}
                  onChange={(e) => setEventForm(f => ({ ...f, due_months: e.target.value }))}
                  placeholder="Months: 1,5,9"
                  className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-emerald-50 text-[16px] sm:text-xs"
                />
                <button
                  type="submit"
                  disabled={savingEvent}
                  className="px-3 py-2 rounded-xl bg-[#10B981] text-[#052016] text-xs font-semibold whitespace-nowrap"
                >
                  Add
                </button>
              </div>
            </form>

            {Array.isArray(adaptivePlan?.periodic_warnings) && adaptivePlan.periodic_warnings.filter(w => w.source === 'auto').length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-[#14B8A6] uppercase tracking-wider">
                  Detected Periodic Education / Earmarked Fees
                </p>
                {adaptivePlan.periodic_warnings.filter(w => w.source === 'auto').map((w) => (
                  <div key={w.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#14B8A6]/[0.08] border border-[#14B8A6]/25 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-gray-800 dark:text-[#DCE7E2]">🎓 {w.title}</span>
                      <span className="ml-2 text-gray-500 dark:text-[#8EA39A] mm-tabular">
                        Est. {fmt(w.expected_min, currency)}–{fmt(w.expected_max, currency)} · Next: {w.expected_date}
                      </span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-[#14B8A6]/15 text-[#14B8A6] text-[10px] font-semibold shrink-0">
                      Separate
                    </span>
                  </div>
                ))}
              </div>
            )}

            {expectedEvents.length > 0 && (
              <div className="space-y-1.5">
                {expectedEvents.map((ev) => (
                  <div key={ev.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#18221E] text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-gray-800 dark:text-emerald-50">{ev.title}</span>
                      <span className="ml-2 text-gray-500 dark:text-slate-400 mm-tabular">
                        {fmt(ev.expected_amount_min, currency)}–{fmt(ev.expected_amount_max, currency)} · Months: {ev.due_months}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteExpectedEvent(ev.id)}
                      className="text-rose-500 hover:underline text-[11px] shrink-0"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Summary row */}
      {anyLimitSet && (
        <div className="grid grid-cols-3 gap-3">
          {[{ label: 'Total Effective Budget', value: fmt(totalLimit, currency), color: 'text-emerald-600 dark:text-emerald-400', neon: 'mm-neon-cyan' },
            { label: 'Total Spent',    value: fmt(totalSpent, currency), color: totalSpent > totalLimit ? 'text-red-600 dark:text-red-400' : 'text-slate-800 dark:text-slate-100', neon: totalSpent > totalLimit ? 'mm-neon-rose' : 'mm-neon-amber' },
            { label: 'Remaining',      value: fmt(Math.max(totalLimit - totalSpent, 0), currency), color: 'text-emerald-600 dark:text-emerald-400', neon: '' },
          ].map(s => (
            <motion.div key={s.label} whileHover={{ y: -3 }} className={`mm-neon-card ${s.neon} bg-white dark:bg-slate-800 rounded-xl border border-slate-100 dark:border-slate-700 shadow-sm p-3 text-center`}>
              <p className="text-xs text-slate-400 mb-1">{s.label}</p>
              <p className={`font-bold text-base ${s.color}`}>{s.value}</p>
            </motion.div>
          ))}
        </div>
      )}

      {/* Alert banners */}
      {alerts.length > 0 && (
        <div className="space-y-2">
          {alerts.map(cat => (
            <div key={cat} className="flex justify-between items-center bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 px-4 py-3 rounded-xl border border-red-200 dark:border-red-800">
              <div className="flex items-center gap-2">
                <AppIcon name="alert-triangle" size={18} />
                <span className="text-sm">
                  <strong>Budget Alert:</strong> {cat} has exceeded its limit!
                </span>
              </div>
              <button onClick={() => setAlerts(prev => prev.filter(a => a !== cat))} className="hover:bg-red-100 dark:hover:bg-red-900/40 rounded p-0.5">
                <AppIcon name="x" size={16} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Category grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {categoryList.map(c => (
            <div key={c.name} className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 p-5 animate-pulse h-28" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {categoryList.map(cat => {
            const data = budgets[cat.name] || { limit: 0, effectiveLimit: 0, spent: 0, pct: 0, rolloverEnabled: false, rolloverAmount: 0 };
            const cap = data.effectiveLimit || data.limit;
            const hasLimit = cap > 0;
            const pct = hasLimit ? Math.min(Math.round((data.spent / cap) * 100), 100) : 0;
            const pctColor = pct >= 100 ? 'text-red-600 dark:text-red-400' : pct >= 80 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400';

            const neonVariant = pct >= 100 ? 'mm-neon-rose' : pct >= 80 ? 'mm-neon-amber' : cat.is_custom ? 'mm-neon-violet' : '';

            return (
              <motion.div
                key={cat.name}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                whileHover={{ y: -4 }}
                transition={{ duration: 0.22 }}
                className={`mm-neon-card ${neonVariant} bg-white dark:bg-slate-800 rounded-2xl shadow-sm p-5 border border-slate-100 dark:border-slate-700 relative overflow-hidden`}
              >
                <div className="flex justify-between items-center mb-3 gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xl">{cat.icon || '📌'}</span>
                    <span className="font-semibold text-slate-700 dark:text-slate-100 text-sm truncate">{cat.name}</span>
                    {cat.is_custom && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-300 border border-amber-200 dark:border-amber-800">Custom</span>
                    )}
                    {data.rolloverAmount > 0 && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                        +{fmt(data.rolloverAmount, currency)} rollover
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      onClick={() => openModal(cat.name, data)}
                      className={`flex items-center gap-1 text-xs px-2.5 py-1 rounded-full transition-colors ${
                        hasLimit
                          ? 'text-slate-500 dark:text-slate-300 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 border border-slate-200 dark:border-slate-600'
                          : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100'
                      }`}
                    >
                      {hasLimit ? <><AppIcon name="edit-2" size={13} /> Edit</> : <><AppIcon name="plus" size={13} /> Set Limit</>}
                    </button>
                    {cat.is_custom && cat.id && (
                      <button
                        onClick={() => handleDeleteCustomCategory(cat.id)}
                        className="p-1.5 text-red-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg"
                        title="Delete custom category"
                      >
                        <AppIcon name="trash-2" size={14} />
                      </button>
                    )}
                  </div>
                </div>

                {hasLimit ? (
                  <div className="space-y-2">
                    <div className="flex justify-between items-end">
                      <div>
                        <span className="text-xl font-bold text-slate-800 dark:text-slate-100 mm-tabular">{fmt(data.spent, currency)}</span>
                        <span className="text-slate-400 text-xs ml-1 mm-tabular">/ {fmt(cap, currency)}</span>
                      </div>
                      <span className={`font-bold text-sm mm-tabular ${pctColor}`}>{pct}%</span>
                    </div>
                    <ProgressBar pct={pct} />
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span>
                        {pct >= 100
                          ? `Over by ${fmt(data.spent - cap, currency)}`
                          : `${fmt(Math.max(cap - data.spent, 0), currency)} remaining`}
                      </span>
                      {data.rolloverEnabled && (
                        <span className="text-[11px] text-emerald-500 flex items-center gap-1">
                          <AppIcon name="rotate-cw" size={11} /> Auto-rollover on
                        </span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 mt-2">
                    <div className="w-full bg-slate-50 dark:bg-slate-900/60 rounded-lg p-2 text-center">
                      <span className="text-slate-400 text-xs italic">No budget limit set</span>
                      {data.spent > 0 && (
                        <p className="text-slate-600 dark:text-slate-300 text-xs mt-0.5">Spent this month: {fmt(data.spent, currency)}</p>
                      )}
                    </div>
                  </div>
                )}
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Set/Edit Budget Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50" onClick={() => setIsModalOpen(false)}>
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl w-full max-w-sm p-6 border border-slate-100 dark:border-slate-700" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <div>
                <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
                  {budgets[selectedCat]?.limit > 0 ? 'Update' : 'Set'} Budget
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedCat} · {MONTHS.find(m => m.val === month)?.label} {year}
                </p>
              </div>
              <button onClick={() => setIsModalOpen(false)} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg">
                <AppIcon name="x" size={18} className="text-slate-400" />
              </button>
            </div>

            {modalError && (
              <div className="mb-3 p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm">
                {modalError}
              </div>
            )}

            <form onSubmit={handleSetLimit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Monthly Limit ({currency})
                </label>
                <input
                  required autoFocus type="number" step="1" min="0"
                  className="w-full p-3 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-sm"
                  value={limitInput}
                  onChange={e => { setLimitInput(e.target.value); setModalError(''); }}
                  placeholder="e.g. 5000 (0 to remove)"
                />
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rolloverEnabled}
                  onChange={e => setRolloverEnabled(e.target.checked)}
                  className="mt-0.5 rounded text-emerald-600 focus:ring-emerald-500"
                />
                <div>
                  <span className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Enable Auto-Rollover
                  </span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Carry unspent balance from previous month into this budget automatically.
                  </span>
                </div>
              </label>

              <div className="flex gap-2">
                {budgets[selectedCat]?.limit > 0 && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleDeleteBudget(selectedCat)}
                    className="px-3 py-2.5 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-xl text-sm font-medium transition-colors disabled:opacity-50"
                    title="Delete budget"
                  >
                    Delete
                  </button>
                )}
                <button type="button" onClick={() => setIsModalOpen(false)} className="flex-1 py-2.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl text-sm font-medium transition-colors">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-semibold transition-colors disabled:opacity-50">
                  {saving ? 'Saving…' : 'Save Budget'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custom Category Modal */}
      {catModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50" onClick={() => setCatModalOpen(false)}>
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl w-full max-w-sm p-6 border border-slate-100 dark:border-slate-700" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">Create Custom Category</h2>
              <button onClick={() => setCatModalOpen(false)} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg">
                <AppIcon name="x" size={18} className="text-slate-400" />
              </button>
            </div>
            {catError && <p className="text-xs text-red-500 mb-3">{catError}</p>}
            <form onSubmit={handleCreateCustomCategory} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Category Name</label>
                <input
                  required
                  value={newCatForm.name}
                  onChange={e => setNewCatForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="e.g. Tuition, Pet Care, Gym"
                  className="w-full p-2.5 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Emoji Icon</label>
                  <input
                    value={newCatForm.icon}
                    onChange={e => setNewCatForm(f => ({ ...f, icon: e.target.value }))}
                    placeholder="🎓"
                    className="w-full p-2.5 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-xl text-sm text-center"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Badge Color</label>
                  <input
                    type="color"
                    value={newCatForm.color}
                    onChange={e => setNewCatForm(f => ({ ...f, color: e.target.value }))}
                    className="w-full h-10 p-1 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 rounded-xl cursor-pointer"
                  />
                </div>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setCatModalOpen(false)} className="flex-1 py-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl text-sm font-medium">
                  Cancel
                </button>
                <button type="submit" disabled={catSaving} className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-semibold">
                  {catSaving ? 'Creating…' : 'Add Category'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

const BenchmarkTab = ({ currency }) => {
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year,  setYear]  = useState(new Date().getFullYear());
  const [data,  setData]  = useState(null);
  const [adaptiveBench, setAdaptiveBench] = useState(null);
  const [loading, setLoading] = useState(true);

  const fetchBenchmark = useCallback(async () => {
    try {
      setLoading(true);
      const [res, adaptRes] = await Promise.all([
        apiClient.get('/api/analytics/budget-benchmark', { params: { month, year } }),
        budgetsAPI.getAdaptivePlan(month, year).catch(() => ({ data: null })),
      ]);
      setData(res.data);
      if (adaptRes?.data?.benchmark_50_30_20) {
        setAdaptiveBench(adaptRes.data.benchmark_50_30_20);
      }
    } catch (err) {
      console.error('[BenchmarkTab] fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, [month, year]);

  useEffect(() => { fetchBenchmark(); }, [fetchBenchmark]);

  if (loading) {
    return (
      <div className="space-y-4">
        {[1, 2, 3].map(i => <div key={i} className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 p-5 animate-pulse h-20" />)}
      </div>
    );
  }

  if (!data) return <div className="text-center py-12 text-slate-400">Failed to load benchmark data.</div>;

  const summaryConfig = {
    'On Track':        { color: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800', icon: 'check-circle',   iconColor: 'text-emerald-500' },
    'Needs Attention': { color: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',       icon: 'alert-triangle', iconColor: 'text-amber-500'   },
    'High Risk':       { color: 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800',                   icon: 'alert-triangle', iconColor: 'text-red-500'     },
  };
  const cfg = summaryConfig[data.summary] || summaryConfig['Needs Attention'];

  const pillars = [
    { label: 'Needs (50%)', desc: 'Housing, Transport, Utilities, Healthcare', spent: data.needs_spent, target: data.needs_target, pct: data.needs_pct },
    { label: 'Wants (30%)', desc: 'Food/Dining, Entertainment, Shopping', spent: data.wants_spent, target: data.wants_target, pct: data.wants_pct },
    { label: 'Savings (20%)', desc: 'Income minus total expenses', spent: data.actual_savings < 0 ? 0 : data.actual_savings, target: data.savings_target, pct: data.savings_pct, isSavings: true },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div className="flex items-start gap-2 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200 max-w-md">
          <AppIcon name="info" size={15} className="flex-shrink-0 mt-0.5 text-amber-500" />
          <span>
            <strong>Advisory only.</strong> The 50/30/20 rule is a benchmark, not a constraint.
          </span>
        </div>
        <MonthYearPicker month={month} year={year} onMonth={setMonth} onYear={setYear} />
      </div>

      <div className={`flex items-center gap-3 px-4 py-3 rounded-xl border ${cfg.color}`}>
        <AppIcon name={cfg.icon} size={20} className={cfg.iconColor} />
        <div>
          <p className="font-semibold text-sm">{data.summary}</p>
          <p className="text-xs opacity-80">
            Income reference: {fmt(data.income_ref, currency)} · Projected spend: {fmt(data.projected_monthly_spend, currency)}
          </p>
        </div>
      </div>

      {/* 3 side-by-side reference scales computed on core_income_base (excluding edu fees & debt) */}
      {adaptiveBench && (
        <div className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-slate-800 dark:text-emerald-50 text-sm">50/30/20 Reference Scale (Core Income Only)</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mm-tabular">
                Computed on {fmt(adaptiveBench.core_income_base, currency)} base — excludes earmarked edu fees &amp; loans/transfers.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              adaptiveBench.standard_scale,
              adaptiveBench.last_month_actual,
              adaptiveBench.adaptive_plan,
            ].map((col) => (
              <div
                key={col.label}
                className="rounded-xl bg-slate-50 dark:bg-[#18221E] border border-slate-100 dark:border-[#1F2D27] p-3 space-y-2"
              >
                <p className="text-xs font-bold text-slate-700 dark:text-emerald-100">{col.label}</p>
                <div className="space-y-1 text-xs mm-tabular">
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Needs</span>
                    <span className="font-semibold text-slate-800 dark:text-emerald-50">{col.needs_pct}% ({fmt(col.needs_amount, currency)})</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Wants</span>
                    <span className="font-semibold text-slate-800 dark:text-emerald-50">{col.wants_pct}% ({fmt(col.wants_amount, currency)})</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Savings</span>
                    <span className="font-semibold text-[#10B981]">{col.savings_pct}% ({fmt(col.savings_amount, currency)})</span>
                  </div>
                </div>
                {(col.excluded_pass_through > 0 || col.excluded_debt_transfer > 0) && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-300/90 pt-1 border-t border-slate-200/70 dark:border-[#1F2D27] mm-tabular">
                    Excluded: {fmt((col.excluded_pass_through || 0) + (col.excluded_debt_transfer || 0), currency)} earmarked/debt
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {pillars.map(p => {
          const pct = Math.max(0, Math.round(p.isSavings ? Math.min(p.pct, 100) : p.pct));
          const color = p.isSavings
            ? (pct >= 20 ? 'bg-emerald-500' : pct >= 10 ? 'bg-amber-500' : 'bg-red-500')
            : (pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-500');
          const textColor = p.isSavings
            ? (pct >= 20 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400')
            : (pct >= 100 ? 'text-red-600 dark:text-red-400' : pct >= 80 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400');

          return (
            <motion.div key={p.label} whileHover={{ y: -4 }} className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm p-4">
              <p className="font-bold text-slate-700 dark:text-slate-100 text-sm mb-0.5">{p.label}</p>
              <p className="text-xs text-slate-400 mb-3">{p.desc}</p>
              <div className="flex justify-between items-end mb-1.5">
                <span className="text-lg font-bold text-slate-800 dark:text-slate-100">{fmt(p.spent, currency)}</span>
                <span className={`text-xs font-semibold ${textColor}`}>{pct}%</span>
              </div>
              <div className="w-full bg-slate-100 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.min(pct, 100)}%` }}
                  transition={{ duration: 0.55 }}
                  className={`${color} h-2 rounded-full shadow-[0_0_10px_rgba(16,185,129,0.5)]`}
                />
              </div>
              <p className="text-xs text-slate-400 mt-1">Target: {fmt(p.target, currency)}</p>
            </motion.div>
          );
        })}
      </div>

      <div className="mm-neon-card bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-700">
          <h3 className="font-bold text-slate-700 dark:text-slate-100 text-sm">Category-by-Category Comparison</h3>
          <p className="text-xs text-slate-400 mt-0.5">How your actual spending compares to the 50/30/20 suggested limit per category</p>
        </div>
        <div className="divide-y divide-slate-50 dark:divide-slate-700/60">
          {data.category_breakdown.map(item => {
            const catMeta = DEFAULT_CATEGORIES.find(c => c.name === item.category) || {};
            const statusColor = item.status === 'over' ? 'text-red-600 dark:text-red-400' : item.status === 'warning' ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400';
            const pct = Math.round(item.percentage_of_benchmark);
            return (
              <div key={item.category} className="flex items-center gap-3 px-5 py-3">
                <span className="text-lg w-6 flex-shrink-0">{catMeta.icon || '📌'}</span>
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-center mb-1">
                    <span className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate">{item.category}</span>
                    <span className={`text-xs font-bold ml-2 ${statusColor}`}>{pct}%</span>
                  </div>
                  <ProgressBar pct={pct} />
                  <div className="flex justify-between text-xs text-slate-400 mt-0.5">
                    <span>Spent: {fmt(item.spent, currency)}</span>
                    <span>Benchmark: {fmt(item.benchmark_limit, currency)}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default function BudgetsView({ currency = 'BDT', user = null, onUserUpdate = null }) {
  const [tab, setTab] = useState('custom');

  const tabs = [
    { id: 'custom',    label: '💰 My Budgets',       desc: 'Adaptive draft, limits & events' },
    { id: 'benchmark', label: '📊 50/30/20 Advisor', desc: 'Reference scale (core only)' },
  ];

  return (
    <div className="space-y-5">
      <div className="mm-neon-card bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm p-1.5 flex gap-1">
        {tabs.map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`relative flex-1 py-2.5 px-3 rounded-xl text-sm font-semibold transition-all ${
              tab === t.id
                ? 'text-white'
                : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/60'
            }`}
          >
            {tab === t.id && (
              <motion.span
                layoutId="budgets-tab-pill"
                transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                className="absolute inset-0 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-500 shadow-[0_0_20px_rgba(16,185,129,0.4)]"
              />
            )}
            <span className="relative z-10">{t.label}</span>
            <span className={`relative z-10 block text-xs font-normal mt-0.5 ${tab === t.id ? 'text-emerald-100' : 'text-slate-400'}`}>
              {t.desc}
            </span>
          </button>
        ))}
      </div>

      {tab === 'custom' && <MyBudgetsTab currency={currency} user={user} onUserUpdate={onUserUpdate} />}
      {tab === 'benchmark' && <BenchmarkTab currency={currency} />}
    </div>
  );
}
