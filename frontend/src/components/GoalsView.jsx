import React, { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import AppIcon, { resolveGoalIcon } from './AppIcon';
import apiClient, { writeCachedResponse, readCachedResponse, getCurrentUserEmail } from '../api/client';
import { enqueue, isHardOffline } from '../services/offlineSyncService';
import { patchLocalVault, readVaultSync, scheduleVaultSnapshot } from '../services/vaultService';

const fmt = (amount, currency = 'BDT') => {
  const symbols = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' };
  const sym = symbols[currency] || '৳';
  return `${sym}${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
};

export default function GoalsView({ currency = 'BDT', onGoalDeposit, onSync }) {
  const [goals, setGoals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState('');

  // Modal visibility
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isDepositOpen, setIsDepositOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [selectedGoal, setSelectedGoal] = useState(null);

  // Form states
  const [createForm, setCreateForm] = useState({ title: '', target_amount: '', current_amount: '0', deadline: '', icon: '🎯' });
  const [depositAmount, setDepositAmount] = useState('');
  const [editForm, setEditForm] = useState({ title: '', target_amount: '', deadline: '', icon: '' });

  const notify = (msg) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(''), 3500);
  };

  const syncLocalGoals = (nextList) => {
    setGoals(nextList);
    writeCachedResponse({ url: '/api/goals/' }, nextList);
    patchLocalVault((v) => ({ ...v, goals: nextList }));
  };

  const fetchGoals = useCallback(async () => {
    try {
      setLoading(true);
      const res = await apiClient.get('/api/goals/');
      const list = Array.isArray(res.data) ? res.data : [];
      setGoals(list);
      if (!res._fromOfflineCache) {
        patchLocalVault((v) => ({ ...v, goals: list }));
      }
    } catch (err) {
      console.error(err);
      const fallback = readCachedResponse({ url: '/api/goals/' }) || readVaultSync(getCurrentUserEmail())?.goals;
      if (Array.isArray(fallback)) setGoals(fallback);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchGoals();
    const onSynced = () => fetchGoals();
    window.addEventListener('mm-data-synced', onSynced);
    return () => window.removeEventListener('mm-data-synced', onSynced);
  }, [fetchGoals]);

  const handleCreate = async (e) => {
    e.preventDefault();
    const payload = {
      ...createForm,
      target_amount: Number(createForm.target_amount),
      current_amount: Number(createForm.current_amount) || 0,
      deadline: createForm.deadline ? `${createForm.deadline.slice(0, 10)}T12:00:00` : null,
    };
    const saveOffline = () => {
      const entry = enqueue({ entity: 'goal', op: 'CREATE', payload });
      syncLocalGoals([{ id: entry.localId, ...payload, _offlinePending: true }, ...goals]);
      setIsCreateOpen(false);
      setCreateForm({ title: '', target_amount: '', current_amount: '0', deadline: '', icon: '🎯' });
      notify('Goal saved locally — queued for cloud sync.');
    };

    if (isHardOffline()) {
      saveOffline();
      return;
    }
    try {
      await apiClient.post('/api/goals/', payload);
      setIsCreateOpen(false);
      setCreateForm({ title: '', target_amount: '', current_amount: '0', deadline: '', icon: '🎯' });
      await fetchGoals();
      scheduleVaultSnapshot();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        saveOffline();
      } else {
        notify(err.response?.data?.detail || 'Failed to create goal.');
      }
    }
  };

  const openEdit = (goal) => {
    setSelectedGoal(goal);
    setEditForm({
      title: goal.title,
      target_amount: goal.target_amount,
      deadline: goal.deadline ? goal.deadline.slice(0, 10) : '',
      icon: goal.icon,
    });
    setIsEditOpen(true);
  };

  const handleEdit = async (e) => {
    e.preventDefault();
    if (!selectedGoal) return;
    const payload = {
      title: editForm.title,
      target_amount: Number(editForm.target_amount),
      icon: editForm.icon,
      deadline: editForm.deadline ? new Date(editForm.deadline).toISOString() : null,
    };
    const editOffline = () => {
      if (!String(selectedGoal.id).startsWith('local_')) {
        enqueue({ entity: 'goal', op: 'UPDATE', payload: { id: selectedGoal.id, data: payload } });
      }
      syncLocalGoals(goals.map(g => (g.id === selectedGoal.id ? { ...g, ...payload } : g)));
      setIsEditOpen(false);
      setSelectedGoal(null);
      notify('Goal updated locally — queued for cloud sync.');
    };

    if (isHardOffline() || String(selectedGoal.id).startsWith('local_')) {
      editOffline();
      return;
    }
    try {
      const res = await apiClient.put(`/api/goals/${selectedGoal.id}`, payload);
      syncLocalGoals(goals.map(g => (g.id === selectedGoal.id ? res.data : g)));
      setIsEditOpen(false);
      setSelectedGoal(null);
      scheduleVaultSnapshot();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        editOffline();
      } else {
        notify(err.response?.data?.detail || 'Failed to update goal.');
      }
    }
  };

  const handleDeposit = async (e) => {
    e.preventDefault();
    if (!selectedGoal) return;
    const amt = Number(depositAmount);
    const depositOffline = () => {
      if (!String(selectedGoal.id).startsWith('local_')) {
        enqueue({ entity: 'goal', op: 'DEPOSIT', payload: { id: selectedGoal.id, amount: amt } });
      }
      syncLocalGoals(goals.map(g => (
        g.id === selectedGoal.id
          ? { ...g, current_amount: Math.min((g.current_amount || 0) + amt, g.target_amount) }
          : g
      )));
      setIsDepositOpen(false);
      setDepositAmount('');
      notify('Deposit queued offline — will sync automatically.');
    };

    if (isHardOffline() || String(selectedGoal.id).startsWith('local_')) {
      depositOffline();
      return;
    }
    try {
      await apiClient.patch(`/api/goals/${selectedGoal.id}/deposit`, { amount: amt });
      setIsDepositOpen(false);
      setDepositAmount('');
      await fetchGoals();
      scheduleVaultSnapshot({ markTransactionsAuthoritative: true });
      onGoalDeposit?.();
      onSync?.();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        depositOffline();
      } else {
        notify(err.response?.data?.detail || 'Failed to deposit to goal.');
      }
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Are you sure you want to delete this goal?')) return;
    const deleteOffline = () => {
      if (!String(id).startsWith('local_')) {
        enqueue({ entity: 'goal', op: 'DELETE', payload: { id } });
      }
      syncLocalGoals(goals.filter(g => g.id !== id));
      notify('Goal deleted locally — queued for cloud sync.');
    };

    if (isHardOffline() || String(id).startsWith('local_')) {
      deleteOffline();
      return;
    }
    try {
      await apiClient.delete(`/api/goals/${id}`);
      await fetchGoals();
      scheduleVaultSnapshot();
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        deleteOffline();
      } else {
        notify(err.response?.data?.detail || 'Failed to delete goal.');
      }
    }
  };

  const calculateProgress = (current, target) => {
    const c = Number(current);
    const t = Number(target);
    if (!Number.isFinite(c) || !Number.isFinite(t) || t <= 0) return 0;
    return Math.min(Math.max(Math.round((c / t) * 100), 0), 100);
  };

  const getProgressBarColor = (progress, deadline, current, target) => {
    const c = Number(current);
    const t = Number(target);
    if (Number.isFinite(t) && t > 0 && Number.isFinite(c) && c >= t) return 'bg-green-500';
    if (deadline && new Date(deadline) < new Date()) return 'bg-red-500';
    if (progress >= 75) return 'bg-amber-500';
    return 'bg-green-500';
  };

  const getDaysUntil = (deadline) => {
    if (!deadline) return 'No deadline';
    const diff = new Date(deadline) - new Date();
    const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
    if (days < 0) return 'Past due';
    if (days === 0) return 'Due today';
    return `${days} days left`;
  };

  const inputCls = 'w-full p-2.5 border border-gray-200 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-sm dark:bg-slate-800 dark:border-slate-600 dark:text-gray-100';
  const labelCls = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5';

  return (
    <div className="min-h-screen p-2 sm:p-4">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">Saving Goals</h1>
        <button
          onClick={() => setIsCreateOpen(true)}
          className="mm-neon-btn flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white rounded-xl transition-all text-sm font-semibold"
        >
          <AppIcon name="plus" size={16} /> New Goal
        </button>
      </div>

      {statusMsg && (
        <div className="mb-4 px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-medium">
          {statusMsg}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-sm animate-pulse border border-slate-100 dark:border-slate-700">
              <div className="h-6 bg-slate-200 dark:bg-slate-700 rounded w-1/3 mb-4" />
              <div className="h-4 bg-slate-200 dark:bg-slate-700 rounded w-full mb-2" />
              <div className="h-4 bg-slate-200 dark:bg-slate-700 rounded w-2/3" />
            </div>
          ))}
        </div>
      ) : goals.length === 0 ? (
        <div className="mm-neon-card bg-white dark:bg-slate-800 rounded-2xl shadow-sm p-12 text-center flex flex-col items-center border border-slate-100 dark:border-emerald-900/45">
          <div className="w-24 h-24 rounded-full flex items-center justify-center mb-4 bg-gradient-to-br from-emerald-400/20 via-teal-400/15 to-cyan-400/15 dark:from-emerald-400/25 dark:via-teal-500/20 dark:to-cyan-500/15 backdrop-blur-xl border border-emerald-400/45 dark:border-emerald-300/45 shadow-[0_0_36px_-4px_rgba(16,185,129,0.45),inset_0_2px_2px_rgba(255,255,255,0.45),inset_0_-2px_6px_rgba(0,0,0,0.18)]">
            <AppIcon name="target" size={46} className="text-emerald-600 dark:text-emerald-300 drop-shadow-[0_2px_10px_rgba(16,185,129,0.5)]" />
          </div>
          <h2 className="text-xl font-semibold text-slate-800 dark:text-emerald-50 mb-2">No goals yet</h2>
          <p className="text-slate-500 dark:text-emerald-200/70 mb-6">Create your first savings goal!</p>
          <button onClick={() => setIsCreateOpen(true)} className="mm-neon-btn flex items-center gap-2 px-6 py-2.5 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white rounded-xl text-sm font-semibold">
            <AppIcon name="plus" size={16} /> Create Goal
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {goals.map((goal, idx) => {
            const progress = calculateProgress(goal.current_amount, goal.target_amount);
            const colorClass = getProgressBarColor(progress, goal.deadline, goal.current_amount, goal.target_amount);
            const goalIcon = resolveGoalIcon(goal.title, goal.icon);
            const isComplete = progress >= 100;
            return (
              <motion.div
                key={goal.id}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, delay: idx * 0.05 }}
                whileHover={{ y: -5, scale: 1.015 }}
                className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800 rounded-2xl shadow-sm p-6 border border-slate-100 dark:border-emerald-900/45 relative overflow-hidden group"
              >
                <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(34,211,238,0.55)]" />
                <div className="flex justify-between items-start mb-4">
                  <div className="flex items-center gap-3">
                    <span className={`w-11 h-11 rounded-xl flex items-center justify-center border transition-transform group-hover:scale-105 ${
                      isComplete
                        ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-300 dark:border-amber-400/50 text-amber-500 dark:text-amber-300 shadow-[0_0_16px_rgba(245,190,65,0.32)]'
                        : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-400/40 text-emerald-600 dark:text-cyan-300 shadow-[0_0_16px_rgba(34,211,238,0.28)]'
                    }`}>
                      <AppIcon name={goalIcon} size={22} />
                    </span>
                    <h3 className="text-lg font-semibold text-slate-800 dark:text-emerald-50">{goal.title}</h3>
                  </div>
                  <div className="flex gap-1.5 items-center">
                    <button
                      onClick={() => { setSelectedGoal(goal); setIsDepositOpen(true); }}
                      className="px-3 py-1 bg-emerald-50 dark:bg-emerald-900/35 text-emerald-700 dark:text-emerald-300 rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-900/55 text-xs font-semibold border border-emerald-200 dark:border-emerald-600/50"
                    >
                      + Deposit
                    </button>
                    <button
                      onClick={() => openEdit(goal)}
                      className="p-1.5 text-gray-400 hover:text-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-900/30 rounded-lg transition-colors"
                      title="Edit goal"
                    >
                      <AppIcon name="pencil" size={16} />
                    </button>
                    <button
                      onClick={() => handleDelete(goal.id)}
                      className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg transition-colors"
                      title="Delete goal"
                    >
                      <AppIcon name="trash-2" size={16} />
                    </button>
                  </div>
                </div>

                <div className="mb-2 flex justify-between text-sm text-slate-600 dark:text-emerald-200/75 mm-tabular">
                  <span>{fmt(goal.current_amount, currency)} / {fmt(goal.target_amount, currency)} saved</span>
                  <span className="font-semibold text-slate-800 dark:text-emerald-50">{progress}%</span>
                </div>

                <div className="w-full bg-slate-100 dark:bg-[#0d1c15] rounded-full h-2.5 mb-4 overflow-hidden">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${progress}%` }}
                    transition={{ duration: 0.55, ease: 'easeOut' }}
                    className={`${colorClass} h-2.5 rounded-full shadow-[0_0_12px_rgba(16,185,129,0.7)]`}
                  />
                </div>

                <div className="flex items-center text-xs text-slate-500 dark:text-emerald-300/65 gap-1.5 pt-3 border-t border-slate-100 dark:border-emerald-900/45">
                  <AppIcon name="calendar" size={14} className="text-emerald-500 dark:text-emerald-400" />
                  <span>{getDaysUntil(goal.deadline)}</span>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* ── Create Modal ─────────────────────────────────────────────────── */}
      {isCreateOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 z-50" onClick={() => setIsCreateOpen(false)}>
          <div className="mm-neon-card mm-neon-cyan bg-white dark:bg-[#102119] rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-md border border-slate-100 dark:border-emerald-500/35 overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="h-[3px] w-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(34,211,238,0.65)]" />
            <div className="p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-lg font-bold text-gray-800 dark:text-emerald-50">Create New Goal</h2>
              <button onClick={() => setIsCreateOpen(false)} className="p-1.5 hover:bg-gray-100 dark:hover:bg-emerald-950/60 rounded-lg"><AppIcon name="x" size={18} className="text-gray-500 dark:text-emerald-300" /></button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4">
              <div><label className={labelCls}>Title</label><input required type="text" className={inputCls} value={createForm.title} onChange={e => setCreateForm({...createForm, title: e.target.value})} /></div>
              <div><label className={labelCls}>Target Amount</label><input required type="number" step="0.01" min="0.01" className={inputCls} value={createForm.target_amount} onChange={e => setCreateForm({...createForm, target_amount: e.target.value})} /></div>
              <div><label className={labelCls}>Starting Amount <span className="text-gray-400">(Optional)</span></label><input type="number" step="0.01" min="0" className={inputCls} value={createForm.current_amount} onChange={e => setCreateForm({...createForm, current_amount: e.target.value})} /></div>
              <div><label className={labelCls}>Deadline <span className="text-gray-400">(Optional)</span></label><input type="date" className={inputCls} value={createForm.deadline} onChange={e => setCreateForm({...createForm, deadline: e.target.value})} /></div>
              <div><label className={labelCls}>Icon Theme Tag</label><input required type="text" className={inputCls} value={createForm.icon} onChange={e => setCreateForm({...createForm, icon: e.target.value})} /></div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setIsCreateOpen(false)} className="flex-1 py-2.5 border border-gray-200 dark:border-slate-600 rounded-xl text-sm font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700">Cancel</button>
                <button type="submit" className="mm-neon-btn flex-1 py-2.5 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white rounded-xl text-sm font-semibold">Create Goal</button>
              </div>
            </form>
            </div>
          </div>
        </div>
      )}

      {/* ── Edit Modal ───────────────────────────────────────────────────── */}
      {isEditOpen && selectedGoal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 z-50" onClick={() => setIsEditOpen(false)}>
          <div className="mm-neon-card mm-neon-cyan bg-white dark:bg-[#102119] rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-md border border-slate-100 dark:border-emerald-500/35 overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="h-[3px] w-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(34,211,238,0.65)]" />
            <div className="p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-lg font-bold text-gray-800 dark:text-emerald-50">Edit Goal</h2>
              <button onClick={() => setIsEditOpen(false)} className="p-1.5 hover:bg-gray-100 dark:hover:bg-emerald-950/60 rounded-lg"><AppIcon name="x" size={18} className="text-gray-500 dark:text-emerald-300" /></button>
            </div>
            <form onSubmit={handleEdit} className="space-y-4">
              <div><label className={labelCls}>Title</label><input required type="text" className={inputCls} value={editForm.title} onChange={e => setEditForm({...editForm, title: e.target.value})} /></div>
              <div><label className={labelCls}>Target Amount</label><input required type="number" step="0.01" min="0.01" className={inputCls} value={editForm.target_amount} onChange={e => setEditForm({...editForm, target_amount: e.target.value})} /></div>
              <div><label className={labelCls}>Deadline <span className="text-gray-400">(Optional)</span></label><input type="date" className={inputCls} value={editForm.deadline} onChange={e => setEditForm({...editForm, deadline: e.target.value})} /></div>
              <div><label className={labelCls}>Icon Theme Tag</label><input required type="text" className={inputCls} value={editForm.icon} onChange={e => setEditForm({...editForm, icon: e.target.value})} /></div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setIsEditOpen(false)} className="flex-1 py-2.5 border border-gray-200 dark:border-slate-600 rounded-xl text-sm font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700">Cancel</button>
                <button type="submit" className="mm-neon-btn flex-1 py-2.5 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white rounded-xl text-sm font-semibold">Save Changes</button>
              </div>
            </form>
            </div>
          </div>
        </div>
      )}

      {/* ── Deposit Modal ─────────────────────────────────────────────────── */}
      {isDepositOpen && selectedGoal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 z-50" onClick={() => setIsDepositOpen(false)}>
          <div className="mm-neon-card bg-white dark:bg-[#102119] rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-sm border border-slate-100 dark:border-emerald-500/35 overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="h-[3px] w-full bg-gradient-to-r from-emerald-400 via-teal-400 to-amber-400 shadow-[0_0_12px_rgba(16,185,129,0.65)]" />
            <div className="p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-gray-800 dark:text-emerald-50">Deposit to {selectedGoal.title}</h2>
              <button onClick={() => setIsDepositOpen(false)} className="p-1.5 hover:bg-gray-100 dark:hover:bg-emerald-950/60 rounded-lg"><AppIcon name="x" size={18} className="text-gray-500 dark:text-emerald-300" /></button>
            </div>
            <p className="text-sm text-slate-500 dark:text-emerald-200/75 mb-5 mm-tabular">Progress: {fmt(selectedGoal.current_amount, currency)} / {fmt(selectedGoal.target_amount, currency)}</p>
            <form onSubmit={handleDeposit}>
              <div className="mb-5">
                <label className={labelCls}>Amount</label>
                <input required autoFocus type="number" step="0.01" min="0.01" className={inputCls} value={depositAmount} onChange={e => setDepositAmount(e.target.value)} />
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => setIsDepositOpen(false)} className="flex-1 py-2.5 border border-gray-200 dark:border-slate-600 rounded-xl text-sm font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700">Cancel</button>
                <button type="submit" className="mm-neon-btn flex-1 py-2.5 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white rounded-xl text-sm font-semibold">Deposit</button>
              </div>
            </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
