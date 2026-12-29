import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { Drawer } from 'vaul';
import { walletsAPI, writeCachedResponse, readCachedResponse, getCurrentUserEmail } from '../api/client';
import AppIcon, { resolveWalletIcon } from './AppIcon';
import { useI18n } from '../i18n/I18nContext';
import { enqueue, isHardOffline } from '../services/offlineSyncService';
import { patchLocalVault, readVaultSync, scheduleVaultSnapshot } from '../services/vaultService';

const WALLET_TYPES = [
  { value: 'cash',   label: 'Cash',    icon: '💵', color: '#f59e0b' },
  { value: 'bkash',  label: 'bKash',   icon: '📱', color: '#e11d48' },
  { value: 'nagad',  label: 'Nagad',   icon: '🟠', color: '#f97316' },
  { value: 'rocket', label: 'Rocket',  icon: '🚀', color: '#9333ea' },
  { value: 'bank',   label: 'Bank',    icon: '🏦', color: '#3b82f6' },
  { value: 'other',  label: 'Other',   icon: '👛', color: '#8b5cf6' },
];

const getEffectiveWalletType = (wOrType, name = '') => {
  const rawType = typeof wOrType === 'object' ? wOrType?.type : wOrType;
  const rawName = typeof wOrType === 'object' ? wOrType?.name : name;
  const key = String(rawType || 'other').trim().toLowerCase();
  // Support existing DB wallets stored as type='other' whose name matches 'rocket'
  if (key === 'other' && String(rawName || '').toLowerCase().includes('rocket')) {
    return 'rocket';
  }
  return key || 'other';
};

