import React, { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import AppIcon from './AppIcon';
import apiClient, { writeCachedResponse, readCachedResponse, getCurrentUserEmail } from '../api/client';
import { enqueue, isHardOffline } from '../services/offlineSyncService';
import { patchLocalVault, readVaultSync, scheduleVaultSnapshot } from '../services/vaultService';

const fmt = (amount, currency = 'BDT') => {
  const symbols = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' };
  const sym = symbols[currency] || '৳';
  return `${sym}${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
};

const CATEGORIES = ['Food/Dining', 'Tea/Snacks', 'Housing/Rent', 'Transport', 'Entertainment', 'Utilities', 'Healthcare', 'Shopping', 'Education', 'Other'];
const FREQUENCIES = ['one-time', 'weekly', 'monthly', 'yearly'];

export default function BillsView({ currency = 'BDT', onBillPaid, onSync }) {
  const [bills, setBills] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState(null);
  const [isPaidCollapsed, setIsPaidCollapsed] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const [form, setForm] = useState({
    title: '', amount: '', due_date: '', recurring_frequency: 'monthly', category: 'Housing/Rent'
  });

  const notifyStatus = (text, isError = false) => {
    setStatusMsg({ text, isError });
    setTimeout(() => setStatusMsg(null), 3500);
  };

  const syncLocalBills = (nextList) => {
    const sorted = [...nextList].sort((a, b) => new Date(a.due_date) - new Date(b.due_date));
    setBills(sorted);
    writeCachedResponse({ url: '/api/bills/' }, sorted);
    patchLocalVault((v) => ({ ...v, bills: sorted }));
  };

  const fetchBills = useCallback(async () => {
    try {
      setLoading(true);
      const res = await apiClient.get('/api/bills/');
      const list = Array.isArray(res.data) ? res.data : [];
      const sorted = [...list].sort((a, b) => new Date(a.due_date) - new Date(b.due_date));
      setBills(sorted);
      if (!res._fromOfflineCache) {
        patchLocalVault((v) => ({ ...v, bills: sorted }));
      }
    } catch (err) {
      console.error(err);
      const fallback = readCachedResponse({ url: '/api/bills/' }) || readVaultSync(getCurrentUserEmail())?.bills;
      if (Array.isArray(fallback)) {
        setBills([...fallback].sort((a, b) => new Date(a.due_date) - new Date(b.due_date)));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBills();
    const onSynced = () => fetchBills();
    window.addEventListener('mm-data-synced', onSynced);
    return () => window.removeEventListener('mm-data-synced', onSynced);
  }, [fetchBills]);

  const handleCreate = async (e) => {
    e.preventDefault();
    const payload = {
      ...form,
      amount: Number(form.amount),
      due_date: form.due_date ? `${form.due_date.slice(0, 10)}T12:00:00` : new Date().toISOString(),
    };
    const saveOffline = () => {
      const entry = enqueue({ entity: 'bill', op: 'CREATE', payload });
      const optimistic = { id: entry.localId, ...payload, is_paid: false, _offlinePending: true };
      syncLocalBills([...bills, optimistic]);
      setIsModalOpen(false);
      setForm({ title: '', amount: '', due_date: '', recurring_frequency: 'monthly', category: 'Housing/Rent' });
      notifyStatus('Bill saved locally — queued for cloud sync.');
    };

    if (isHardOffline()) {
      saveOffline();
      return;
    }
    try {
      await apiClient.post('/api/bills/', payload);
      setIsModalOpen(false);
      setForm({ title: '', amount: '', due_date: '', recurring_frequency: 'monthly', category: 'Housing/Rent' });
      await fetchBills();
      scheduleVaultSnapshot();
      onSync?.();
      notifyStatus('Bill saved!');
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        saveOffline();
      } else {
        notifyStatus(err.response?.data?.detail || 'Failed to save bill.', true);
      }
    }
  };

  const handleTogglePaid = async (id) => {
    const queueOfflineToggle = () => {
      if (!String(id).startsWith('local_')) {
        enqueue({ entity: 'bill', op: 'TOGGLE_PAID', payload: { id } });
      }
      const next = bills.map(b => (b.id === id ? { ...b, is_paid: !b.is_paid } : b));
      syncLocalBills(next);
      notifyStatus('Updated offline — queued for cloud sync.');
    };

    if (isHardOffline() || String(id).startsWith('local_')) {
      queueOfflineToggle();
      return;
    }
    try {
      await apiClient.patch(`/api/bills/${id}/toggle-paid`);
      await fetchBills();
      scheduleVaultSnapshot({ markTransactionsAuthoritative: true });
      onBillPaid?.();
      onSync?.();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        queueOfflineToggle();
      } else {
        notifyStatus(err.response?.data?.detail || 'Failed to update bill status.', true);
      }
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Are you sure you want to delete this bill?')) return;
    const queueOfflineDelete = () => {
      if (!String(id).startsWith('local_')) {
        enqueue({ entity: 'bill', op: 'DELETE', payload: { id } });
      }
      syncLocalBills(bills.filter(b => b.id !== id));
      notifyStatus('Bill removed locally — queued for cloud sync.');
    };

    if (isHardOffline() || String(id).startsWith('local_')) {
      queueOfflineDelete();
      return;
    }
    try {
      await apiClient.delete(`/api/bills/${id}`);
      await fetchBills();
      scheduleVaultSnapshot();
      notifyStatus('Bill deleted.');
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        queueOfflineDelete();
      } else {
        notifyStatus(err.response?.data?.detail || 'Failed to delete bill.', true);
      }
    }
  };

  const getCalendarDayDiff = (dueDate) => {
    const due = new Date(dueDate);
    if (Number.isNaN(due.getTime())) return 0;
    const now = new Date();
    const dueMid = new Date(due.getFullYear(), due.getMonth(), due.getDate());
    const nowMid = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((dueMid - nowMid) / (1000 * 60 * 60 * 24));
  };

  const getDaysInfo = (dueDate) => {
    const days = getCalendarDayDiff(dueDate);
    if (days < 0) return { text: 'Overdue', color: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/60' };
    if (days === 0) return { text: 'Due Today', color: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/60' };
    if (days <= 3) return { text: `In ${days} days`, color: 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60' };
    return { text: `In ${days} days`, color: 'bg-green-100 dark:bg-green-950/60 text-green-700 dark:text-green-300 border-green-200 dark:border-green-800/60' };
  };

  const upcomingBills = bills.filter(b => !b.is_paid);
  const paidBills = bills.filter(b => b.is_paid);

  const totalUpcoming = upcomingBills.reduce((acc, b) => acc + Number(b.amount || 0), 0);
  const overdueCount = upcomingBills.filter(b => getCalendarDayDiff(b.due_date) < 0).length;

  const renderBillRow = (bill) => {
    const daysInfo = getDaysInfo(bill.due_date);
    const isUrgent = !bill.is_paid && (daysInfo.text === 'Overdue' || daysInfo.text === 'Due Today');
    return (
      <motion.div
        key={bill.id}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        whileHover={{ x: 4, y: -2 }}
        transition={{ duration: 0.2 }}
        className={`mm-neon-card ${isUrgent ? 'mm-neon-rose' : bill.is_paid ? '' : 'mm-neon-amber'} flex flex-col sm:flex-row justify-between items-start sm:items-center bg-white dark:bg-slate-800 p-4 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm mb-3 gap-4`}
      >
        <div className="flex-1">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">{bill.title}</h3>
            <span className="text-xs px-2 py-0.5 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-full">{bill.category}</span>
            <span className="text-xs px-2 py-0.5 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/50 rounded-full capitalize">{bill.recurring_frequency.replace('-', ' ')}</span>
          </div>
          <div className="flex items-center gap-4 text-sm text-slate-500 dark:text-slate-400 flex-wrap">
            <span className="font-medium text-slate-900 dark:text-slate-100">{fmt(bill.amount, currency)}</span>
            <div className="flex items-center gap-1">
              <AppIcon name="calendar" size={14} className="text-emerald-500" />
              <span>{new Date(bill.due_date).toLocaleDateString()}</span>
            </div>
            {!bill.is_paid && (
              <span className={`text-xs px-2 py-0.5 rounded-md border ${daysInfo.color}`}>
                {daysInfo.text}
              </span>
            )}
          </div>
        </div>
        
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button 
            onClick={() => handleTogglePaid(bill.id)}
            className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              bill.is_paid 
                ? 'bg-green-100 dark:bg-green-950/50 text-green-700 dark:text-green-300 hover:bg-green-200' 
                : 'bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-600'
            }`}
          >
            <AppIcon name="check-circle" size={18} />
            {bill.is_paid ? 'Paid' : 'Mark Paid'}
          </button>
          <button 
            onClick={() => handleDelete(bill.id)}
            className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors"
          >
            <AppIcon name="trash-2" size={18} />
          </button>
        </div>
      </motion.div>
    );
  };

  return (
    <div className="p-2 sm:p-4 min-h-screen overflow-x-hidden">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold text-slate-800 dark:text-emerald-50">Bills & Subscriptions</h1>
        <button
          onClick={() => setIsModalOpen(true)}
          className="mm-neon-btn flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white rounded-xl transition-all"
        >
          <AppIcon name="plus" size={18} /> Add Bill
        </button>
      </div>

      {statusMsg && (
        <div className={`mb-4 px-4 py-2.5 rounded-xl text-xs font-semibold border ${
          statusMsg.isError
            ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800'
            : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
        }`}>
          {statusMsg.text}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
        <motion.div whileHover={{ y: -4 }} className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800 p-5 rounded-2xl shadow-sm border border-slate-100 dark:border-emerald-900/45 flex items-center gap-4 relative overflow-hidden">
          <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-emerald-400 to-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.5)]" />
          <div className="w-12 h-12 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 rounded-xl flex items-center justify-center ring-1 ring-amber-400/25 shadow-[0_0_16px_rgba(16,185,129,0.25)]">
            <AppIcon name="calendar" size={24} />
          </div>
          <div>
            <p className="text-sm text-slate-500 dark:text-emerald-200/70 font-medium">Total Upcoming</p>
            <p className="text-2xl font-bold text-slate-800 dark:text-emerald-50 mm-tabular">{fmt(totalUpcoming, currency)}</p>
          </div>
        </motion.div>
        <motion.div whileHover={{ y: -4 }} className={`mm-neon-card ${overdueCount > 0 ? 'mm-neon-rose' : 'mm-neon-amber'} bg-white dark:bg-slate-800 p-5 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-700 flex items-center gap-4 relative overflow-hidden`}>
          <div className={`absolute top-0 inset-x-0 h-[3px] ${overdueCount > 0 ? 'bg-gradient-to-r from-rose-500 to-amber-500 shadow-[0_0_12px_rgba(244,63,94,0.6)]' : 'bg-gradient-to-r from-amber-400 to-emerald-400'}`} />
          <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${overdueCount > 0 ? 'bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-rose-400' : 'bg-slate-50 dark:bg-slate-900 text-slate-400'}`}>
            <AppIcon name="alert-circle" size={24} />
          </div>
          <div>
            <p className="text-sm text-slate-500 dark:text-emerald-200/70 font-medium">Overdue Bills</p>
            <p className={`text-2xl font-bold mm-tabular ${overdueCount > 0 ? 'text-red-600 dark:text-rose-400' : 'text-slate-800 dark:text-emerald-50'}`}>
              {overdueCount}
            </p>
          </div>
        </motion.div>
      </div>

      <div className="mb-8">
        <h2 className="text-lg font-semibold text-slate-800 dark:text-slate-100 mb-4">Upcoming Bills</h2>
        {loading ? (
          <div className="space-y-3">
            {[1,2,3].map(i => <div key={i} className="h-20 bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl animate-pulse"></div>)}
          </div>
        ) : upcomingBills.length > 0 ? (
          <div>{upcomingBills.map(renderBillRow)}</div>
        ) : (
          <div className="mm-neon-card text-center py-10 bg-white dark:bg-slate-800 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700">
            <p className="text-slate-500 dark:text-slate-400">No upcoming bills!</p>
          </div>
        )}
      </div>

      <div>
        <button 
          onClick={() => setIsPaidCollapsed(!isPaidCollapsed)}
          className="flex items-center gap-2 text-lg font-semibold text-slate-800 dark:text-slate-100 mb-4 hover:text-emerald-500 transition-colors"
        >
          <AppIcon name={isPaidCollapsed ? 'chevron-right' : 'chevron-down'} size={20} />
          Paid Bills ({paidBills.length})
        </button>
        
        {!isPaidCollapsed && (
          <div>
            {paidBills.length > 0 ? (
              <div className="opacity-85">{paidBills.map(renderBillRow)}</div>
            ) : (
              <div className="mm-neon-card text-center py-10 bg-white dark:bg-slate-800 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700">
                <p className="text-slate-500 dark:text-slate-400">No paid bills yet.</p>
              </div>
            )}
          </div>
        )}
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4 z-50" onClick={() => setIsModalOpen(false)}>
          <div className="mm-neon-card bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-md p-6 border border-slate-100 dark:border-slate-700" onClick={e => e.stopPropagation()}>
            <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-4">Add New Bill</h2>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">Title</label>
                <input required type="text" className="w-full p-2.5 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-[16px] sm:text-sm" value={form.title} onChange={e => setForm({...form, title: e.target.value})} />
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4">
                <div className="min-w-0">
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">Amount</label>
                  <input required type="number" step="0.01" min="0.01" className="w-full min-w-0 h-[42px] px-3 py-2 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-[16px] sm:text-sm" value={form.amount} onChange={e => setForm({...form, amount: e.target.value})} />
                </div>
                <div className="min-w-0">
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">Due Date</label>
                  <input required type="date" className="w-full min-w-0 max-w-full h-[42px] px-3 py-2 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none appearance-none text-[16px] sm:text-sm" value={form.due_date} onChange={e => setForm({...form, due_date: e.target.value})} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">Category</label>
                  <select className="w-full p-2.5 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-[16px] sm:text-sm" value={form.category} onChange={e => setForm({...form, category: e.target.value})}>
                    {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">Frequency</label>
                  <select className="w-full p-2.5 border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-[16px] sm:text-sm" value={form.recurring_frequency} onChange={e => setForm({...form, recurring_frequency: e.target.value})}>
                    {FREQUENCIES.map(f => <option key={f} value={f}>{f.charAt(0).toUpperCase() + f.slice(1)}</option>)}
                  </select>
                </div>
              </div>
              <div className="flex gap-2 justify-end mt-6">
                <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-semibold">Add Bill</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
