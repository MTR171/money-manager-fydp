import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { walletsAPI, writeCachedResponse, readCachedResponse, getCurrentUserEmail } from '../api/client';
import { Wallet, Plus, ArrowRightLeft, Trash2, Edit3, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { enqueue, isHardOffline } from '../services/offlineSyncService';
import { patchLocalVault, readVaultSync, scheduleVaultSnapshot } from '../services/vaultService';

const WALLET_TYPES = [
  { value: 'cash',   label: 'Cash',    icon: '💵', color: '#f59e0b' },
  { value: 'bkash',  label: 'bKash',   icon: '📱', color: '#e11d48' },
  { value: 'nagad',  label: 'Nagad',   icon: '🟠', color: '#f97316' },
  { value: 'bank',   label: 'Bank',    icon: '🏦', color: '#3b82f6' },
  { value: 'other',  label: 'Other',   icon: '👛', color: '#8b5cf6' },
];

const fmt = (n, currency = 'BDT') => {
  const symbols = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' };
  const sym = symbols[currency] || '৳';
  return `${sym}${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export default function WalletsView({ currency = 'BDT' }) {
  const { t } = useI18n();
  const [wallets, setWallets] = useState([]);
  const [totalBalance, setTotalBalance] = useState(0);
  const [transfers, setTransfers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [editingWallet, setEditingWallet] = useState(null);
  const [form, setForm] = useState({ name: '', type: 'cash', balance: '', color: '#10b981', icon: '💵' });
  const [transferForm, setTransferForm] = useState({ from_wallet_id: '', to_wallet_id: '', amount: '', note: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const syncLocalWallets = (nextWallets, nextTransfers = transfers) => {
    const total = nextWallets.reduce((s, w) => s + Number(w.balance || 0), 0);
    setWallets(nextWallets);
    setTotalBalance(total);
    setTransfers(nextTransfers);
    writeCachedResponse({ url: '/api/wallets' }, { wallets: nextWallets, total_balance: total });
    writeCachedResponse({ url: '/api/wallets/transfers' }, { transfers: nextTransfers });
    patchLocalVault((v) => ({ ...v, wallets: nextWallets, wallet_transfers: nextTransfers }));
  };

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [walletRes, transferRes] = await Promise.all([
        walletsAPI.list(),
        walletsAPI.getTransfers(),
      ]);
      const wList = walletRes.data?.wallets || [];
      const tList = transferRes.data?.transfers || [];
      setWallets(wList);
      setTotalBalance(walletRes.data?.total_balance ?? wList.reduce((s, w) => s + Number(w.balance || 0), 0));
      setTransfers(tList);
      if (!walletRes._fromOfflineCache) {
        patchLocalVault((v) => ({ ...v, wallets: wList, wallet_transfers: tList }));
      }
    } catch (e) {
      console.error(e);
      const v = readVaultSync(getCurrentUserEmail());
      const wCached = readCachedResponse({ url: '/api/wallets' });
      const fallbackWallets = wCached?.wallets || v?.wallets;
      if (Array.isArray(fallbackWallets)) {
        setWallets(fallbackWallets);
        setTotalBalance(fallbackWallets.reduce((s, w) => s + Number(w.balance || 0), 0));
      }
      const tCached = readCachedResponse({ url: '/api/wallets/transfers' });
      const fallbackTransfers = tCached?.transfers || v?.wallet_transfers;
      if (Array.isArray(fallbackTransfers)) setTransfers(fallbackTransfers);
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

  const handleTypeChange = (type) => {
    const wt = WALLET_TYPES.find(item => item.value === type);
    setForm(f => ({ ...f, type, color: wt?.color || '#10b981', icon: wt?.icon || '💵' }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    const payload = { name: form.name, type: form.type, balance: parseFloat(form.balance) || 0, color: form.color, icon: form.icon };

    const saveOffline = () => {
      if (editingWallet) {
        if (!String(editingWallet.id).startsWith('local_')) {
          enqueue({ entity: 'wallet', op: 'UPDATE', payload: { id: editingWallet.id, data: payload } });
        }
        syncLocalWallets(wallets.map(w => (w.id === editingWallet.id ? { ...w, ...payload } : w)));
      } else {
        const entry = enqueue({ entity: 'wallet', op: 'CREATE', payload });
        syncLocalWallets([...wallets, { id: entry.localId, ...payload, _offlinePending: true }]);
      }
      setShowAddModal(false);
      setEditingWallet(null);
      setForm({ name: '', type: 'cash', balance: '', color: '#10b981', icon: '💵' });
      setBanner('Saved locally — queued for cloud sync.');
      setTimeout(() => setBanner(''), 3500);
    };

    if (isHardOffline() || (editingWallet && String(editingWallet.id).startsWith('local_'))) {
      saveOffline();
      setSubmitting(false);
      return;
    }

    try {
      if (editingWallet) {
        await walletsAPI.update(editingWallet.id, payload);
      } else {
        await walletsAPI.create(payload);
      }
      setShowAddModal(false);
      setEditingWallet(null);
      setForm({ name: '', type: 'cash', balance: '', color: '#10b981', icon: '💵' });
      await loadData();
      scheduleVaultSnapshot();
    } catch (e) {
      if (!e || !e.response || e.isOfflineError) {
        saveOffline();
      } else {
        setError(e.response?.data?.detail || 'Error saving wallet');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this wallet?')) return;
    const deleteOffline = () => {
      if (!String(id).startsWith('local_')) {
        enqueue({ entity: 'wallet', op: 'DELETE', payload: { id } });
      }
      syncLocalWallets(wallets.filter(w => w.id !== id));
      setBanner('Wallet removed locally — queued for cloud sync.');
      setTimeout(() => setBanner(''), 3000);
    };

    if (isHardOffline() || String(id).startsWith('local_')) {
      deleteOffline();
      return;
    }
    try {
      await walletsAPI.delete(id);
      await loadData();
      scheduleVaultSnapshot();
    } catch (e) {
      if (!e || !e.response || e.isOfflineError) {
        deleteOffline();
      } else {
        setBanner(e.response?.data?.detail || 'Failed to delete wallet');
        setTimeout(() => setBanner(''), 3500);
      }
    }
  };

  const handleTransfer = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    const amt = parseFloat(transferForm.amount);
    const payload = {
      from_wallet_id: parseInt(transferForm.from_wallet_id, 10),
      to_wallet_id: parseInt(transferForm.to_wallet_id, 10),
      amount: amt,
      note: transferForm.note || null,
    };

    const transferOffline = () => {
      enqueue({ entity: 'wallet_transfer', op: 'CREATE', payload });
      const fromW = wallets.find(w => Number(w.id) === payload.from_wallet_id);
      const toW = wallets.find(w => Number(w.id) === payload.to_wallet_id);
      const nextW = wallets.map(w => {
        if (Number(w.id) === payload.from_wallet_id) return { ...w, balance: Math.round((w.balance - amt) * 100) / 100 };
        if (Number(w.id) === payload.to_wallet_id) return { ...w, balance: Math.round((w.balance + amt) * 100) / 100 };
        return w;
      });
      const nextTr = [{
        id: `local_tr_${Date.now()}`,
        from_wallet: fromW?.name || '?',
        to_wallet: toW?.name || '?',
        amount: amt,
        date: new Date().toISOString(),
        note: payload.note,
      }, ...transfers];
      syncLocalWallets(nextW, nextTr);
      setShowTransferModal(false);
      setTransferForm({ from_wallet_id: '', to_wallet_id: '', amount: '', note: '' });
      setBanner('Transfer saved locally — queued for cloud sync.');
      setTimeout(() => setBanner(''), 3500);
    };

    if (isHardOffline()) {
      transferOffline();
      setSubmitting(false);
      return;
    }

    try {
      await walletsAPI.transfer(payload);
      setShowTransferModal(false);
      setTransferForm({ from_wallet_id: '', to_wallet_id: '', amount: '', note: '' });
      await loadData();
      scheduleVaultSnapshot();
    } catch (e) {
      if (!e || !e.response || e.isOfflineError) {
        transferOffline();
      } else {
        setError(e.response?.data?.detail || 'Transfer failed');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const openEdit = (w) => {
    setEditingWallet(w);
    setForm({ name: w.name, type: w.type, balance: w.balance, color: w.color, icon: w.icon });
    setShowAddModal(true);
  };

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <Wallet className="w-6 h-6 text-emerald-500" />
            {t('wallets')}
          </h2>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">
            {t('total_balance')}: <span className="text-emerald-500 font-bold">{fmt(totalBalance, currency)}</span>
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => { setShowTransferModal(true); setError(''); }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-emerald-500 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition text-sm font-medium">
            <ArrowRightLeft className="w-4 h-4" /> {t('transfer')}
          </button>
          <button onClick={() => { setShowAddModal(true); setEditingWallet(null); setForm({ name: '', type: 'cash', balance: '', color: '#10b981', icon: '💵' }); setError(''); }}
            className="mm-neon-btn flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white transition text-sm font-medium">
            <Plus className="w-4 h-4" /> {t('add_wallet')}
          </button>
        </div>
      </div>

      {banner && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-medium">
          {banner}
        </div>
      )}

      {/* Wallet Cards */}
      {wallets.length === 0 ? (
        <div className="mm-neon-card text-center py-16 text-gray-400 dark:text-slate-500 bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700">
          <Wallet className="w-14 h-14 mx-auto mb-3 opacity-30" />
          <p className="text-lg font-medium">No wallets yet</p>
          <p className="text-sm">Add your Cash, bKash, Nagad, or Bank account</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {wallets.map((w, idx) => (
            <motion.div
              key={w.id}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, delay: idx * 0.05 }}
              whileHover={{ y: -5, scale: 1.015 }}
              className="mm-neon-card relative rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800 overflow-hidden group"
            >
              <div
                className="absolute top-0 left-0 right-0 h-[3px] rounded-t-2xl"
                style={{ background: w.color, boxShadow: `0 0 14px ${w.color}` }}
              />
              <div
                className="pointer-events-none absolute -top-12 -right-12 w-32 h-32 rounded-full blur-2xl opacity-15 group-hover:opacity-35 transition-opacity duration-300"
                style={{ background: w.color }}
              />
              <div className="flex items-start justify-between relative z-10">
                <div className="flex items-center gap-3">
                  <span className="text-3xl">{w.icon}</span>
                  <div>
                    <p className="font-semibold text-gray-900 dark:text-slate-100">{w.name}</p>
                    <p className="text-xs text-gray-400 dark:text-slate-400 capitalize">{w.type}</p>
                  </div>
                </div>
                <div className="flex gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition">
                  <button onClick={() => openEdit(w)} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500">
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button onClick={() => handleDelete(w.id)} className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40 text-red-400">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="mt-4 relative z-10">
                <p className="text-xs text-gray-400 dark:text-slate-400 uppercase tracking-wider">{t('balance')}</p>
                <p className="text-2xl font-bold mt-1" style={{ color: w.color, textShadow: `0 0 16px ${w.color}33` }}>{fmt(w.balance, currency)}</p>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {/* Recent Transfers */}
      {transfers.length > 0 && (
        <div className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-slate-700">
          <h3 className="font-semibold text-gray-800 dark:text-slate-200 mb-4 flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-emerald-500" /> Recent Transfers
          </h3>
          <div className="space-y-3">
            {transfers.slice(0, 10).map(tr => (
              <div key={tr.id} className="flex items-center justify-between py-2 border-b border-gray-50 dark:border-slate-700 last:border-0">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/40">
                    <ArrowRightLeft className="w-3 h-3 text-emerald-500" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-800 dark:text-slate-200">
                      {tr.from_wallet} → {tr.to_wallet}
                    </p>
                    {tr.note && <p className="text-xs text-gray-400">{tr.note}</p>}
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-emerald-500">{fmt(tr.amount, currency)}</p>
                  <p className="text-xs text-gray-400">{tr.date ? new Date(tr.date).toLocaleDateString() : ''}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add/Edit Wallet Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-md p-6 border border-slate-100 dark:border-slate-700">
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">
                {editingWallet ? 'Edit Wallet' : 'Add New Wallet'}
              </h3>
              <button onClick={() => { setShowAddModal(false); setEditingWallet(null); }} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            {error && <p className="text-red-500 text-sm mb-3">{error}</p>}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('wallet_name')}</label>
                <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required
                  placeholder="e.g. My bKash" className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-400 text-sm" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-2">{t('type')}</label>
                <div className="grid grid-cols-5 gap-2">
                  {WALLET_TYPES.map(wt => (
                    <button key={wt.value} type="button" onClick={() => handleTypeChange(wt.value)}
                      className={`flex flex-col items-center p-2 rounded-xl border-2 transition text-xs font-medium ${form.type === wt.value ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50' : 'border-gray-200 dark:border-slate-600 hover:border-gray-300'}`}>
                      <span className="text-xl mb-1">{wt.icon}</span>
                      {wt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">Initial Balance</label>
                <input type="number" value={form.balance} onChange={e => setForm(f => ({ ...f, balance: e.target.value }))}
                  min="0" step="0.01" placeholder="0.00"
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-400 text-sm" />
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => { setShowAddModal(false); setEditingWallet(null); }}
                  className="flex-1 py-2 rounded-xl border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-slate-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-slate-700 transition">
                  {t('cancel')}
                </button>
                <button type="submit" disabled={submitting}
                  className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium transition disabled:opacity-60">
                  {submitting ? 'Saving...' : editingWallet ? 'Update' : t('add_wallet')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Auto SMS Wallet Sync Tip */}
      <div className="mm-neon-card rounded-2xl p-4 bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/50 flex items-start gap-3">
        <span className="text-xl flex-shrink-0">📱</span>
        <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          <p className="font-semibold text-emerald-700 dark:text-emerald-300 mb-0.5">
            bKash / Nagad / Rocket Auto-Sync Tip
          </p>
          <p>
            Name your wallet <strong>bKash</strong>, <strong>Nagad</strong>, or <strong>Rocket</strong>. Whenever a transaction SMS is forwarded via your personal Webhook (configure in <strong>Settings → Auto MFS / Bank SMS Sync</strong>) or linked when adding a transaction, this wallet's balance updates automatically!
          </p>
        </div>
      </div>

      {/* Transfer Modal */}
      {showTransferModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-md p-6 border border-slate-100 dark:border-slate-700">
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
                <ArrowRightLeft className="w-5 h-5 text-emerald-500" /> Transfer Between Wallets
              </h3>
              <button onClick={() => setShowTransferModal(false)} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            {error && <p className="text-red-500 text-sm mb-3">{error}</p>}
            <form onSubmit={handleTransfer} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">From</label>
                <select value={transferForm.from_wallet_id} onChange={e => setTransferForm(f => ({ ...f, from_wallet_id: e.target.value }))} required
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400">
                  <option value="">Select wallet</option>
                  {wallets.map(w => <option key={w.id} value={w.id}>{w.icon} {w.name} ({fmt(w.balance, currency)})</option>)}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">To</label>
                <select value={transferForm.to_wallet_id} onChange={e => setTransferForm(f => ({ ...f, to_wallet_id: e.target.value }))} required
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400">
                  <option value="">Select wallet</option>
                  {wallets.map(w => <option key={w.id} value={w.id}>{w.icon} {w.name} ({fmt(w.balance, currency)})</option>)}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('amount')}</label>
                <input type="number" value={transferForm.amount} onChange={e => setTransferForm(f => ({ ...f, amount: e.target.value }))} required
                  min="0.01" step="0.01" placeholder="0.00"
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('note')} (optional)</label>
                <input value={transferForm.note} onChange={e => setTransferForm(f => ({ ...f, note: e.target.value }))} placeholder="Reason for transfer"
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setShowTransferModal(false)}
                  className="flex-1 py-2 rounded-xl border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-slate-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-slate-700 transition">
                  {t('cancel')}
                </button>
                <button type="submit" disabled={submitting}
                  className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium transition disabled:opacity-60">
                  {submitting ? 'Processing...' : t('transfer')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
