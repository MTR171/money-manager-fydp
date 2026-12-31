import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { Drawer } from 'vaul';
import { loansAPI, writeCachedResponse, readCachedResponse, getCurrentUserEmail } from '../api/client';
import AppIcon from './AppIcon';
import {
  LoansIcon,
  LoanLentIcon,
  LoanBorrowedIcon,
  NetPositionIcon,
} from './icons/MoneyManagerIcons';
import { useI18n } from '../i18n/I18nContext';
import { enqueue, isHardOffline } from '../services/offlineSyncService';
import { patchLocalVault, readVaultSync, scheduleVaultSnapshot } from '../services/vaultService';

const fmt = (n, currency = 'BDT') => {
  const symbols = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' };
  const sym = symbols[currency] || '৳';
  return `${sym}${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const computeSummary = (list) => {
  const total_lent = list.filter(l => l.type === 'lent' && !l.is_settled).reduce((s, l) => s + Number(l.amount || 0), 0);
  const total_borrowed = list.filter(l => l.type === 'borrowed' && !l.is_settled).reduce((s, l) => s + Number(l.amount || 0), 0);
  return { total_lent, total_borrowed, net: total_lent - total_borrowed };
};

export default function LoansView({ currency = 'BDT' }) {
  const { t } = useI18n();
  const [loans, setLoans] = useState([]);
  const [summary, setSummary] = useState({ total_lent: 0, total_borrowed: 0, net: 0 });
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('lent');
  const [showSettled, setShowSettled] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({ person_name: '', amount: '', type: 'lent', note: '', date: new Date().toISOString().split('T')[0] });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const syncLocalLoans = (nextList) => {
    const sum = computeSummary(nextList);
    setLoans(nextList);
    setSummary(sum);
    writeCachedResponse({ url: '/api/loans' }, { loans: nextList, summary: sum });
    patchLocalVault((v) => ({ ...v, loans: nextList }));
  };

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const res = await loansAPI.list();
      const list = Array.isArray(res.data?.loans) ? res.data.loans : [];
      setLoans(list);
      setSummary(res.data?.summary || computeSummary(list));
      if (!res._fromOfflineCache) {
        patchLocalVault((v) => ({ ...v, loans: list }));
      }
    } catch (e) {
      console.error(e);
      const cached = readCachedResponse({ url: '/api/loans' });
      const fallback = cached?.loans || readVaultSync(getCurrentUserEmail())?.loans;
      if (Array.isArray(fallback)) {
        setLoans(fallback);
        setSummary(computeSummary(fallback));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    const onSynced = () => loadData();
    window.addEventListener('mm-data-synced', onSynced);
    return () => window.removeEventListener('mm-data-synced', onSynced);
  }, [loadData]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    const payload = { ...form, amount: parseFloat(form.amount) };

    const saveOffline = () => {
      const entry = enqueue({ entity: 'loan', op: 'CREATE', payload });
      const optimistic = { id: entry.localId, ...payload, is_settled: false, settled_date: null, _offlinePending: true };
      syncLocalLoans([optimistic, ...loans]);
      setShowModal(false);
      setForm({ person_name: '', amount: '', type: 'lent', note: '', date: new Date().toISOString().split('T')[0] });
      setBanner('Saved locally — queued for cloud sync.');
      setTimeout(() => setBanner(''), 3500);
    };

    if (isHardOffline()) {
      saveOffline();
      setSubmitting(false);
      return;
    }

    try {
      await loansAPI.create(payload);
      setShowModal(false);
      setForm({ person_name: '', amount: '', type: 'lent', note: '', date: new Date().toISOString().split('T')[0] });
      await loadData();
      scheduleVaultSnapshot();
    } catch (e) {
      if (!e || !e.response || e.isOfflineError) {
        saveOffline();
      } else {
        setError(e.response?.data?.detail || 'Error saving');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSettle = async (id) => {
    const settleOffline = () => {
      if (!String(id).startsWith('local_')) {
        enqueue({ entity: 'loan', op: 'SETTLE', payload: { id } });
      }
      syncLocalLoans(loans.map(l => (l.id === id ? { ...l, is_settled: true, settled_date: new Date().toISOString() } : l)));
      setBanner('Settled locally — queued for cloud sync.');
      setTimeout(() => setBanner(''), 3000);
    };

    if (isHardOffline() || String(id).startsWith('local_')) {
      settleOffline();
      return;
    }
    try {
      await loansAPI.settle(id);
      await loadData();
      scheduleVaultSnapshot();
    } catch (e) {
      if (!e || !e.response || e.isOfflineError) {
        settleOffline();
      } else {
        setError(e.response?.data?.detail || 'Failed to mark loan as settled');
      }
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this entry?')) return;
    const deleteOffline = () => {
      if (!String(id).startsWith('local_')) {
        enqueue({ entity: 'loan', op: 'DELETE', payload: { id } });
      }
      syncLocalLoans(loans.filter(l => l.id !== id));
      setBanner('Removed locally — queued for cloud sync.');
      setTimeout(() => setBanner(''), 3000);
    };

    if (isHardOffline() || String(id).startsWith('local_')) {
      deleteOffline();
      return;
    }
    try {
      await loansAPI.delete(id);
      await loadData();
      scheduleVaultSnapshot();
    } catch (e) {
      if (!e || !e.response || e.isOfflineError) {
        deleteOffline();
      } else {
        setError(e.response?.data?.detail || 'Failed to delete loan entry');
      }
    }
  };

  const filtered = loans.filter(l => l.type === activeTab && (showSettled ? true : !l.is_settled));

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="p-2 md:p-4 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-emerald-50 flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-emerald-50 dark:bg-[#121A17] border border-emerald-200 dark:border-[#1F2D27] text-slate-700 dark:text-[#DCE7E2]">
              <LoansIcon size={22} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" />
            </span>
            <span>{t('loans')} Tracker</span>
          </h2>
          <p className="text-sm text-gray-500 dark:text-emerald-200/70 mt-1">Lend &amp; Borrow records (পাওনা-দেনা)</p>
        </div>
        <button onClick={() => { setShowModal(true); setForm(f => ({ ...f, type: activeTab })); setError(''); }}
          className="mm-neon-btn flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 transition text-sm font-bold shadow-[0_0_20px_rgba(245,190,65,0.4)]">
          <AppIcon name="plus" size={16} /> Add Entry
        </button>
      </div>

      {banner && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-medium">
          {banner}
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <motion.div whileHover={{ y: -4 }} className="mm-neon-card bg-white dark:bg-slate-800 rounded-2xl p-4 border border-gray-100 dark:border-emerald-900/45 shadow-sm relative overflow-hidden">
          <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-emerald-400 to-teal-400 shadow-[0_0_12px_rgba(16,185,129,0.55)]" />
          <div className="flex items-center gap-2 mb-2 text-slate-700 dark:text-[#DCE7E2]">
            <LoanLentIcon size={18} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" />
            <p className="text-xs text-gray-500 dark:text-emerald-200/70 uppercase tracking-wider">{t('i_lent')}</p>
          </div>
          <p className="text-xl font-bold text-emerald-500 dark:text-emerald-400 mm-tabular">{fmt(summary.total_lent, currency)}</p>
          <p className="text-xs text-gray-400 dark:text-emerald-300/60 mt-1">People owe you</p>
        </motion.div>
        <motion.div whileHover={{ y: -4 }} className="mm-neon-card mm-neon-rose bg-white dark:bg-slate-800 rounded-2xl p-4 border border-gray-100 dark:border-rose-900/45 shadow-sm relative overflow-hidden">
          <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-rose-500 to-orange-400 shadow-[0_0_12px_rgba(244,63,94,0.55)]" />
          <div className="flex items-center gap-2 mb-2 text-slate-700 dark:text-[#DCE7E2]">
            <LoanBorrowedIcon size={18} strokeWidth={1.75} primaryColor="currentColor" accentColor="#F43F5E" />
            <p className="text-xs text-gray-500 dark:text-emerald-200/70 uppercase tracking-wider">{t('i_borrowed')}</p>
          </div>
          <p className="text-xl font-bold text-red-400 dark:text-rose-400 mm-tabular">{fmt(summary.total_borrowed, currency)}</p>
          <p className="text-xs text-gray-400 dark:text-emerald-300/60 mt-1">You owe others</p>
        </motion.div>
        <motion.div whileHover={{ y: -4 }} className={`mm-neon-card ${summary.net >= 0 ? 'mm-neon-amber' : 'mm-neon-rose'} bg-white dark:bg-slate-800 rounded-2xl p-4 border shadow-sm relative overflow-hidden ${summary.net >= 0 ? 'border-emerald-100 dark:border-emerald-900/40' : 'border-red-100 dark:border-red-900/40'}`}>
          <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-amber-400 via-emerald-400 to-cyan-400 shadow-[0_0_12px_rgba(245,158,11,0.55)]" />
          <div className="flex items-center gap-2 mb-2 text-slate-700 dark:text-[#DCE7E2]">
            <NetPositionIcon size={18} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" />
            <p className="text-xs text-gray-500 dark:text-emerald-200/70 uppercase tracking-wider">Net Position</p>
          </div>
          <p className={`text-xl font-bold mm-tabular ${summary.net >= 0 ? 'text-emerald-500 dark:text-emerald-400' : 'text-red-400 dark:text-rose-400'}`}>{fmt(Math.abs(summary.net), currency)}</p>
          <p className="text-xs text-gray-400 dark:text-emerald-300/60 mt-1">{summary.net >= 0 ? 'Net you receive' : 'Net you owe'}</p>
        </motion.div>
      </div>

      {/* Tabs + Show settled toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 p-1 bg-gray-100 dark:bg-[#0d1c15] rounded-xl w-fit border border-slate-200/70 dark:border-emerald-500/20">
          <button onClick={() => setActiveTab('lent')}
            className={`relative px-5 py-2 rounded-lg text-sm font-medium transition ${activeTab === 'lent' ? 'text-emerald-600 dark:text-emerald-300' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700'}`}>
            {activeTab === 'lent' && (
              <motion.span layoutId="loans-tab-pill" transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                className="absolute inset-0 rounded-lg bg-white dark:bg-emerald-500/20 border border-emerald-400/50 shadow-[0_0_16px_rgba(16,185,129,0.28)]" />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              <LoanLentIcon size={15} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" /> {t('i_lent')}
            </span>
          </button>
          <button onClick={() => setActiveTab('borrowed')}
            className={`relative px-5 py-2 rounded-lg text-sm font-medium transition ${activeTab === 'borrowed' ? 'text-rose-500 dark:text-rose-300' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700'}`}>
            {activeTab === 'borrowed' && (
              <motion.span layoutId="loans-tab-pill" transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                className="absolute inset-0 rounded-lg bg-white dark:bg-rose-500/20 border border-rose-400/50 shadow-[0_0_16px_rgba(244,63,94,0.28)]" />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              <LoanBorrowedIcon size={15} strokeWidth={1.75} primaryColor="currentColor" accentColor="#F43F5E" /> {t('i_borrowed')}
            </span>
          </button>
        </div>

        <button onClick={() => setShowSettled(s => !s)}
          className={`text-xs px-3 py-1.5 rounded-full border transition ${showSettled ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 shadow-[0_0_12px_rgba(16,185,129,0.25)]' : 'border-gray-200 dark:border-slate-700 text-gray-500 dark:text-slate-400'}`}>
          {showSettled ? '✓ Showing All' : 'Show Settled'}
        </button>
      </div>

      {/* Loan List */}
      {filtered.length === 0 ? (
        <div className="mm-neon-card text-center py-16 text-gray-400 dark:text-emerald-200/50 bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-emerald-900/45">
          <LoansIcon size={48} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" className="mx-auto mb-3 opacity-45" />
          <p className="text-lg font-medium">{activeTab === 'lent' ? 'No money lent' : 'No money borrowed'}</p>
          <p className="text-sm">Add a new entry above</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((l, idx) => (
            <motion.div
              key={l.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: idx * 0.04 }}
              whileHover={{ x: 4, y: -2 }}
              className={`mm-neon-card ${activeTab === 'borrowed' ? 'mm-neon-rose' : ''} bg-white dark:bg-slate-800 rounded-2xl p-4 border shadow-sm flex items-center gap-4 ${l.is_settled ? 'opacity-60 border-gray-100 dark:border-slate-700' : 'border-gray-100 dark:border-emerald-900/45'}`}
            >
              <div className={`flex-shrink-0 w-11 h-11 rounded-full flex items-center justify-center border ${activeTab === 'lent' ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-500/35 text-emerald-500 dark:text-emerald-400' : 'bg-red-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-500/35 text-red-400 dark:text-rose-400'}`}>
                <AppIcon name="user" size={20} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <p className="font-semibold text-gray-900 dark:text-emerald-50 truncate">{l.person_name}</p>
                  {l.is_settled && <span className="text-xs px-2 py-0.5 rounded-full bg-green-100 dark:bg-green-950/50 text-green-600 dark:text-green-400">{t('settled')}</span>}
                </div>
                {l.note && <p className="text-xs text-gray-400 dark:text-emerald-300/65 truncate">{l.note}</p>}
                <p className="text-xs text-gray-400 dark:text-emerald-300/50 mt-0.5">
                  {l.date ? new Date(l.date).toLocaleDateString('en-BD', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}
                  {l.is_settled && l.settled_date ? ` · ${t('settled')} ${new Date(l.settled_date).toLocaleDateString()}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <p className={`font-bold text-lg mm-tabular ${activeTab === 'lent' ? 'text-emerald-500 dark:text-emerald-400' : 'text-red-400 dark:text-rose-400'}`}>{fmt(l.amount, currency)}</p>
                {!l.is_settled && (
                  <button onClick={() => handleSettle(l.id)} title={t('mark_settled')}
                    className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-500 hover:bg-emerald-100 transition">
                    <AppIcon name="check" size={16} />
                  </button>
                )}
                <button onClick={() => handleDelete(l.id)} title={t('delete')}
                  className="p-2 rounded-xl bg-red-50 dark:bg-red-950/50 text-red-400 hover:bg-red-100 transition">
                  <AppIcon name="trash-2" size={16} />
                </button>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {/* Add Loan Entry Drawer (Portal-based bottom sheet) */}
      <Drawer.Root open={showModal} onOpenChange={setShowModal} shouldScaleBackground={false}>
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
          <Drawer.Content
            aria-describedby={undefined}
            className="mm-neon-card mm-neon-amber fixed bottom-0 left-0 right-0 z-50 mx-auto w-full max-w-md flex flex-col max-h-[90dvh] bg-white dark:bg-[#102119] rounded-t-3xl border-t sm:border-x border-slate-100 dark:border-amber-500/35 shadow-2xl overflow-hidden outline-none"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))' }}
          >
            <div className="h-[3px] w-full flex-shrink-0 bg-gradient-to-r from-amber-400 via-emerald-400 to-cyan-400 shadow-[0_0_12px_rgba(245,190,65,0.65)]" />

            {/* Centered drag handle inside a ~48px hit target */}
            <div className="h-12 w-full flex items-center justify-center flex-shrink-0 cursor-grab active:cursor-grabbing">
              <Drawer.Handle className="!w-10 !h-1.5 !rounded-full !bg-slate-300 dark:!bg-emerald-700/70 !opacity-100 !m-0" />
            </div>

            <div className="flex items-center justify-between px-6 pb-4 flex-shrink-0">
              <Drawer.Title className="text-lg font-bold text-gray-900 dark:text-emerald-50 flex items-center gap-2">
                <AppIcon name="hand-coins" size={20} className="text-amber-500 dark:text-amber-400" />
                Add Loan Entry
              </Drawer.Title>
              <Drawer.Close asChild>
                <button
                  type="button"
                  aria-label="Close Add Loan Entry"
                  className="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-emerald-300 rounded-lg transition-colors"
                >
                  <AppIcon name="x" size={20} />
                </button>
              </Drawer.Close>
            </div>

            <form id="add-loan-form" onSubmit={handleSubmit} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 pb-4 space-y-4">
              {error && <p className="text-red-500 text-sm">{error}</p>}
              <div className="flex gap-1 p-1 bg-gray-100 dark:bg-[#0d1c15] rounded-xl border border-gray-200 dark:border-emerald-900/50">
                <button type="button" onClick={() => setForm(f => ({ ...f, type: 'lent' }))}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium transition ${form.type === 'lent' ? 'bg-white dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 shadow border border-emerald-400/40' : 'text-gray-500 dark:text-slate-400'}`}>
                  <AppIcon name="trending-up" size={15} /> {t('i_lent')}
                </button>
                <button type="button" onClick={() => setForm(f => ({ ...f, type: 'borrowed' }))}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium transition ${form.type === 'borrowed' ? 'bg-white dark:bg-rose-500/20 text-red-500 dark:text-rose-300 shadow border border-rose-400/40' : 'text-gray-500 dark:text-slate-400'}`}>
                  <AppIcon name="trending-down" size={15} /> {t('i_borrowed')}
                </button>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('person_name')}</label>
                <input value={form.person_name} onChange={e => setForm(f => ({ ...f, person_name: e.target.value }))} required
                  placeholder="e.g. Imran, Meem" className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('amount')}</label>
                <input type="number" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} required
                  min="0.01" step="0.01" placeholder="0.00" className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('date')}</label>
                <input type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('note')} (optional)</label>
                <input value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="Reason or details"
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
            </form>

            {/* Footer pinned above bottom safe area */}
            <div className="flex gap-3 px-6 pt-3 pb-1 border-t border-slate-100 dark:border-emerald-900/40 flex-shrink-0 bg-white/95 dark:bg-[#102119]/95">
              <Drawer.Close asChild>
                <button type="button"
                  className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-slate-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-slate-700 transition">
                  {t('cancel')}
                </button>
              </Drawer.Close>
              <button type="submit" form="add-loan-form" disabled={submitting}
                className={`flex-1 py-2.5 rounded-xl text-white text-sm font-semibold transition disabled:opacity-60 ${form.type === 'lent' ? 'bg-emerald-500 hover:bg-emerald-600' : 'bg-red-500 hover:bg-red-600'}`}>
                {submitting ? 'Saving...' : 'Add Entry'}
              </button>
            </div>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    </div>
  );
}