const getWalletTypeLabel = (type = '', name = '') => {
  const key = getEffectiveWalletType(type, name);
  const match = WALLET_TYPES.find((wt) => wt.value === key);
  return match ? match.label : (type || 'Other');
};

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
    setError('');
    setEditingWallet(w);
    setForm({ name: w.name, type: String(w.type || 'other').trim().toLowerCase(), balance: w.balance, color: w.color, icon: w.icon });
    setShowAddModal(true);
  };

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="p-4 md:p-6 pb-24 md:pb-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-emerald-50 flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-400/35 shadow-[0_0_16px_rgba(16,185,129,0.28)]">
              <AppIcon name="wallet" size={22} className="text-emerald-500 dark:text-emerald-400" />
            </span>
            {t('wallets')}
          </h2>
          <p className="text-sm text-gray-500 dark:text-emerald-200/70 mt-1">
            {t('total_balance')}: <span className="text-emerald-500 dark:text-emerald-400 font-bold mm-tabular">{fmt(totalBalance, currency)}</span>
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => { setShowTransferModal(true); setError(''); }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-emerald-500/70 text-emerald-600 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition text-sm font-semibold">
            <AppIcon name="arrow-right-left" size={16} /> {t('transfer')}
          </button>
          <button onClick={() => { setShowAddModal(true); setEditingWallet(null); setForm({ name: '', type: 'cash', balance: '', color: '#10b981', icon: '💵' }); setError(''); }}
            className="mm-neon-btn flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white transition text-sm font-semibold">
            <AppIcon name="plus" size={16} /> {t('add_wallet')}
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
        <div className="mm-neon-card text-center py-16 text-gray-400 dark:text-emerald-200/50 bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-emerald-900/45">
          <AppIcon name="wallet" size={54} className="mx-auto mb-3 opacity-35 text-emerald-400" />
          <p className="text-lg font-medium">{t('no_wallets_yet') || 'No wallets yet'}</p>
          <p className="text-sm">Add your Cash, bKash, Nagad, Rocket, or Bank account</p>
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
              className="mm-neon-card relative rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-emerald-900/45 bg-white dark:bg-slate-800 overflow-hidden group"
            >
              <div
                className="absolute top-0 left-0 right-0 h-[3px] rounded-t-2xl"
                style={{ background: `linear-gradient(90deg, ${w.color || '#10b981'}, #22d3ee)`, boxShadow: `0 0 14px ${w.color || '#10b981'}` }}
              />
              <div
                className="pointer-events-none absolute -top-12 -right-12 w-32 h-32 rounded-full blur-2xl opacity-20 group-hover:opacity-45 transition-opacity duration-300"
                style={{ background: w.color || '#10b981' }}
              />
              <div className="flex items-start justify-between relative z-10">
                <div className="flex items-center gap-3">
                  <div
                    className="w-11 h-11 rounded-xl flex items-center justify-center border transition-transform duration-200 group-hover:scale-105"
                    style={{
                      backgroundColor: (w.color || '#10b981') + '22',
                      borderColor: (w.color || '#10b981') + '55',
                      boxShadow: `0 0 16px -4px ${w.color || '#10b981'}66`,
                    }}
                  >
                    <AppIcon name={resolveWalletIcon(getEffectiveWalletType(w))} size={23} style={{ color: w.color || '#10b981' }} />
                  </div>
                  <div>
                    <p className="font-semibold text-gray-900 dark:text-emerald-50">{w.name}</p>
                    <p className="text-xs text-gray-400 dark:text-emerald-300/65">{getWalletTypeLabel(w.type, w.name)}</p>
                  </div>
                </div>
                <div className="flex gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition">
                  <button onClick={() => openEdit(w)} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-emerald-950/60 text-gray-500 dark:text-emerald-300">
                    <AppIcon name="edit-3" size={16} />
                  </button>
                  <button onClick={() => handleDelete(w.id)} className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40 text-red-400">
                    <AppIcon name="trash-2" size={16} />
                  </button>
                </div>
              </div>
              <div className="mt-4 relative z-10">
                <p className="text-xs text-gray-400 dark:text-emerald-200/60 uppercase tracking-wider">{t('balance')}</p>
                <p className="text-2xl font-bold mt-1 mm-tabular" style={{ color: w.color || '#10b981', textShadow: `0 0 20px ${(w.color || '#10b981')}40` }}>{fmt(w.balance, currency)}</p>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {/* Recent Transfers */}
      {transfers.length > 0 && (
        <div className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-emerald-900/45">
          <h3 className="font-semibold text-gray-800 dark:text-emerald-50 mb-4 flex items-center gap-2">
            <AppIcon name="arrow-right-left" size={17} className="text-emerald-500 dark:text-cyan-400" /> Recent Transfers
          </h3>
          <div className="space-y-3">
            {transfers.slice(0, 10).map(tr => (
              <div key={tr.id} className="flex items-center justify-between py-2 border-b border-gray-50 dark:border-emerald-900/40 last:border-0">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/50 dark:border-emerald-700/40">
                    <AppIcon name="arrow-right-left" size={14} className="text-emerald-500 dark:text-emerald-400" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-800 dark:text-emerald-50">
                      {tr.from_wallet} → {tr.to_wallet}
                    </p>
                    {tr.note && <p className="text-xs text-gray-400 dark:text-emerald-300/60">{tr.note}</p>}
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-emerald-500 dark:text-emerald-400 mm-tabular">{fmt(tr.amount, currency)}</p>
                  <p className="text-xs text-gray-400 dark:text-emerald-300/50">{tr.date ? new Date(tr.date).toLocaleDateString() : ''}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add/Edit Wallet Drawer (Portal-based bottom sheet) */}
      <Drawer.Root
        open={showAddModal}
        onOpenChange={(open) => {
          setShowAddModal(open);
          if (!open) {
            setEditingWallet(null);
            setError('');
          }
        }}
        shouldScaleBackground={false}
      >
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
          <Drawer.Content
            aria-describedby={undefined}
            className="mm-neon-card mm-neon-cyan fixed bottom-0 left-0 right-0 z-50 mx-auto w-full max-w-md flex flex-col max-h-[90dvh] bg-white dark:bg-[#102119] rounded-t-3xl border-t sm:border-x border-slate-100 dark:border-emerald-500/35 shadow-2xl overflow-hidden outline-none"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))' }}
          >
            <div className="h-[3px] w-full flex-shrink-0 bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(34,211,238,0.65)]" />

            {/* Centered drag handle inside a ~48px hit target */}
            <div className="h-12 w-full flex items-center justify-center flex-shrink-0 cursor-grab active:cursor-grabbing">
              <Drawer.Handle className="!w-10 !h-1.5 !rounded-full !bg-slate-300 dark:!bg-emerald-700/70 !opacity-100 !m-0" />
            </div>

            <div className="flex items-center justify-between px-6 pb-4 flex-shrink-0">
              <Drawer.Title className="text-lg font-bold text-gray-900 dark:text-emerald-50">
                {editingWallet ? 'Edit Wallet' : 'Add New Wallet'}
              </Drawer.Title>
              <Drawer.Close asChild>
                <button
                  type="button"
                  aria-label="Close Wallet Drawer"
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-emerald-300 hover:bg-gray-100 dark:hover:bg-emerald-950/60"
                >
                  <AppIcon name="x" size={20} />
                </button>
              </Drawer.Close>
            </div>

            <form id="wallet-form" onSubmit={handleSubmit} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 pb-4 space-y-4">
              {error && <p className="text-red-500 text-sm">{error}</p>}
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200 mb-1">{t('wallet_name')}</label>
                <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required
                  placeholder="e.g. My bKash" className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-emerald-900/60 bg-gray-50 dark:bg-[#0d1c15] text-gray-900 dark:text-emerald-50 focus:outline-none focus:ring-2 focus:ring-emerald-400 text-sm" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200 mb-2">{t('type')}</label>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                  {WALLET_TYPES.map(wt => (
                    <button key={wt.value} type="button" onClick={() => handleTypeChange(wt.value)}
                      className={`flex flex-col items-center gap-1 p-2 rounded-xl border-2 transition text-xs font-medium ${form.type === wt.value ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-200 shadow-[0_0_14px_rgba(16,185,129,0.3)]' : 'border-gray-200 dark:border-emerald-900/50 text-gray-500 dark:text-emerald-200/70 hover:border-emerald-500/40'}`}>
                      <AppIcon name={resolveWalletIcon(wt.value)} size={21} style={{ color: wt.color }} />
                      {wt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-emerald-200 mb-1">Initial Balance</label>
                <input type="number" value={form.balance} onChange={e => setForm(f => ({ ...f, balance: e.target.value }))}
                  min="0" step="0.01" placeholder="0.00"
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-emerald-900/60 bg-gray-50 dark:bg-[#0d1c15] text-gray-900 dark:text-emerald-50 focus:outline-none focus:ring-2 focus:ring-emerald-400 text-sm" />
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
              <button type="submit" form="wallet-form" disabled={submitting}
                className="mm-neon-btn flex-1 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white text-sm font-semibold transition disabled:opacity-60">
                {submitting ? 'Saving...' : editingWallet ? 'Update' : t('add_wallet')}
              </button>
            </div>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>

      {/* Auto SMS Wallet Sync Tip */}
      <div className="mm-neon-card rounded-2xl p-4 bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200/80 dark:border-emerald-800/50 flex items-start gap-3">
        <span className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-500 dark:text-emerald-400 flex-shrink-0">
          <AppIcon name="smartphone" size={18} />
        </span>
        <div className="text-xs text-slate-600 dark:text-emerald-100/80 leading-relaxed">
          <p className="font-semibold text-emerald-700 dark:text-emerald-300 mb-0.5">
            bKash / Nagad / Rocket Auto-Sync Tip
          </p>
          <p>
            Name your wallet <strong>bKash</strong>, <strong>Nagad</strong>, or <strong>Rocket</strong>. Whenever a transaction SMS is forwarded via your personal Webhook (configure in <strong>Settings → Auto MFS / Bank SMS Sync</strong>) or linked when adding a transaction, this wallet's balance updates automatically!
          </p>
        </div>
      </div>

      {/* Transfer Between Wallets Drawer (Portal-based bottom sheet) */}
      <Drawer.Root
        open={showTransferModal}
        onOpenChange={(open) => {
          setShowTransferModal(open);
          if (!open) setError('');
        }}
        shouldScaleBackground={false}
      >
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
          <Drawer.Content
            aria-describedby={undefined}
            className="mm-neon-card mm-neon-cyan fixed bottom-0 left-0 right-0 z-50 mx-auto w-full max-w-md flex flex-col max-h-[90dvh] bg-white dark:bg-[#102119] rounded-t-3xl border-t sm:border-x border-slate-100 dark:border-cyan-500/35 shadow-2xl overflow-hidden outline-none"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))' }}
          >
            <div className="h-[3px] w-full flex-shrink-0 bg-gradient-to-r from-cyan-400 via-emerald-400 to-teal-400 shadow-[0_0_12px_rgba(34,211,238,0.65)]" />

            {/* Centered drag handle inside a ~48px hit target */}
            <div className="h-12 w-full flex items-center justify-center flex-shrink-0 cursor-grab active:cursor-grabbing">
              <Drawer.Handle className="!w-10 !h-1.5 !rounded-full !bg-slate-300 dark:!bg-emerald-700/70 !opacity-100 !m-0" />
            </div>

            <div className="flex items-center justify-between px-6 pb-4 flex-shrink-0">
              <Drawer.Title className="text-lg font-bold text-gray-900 dark:text-emerald-50 flex items-center gap-2">
                <AppIcon name="arrow-right-left" size={20} className="text-emerald-500 dark:text-cyan-400" /> Transfer Between Wallets
              </Drawer.Title>
              <Drawer.Close asChild>
                <button
                  type="button"
                  aria-label="Close Transfer Drawer"
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-emerald-300 hover:bg-gray-100 dark:hover:bg-emerald-950/60"
                >
                  <AppIcon name="x" size={20} />
                </button>
              </Drawer.Close>
            </div>

            <form id="wallet-transfer-form" onSubmit={handleTransfer} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 pb-4 space-y-4">
              {error && <p className="text-red-500 text-sm">{error}</p>}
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
            </form>

            {/* Footer pinned above bottom safe area */}
            <div className="flex gap-3 px-6 pt-3 pb-1 border-t border-slate-100 dark:border-emerald-900/40 flex-shrink-0 bg-white/95 dark:bg-[#102119]/95">
              <Drawer.Close asChild>
                <button type="button"
                  className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-slate-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-slate-700 transition">
                  {t('cancel')}
                </button>
              </Drawer.Close>
              <button type="submit" form="wallet-transfer-form" disabled={submitting}
                className="flex-1 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold transition disabled:opacity-60">
                {submitting ? 'Processing...' : t('transfer')}
              </button>
            </div>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    </div>
  );
}
