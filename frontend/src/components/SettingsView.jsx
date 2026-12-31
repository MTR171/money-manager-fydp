import React, { useState, useEffect, useRef } from 'react';
import AppIcon from './AppIcon';
import {
  authAPI, transactionsAPI, budgetsAPI, goalsAPI, billsAPI,
  walletsAPI, loansAPI, categoriesAPI, analyticsAPI, syncAPI,
  API_BASE_URL, clearUserHttpCaches
} from '../api/client';
import { enqueue, getQueue, clearQueue, isEffectivelyOffline, isHardOffline, isManualOffline, setManualOffline } from '../services/offlineSyncService';
import { markVaultReset, patchLocalVault, readVaultSync, scheduleVaultSnapshot, reconcileWithServerVault } from '../services/vaultService';
import { useNotifications } from '../context/NotificationContext';
import { useI18n } from '../i18n/I18nContext';

const CURRENCY_SYMBOLS = {
  BDT: '৳',
  USD: '$',
  EUR: '€',
  GBP: '£',
  PKR: '₨',
};

// ── Section wrapper ───────────────────────────────────────────────────────────
const Section = ({ icon, title, subtitle, children, iconBg = 'bg-emerald-50 dark:bg-emerald-950/60', iconColor = 'text-emerald-600 dark:text-emerald-400', neon = '' }) => (
  <div className={`mm-neon-card ${neon} bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-emerald-900/45 shadow-sm overflow-hidden`}>
    <div className="flex items-center gap-3 px-6 py-4 border-b border-gray-100 dark:border-emerald-900/45">
      <div className={`p-2 rounded-xl border border-transparent dark:border-emerald-500/20 ${iconBg}`}>
        <AppIcon name={icon} size={19} className={iconColor} />
      </div>
      <div>
        <h3 className="font-bold text-gray-800 dark:text-slate-100 text-sm">{title}</h3>
        {subtitle && <p className="text-xs text-gray-400 dark:text-slate-400 mt-0.5">{subtitle}</p>}
      </div>
    </div>
    <div className="p-6">{children}</div>
  </div>
);

// ── Field ─────────────────────────────────────────────────────────────────────
const Field = ({ label, hint, children }) => (
  <div>
    <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1.5">{label}</label>
    {children}
    {hint && <p className="text-xs text-gray-400 dark:text-slate-400 mt-1">{hint}</p>}
  </div>
);

// ── Toggle Row ────────────────────────────────────────────────────────────────
const ToggleRow = ({ title, description, checked, onChange }) => (
  <div className="flex items-center justify-between gap-4 py-3 border-b border-gray-100 dark:border-slate-700/60 last:border-b-0 last:pb-0 first:pt-0">
    <div>
      <p className="text-sm font-semibold text-gray-800 dark:text-slate-100">{title}</p>
      <p className="text-xs text-gray-400 dark:text-slate-400 mt-0.5">{description}</p>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
        checked ? 'bg-emerald-600' : 'bg-gray-200 dark:bg-slate-600'
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  </div>
);

// ── Toast ─────────────────────────────────────────────────────────────────────
const Toast = ({ msg, type }) => {
  if (!msg) return null;
  const ok = type === 'success';
  return (
    <div className={`fixed top-4 right-4 z-50 flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg text-sm font-semibold text-white animate-fade-in ${
      ok ? 'bg-green-500' : 'bg-red-500'
    }`}>
      {ok ? <AppIcon name="check-circle" size={16} /> : <AppIcon name="alert-circle" size={16} />}
      {msg}
    </div>
  );
};

// ════════════════════════════════════════════════════════════════════════════
// Main component
// ════════════════════════════════════════════════════════════════════════════
export default function SettingsView({ user, onUpdate, onForceSync, onDataReset }) {
  const notifCtx = useNotifications();
  const { lang, switchLang, t } = useI18n();

  // ── Profile form ──────────────────────────────────────────────────────────
  const [profile, setProfile] = useState({
    full_name:                (user && user.full_name)                || '',
    monthly_income:           (user && user.monthly_income)           || '',
    monthly_base_income_hint: (user && user.monthly_base_income_hint) || '',
    target_savings_goal:      (user && user.target_savings_goal)      || '',
    currency:                 (user && user.currency)                 || 'BDT',
  });
  const [profileLoading, setProfileLoading] = useState(false);

  // ── Password form ─────────────────────────────────────────────────────────
  const [pwd, setPwd] = useState({ email: (user && user.email) || '', new_password: '', confirm: '' });
  const [pwdLoading, setPwdLoading] = useState(false);

  // ── Alert Preferences ─────────────────────────────────────────────────────
  const [localAlertPrefs, setLocalAlertPrefs] = useState(() => {
    if (notifCtx && notifCtx.alertPrefs) return notifCtx.alertPrefs;
    try {
      const saved = JSON.parse(localStorage.getItem('mm_alert_prefs') || '{}');
      return {
        budgetAlerts:   saved.budgetAlerts   !== false,
        billReminders:  saved.billReminders  !== false,
        velocityAlerts: saved.velocityAlerts !== false,
      };
    } catch {
      return { budgetAlerts: true, billReminders: true, velocityAlerts: true };
    }
  });

  // ── Offline Sync & Data Management States ─────────────────────────────────
  const [queueCount, setQueueCount] = useState(() => getQueue().length);
  const [isOnlineState, setIsOnlineState] = useState(() => !isEffectivelyOffline());
  const [manualOfflineState, setManualOfflineState] = useState(() => isManualOffline());
  const [syncingNow, setSyncingNow] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const restoreInputRef = useRef(null);
  const [persistenceInfo, setPersistenceInfo] = useState(() => {
    const v = readVaultSync(user && user.email);
    return {
      database: v?.database || 'sqlite',
      mode: v?.persistence_mode || 'unknown',
    };
  });
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resettingData, setResettingData] = useState(false);

  // ── Auto MFS / Bank SMS Webhook States ────────────────────────────────────
  const [webhookToken, setWebhookToken] = useState('');
  const [showWebhookToken, setShowWebhookToken] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  const [testSmsSender, setTestSmsSender] = useState('bKash');
  const [testSmsText, setTestSmsText] = useState('bKash Payment Tk 450.00 to Foodpanda successful. Ref Lunch.');
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookResult, setWebhookResult] = useState(null);

  // ── Toast ─────────────────────────────────────────────────────────────────
  const [toast, setToast] = useState(null);
  const showToast = (msg, type = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  useEffect(() => {
    analyticsAPI.getSmsWebhookConfig()
      .then((res) => {
        if (res.data?.token) setWebhookToken(res.data.token);
      })
      .catch(() => {
        const v = readVaultSync(user && user.email);
        if (v?.user_profile?.sms_webhook_token) {
          setWebhookToken(v.user_profile.sms_webhook_token);
        }
      });
    syncAPI.getVault()
      .then((res) => {
        if (res?.data && !res._fromOfflineCache) {
          setPersistenceInfo({
            database: res.data.database || 'sqlite',
            mode: res.data.persistence_mode || 'local-sqlite',
          });
        }
      })
      .catch(() => {});
  }, [user]);

  const publicWebhookUrl = `${API_BASE_URL || window.location.origin}/api/analytics/sms-webhook`;
  const isLocalWebhook = publicWebhookUrl.includes('localhost') || publicWebhookUrl.includes('127.0.0.1');

  const handleCopyText = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} copied to clipboard!`);
    } catch {
      showToast('Copy failed — select and copy manually.', 'error');
    }
  };

  const handleRotateWebhookToken = async () => {
    if (!window.confirm('Generate a new Webhook Token? Old phone automation links will stop working until updated.')) return;
    setRotatingToken(true);
    try {
      const res = await analyticsAPI.rotateSmsWebhookToken();
      if (res.data?.token) {
        setWebhookToken(res.data.token);
        patchLocalVault(v => ({
          ...v,
          user_profile: { ...(v.user_profile || {}), sms_webhook_token: res.data.token },
        }));
        scheduleVaultSnapshot();
      }
      showToast('Webhook token regenerated!');
    } catch {
      showToast('Failed to rotate token.', 'error');
    } finally {
      setRotatingToken(false);
    }
  };

  const handleTestWebhook = async () => {
    if (!webhookToken || !testSmsText.trim()) return;
    setTestingWebhook(true);
    setWebhookResult(null);
    try {
      const res = await analyticsAPI.triggerSmsWebhook({
        token: webhookToken,
        sender: testSmsSender,
        text: testSmsText.trim(),
      });
      setWebhookResult(res.data);
      if (res.data?.imported_count > 0) {
        showToast(`Synced ${res.data.imported_count} transaction from SMS!`);
        scheduleVaultSnapshot({ markTransactionsAuthoritative: true });
        if (onForceSync) await onForceSync();
      } else {
        showToast(res.data?.message || 'SMS processed (no new transaction created).');
      }
    } catch (err) {
      showToast(err.response?.data?.detail || 'Webhook test failed.', 'error');
    } finally {
      setTestingWebhook(false);
    }
  };

  useEffect(() => {
    const syncState = () => {
      setQueueCount(getQueue().length);
      setIsOnlineState(!isEffectivelyOffline());
      setManualOfflineState(isManualOffline());
    };
    window.addEventListener('mm-sync-queue-change', syncState);
    window.addEventListener('mm-connectivity-change', syncState);
    window.addEventListener('online', syncState);
    window.addEventListener('offline', syncState);
    return () => {
      window.removeEventListener('mm-sync-queue-change', syncState);
      window.removeEventListener('mm-connectivity-change', syncState);
      window.removeEventListener('online', syncState);
      window.removeEventListener('offline', syncState);
    };
  }, []);

  useEffect(() => {
    if (user) {
      setProfile({
        full_name:                user.full_name                || '',
        monthly_income:           user.monthly_income           || '',
        monthly_base_income_hint: user.monthly_base_income_hint || '',
        target_savings_goal:      user.target_savings_goal      || '',
        currency:                 user.currency                 || 'BDT',
      });
      setPwd(prev => ({ ...prev, email: user.email || '' }));
    }
  }, [user]);

  useEffect(() => {
    if (notifCtx && notifCtx.alertPrefs) {
      setLocalAlertPrefs(notifCtx.alertPrefs);
    }
  }, [notifCtx]);

  const handleTogglePref = (key, val) => {
    const next = { ...localAlertPrefs, [key]: val };
    setLocalAlertPrefs(next);
    localStorage.setItem('mm_alert_prefs', JSON.stringify(next));
    if (notifCtx && notifCtx.updateAlertPrefs) {
      notifCtx.updateAlertPrefs({ [key]: val });
    }
    showToast('Alert preferences updated!');
  };

  // ── Save profile ──────────────────────────────────────────────────────────
  const handleProfileSave = async (e) => {
    e.preventDefault();
    setProfileLoading(true);
    const payload = {
      full_name:                profile.full_name,
      monthly_income:           parseFloat(profile.monthly_income)           || 0,
      monthly_base_income_hint: parseFloat(profile.monthly_base_income_hint) || 0,
      target_savings_goal:      parseFloat(profile.target_savings_goal)      || 0,
      currency:                 profile.currency,
    };
    const saveOffline = () => {
      enqueue({ entity: 'profile', op: 'UPDATE', payload });
      const merged = { ...(user || {}), ...payload };
      if (onUpdate) onUpdate(merged);
      localStorage.setItem('user', JSON.stringify(merged));
      patchLocalVault(v => ({ ...v, user_profile: { ...(v.user_profile || {}), ...payload } }));
      showToast('Profile saved locally — queued for cloud sync.');
    };

    if (isHardOffline()) {
      saveOffline();
      setProfileLoading(false);
      return;
    }

    try {
      const res = await authAPI.updateMe(payload);
      if (onUpdate) onUpdate(res.data);
      localStorage.setItem('user', JSON.stringify(res.data));
      patchLocalVault(v => ({ ...v, user_profile: { ...(v.user_profile || {}), ...payload } }));
      scheduleVaultSnapshot();
      showToast('Profile saved successfully!');
    } catch (err) {
      if (!err || !err.response || err.isOfflineError) {
        saveOffline();
      } else {
        const detail = err && err.response && err.response.data && err.response.data.detail;
        showToast(detail || 'Failed to save profile.', 'error');
      }
    } finally {
      setProfileLoading(false);
    }
  };

  // ── Change password ───────────────────────────────────────────────────────
  const handlePasswordReset = async (e) => {
    e.preventDefault();
    if (pwd.new_password !== pwd.confirm) {
      showToast('Passwords do not match.', 'error');
      return;
    }
    const pw = pwd.new_password || '';
    if (
      pw.length < 8 ||
      !/[A-Z]/.test(pw) ||
      !/[a-z]/.test(pw) ||
      !/[0-9]/.test(pw) ||
      !/[@$!%*?&#]/.test(pw)
    ) {
      showToast('Password needs 8+ chars with upper, lower, number & symbol (@$!%*?&#).', 'error');
      return;
    }
    setPwdLoading(true);
    try {
      await authAPI.forgotPassword({ email: pwd.email, new_password: pwd.new_password });
      setPwd(prev => ({ ...prev, new_password: '', confirm: '' }));
      showToast('Password updated successfully!');
    } catch (err) {
      const detail = err && err.response && err.response.data && err.response.data.detail;
      showToast(detail || 'Failed to update password.', 'error');
    } finally {
      setPwdLoading(false);
    }
  };

  // ── Toggle Offline Mode ───────────────────────────────────────────────────
  const handleToggleOfflineMode = () => {
    const nextOffline = !manualOfflineState;
    setManualOffline(nextOffline);
    setManualOfflineState(nextOffline);
    setIsOnlineState(!isEffectivelyOffline());
    if (nextOffline) {
      showToast('Offline Mode enabled — changes will be saved locally.');
    } else {
      showToast('Online Mode restored — syncing with cloud...');
      if (onForceSync) {
        onForceSync();
      }
    }
  };

  // ── Force Cloud Sync ──────────────────────────────────────────────────────
  const handleForceCloudSync = async () => {
    setSyncingNow(true);
    try {
      const pendingBefore = getQueue().length;
      if (isManualOffline()) {
        setManualOffline(false);
        setManualOfflineState(false);
      }
      if (onForceSync) {
        await onForceSync();
      }
      const pendingAfter = getQueue().length;
      setQueueCount(pendingAfter);
      setIsOnlineState(!isEffectivelyOffline());
      if (pendingAfter > 0 && isEffectivelyOffline()) {
        showToast(`Offline — ${pendingAfter} action(s) safely queued locally.`, 'error');
      } else if (pendingBefore > 0 && pendingAfter === 0) {
        showToast(`Synced ${pendingBefore} offline action(s) to cloud!`);
      } else {
        showToast('Cloud synchronization completed!');
      }
    } catch {
      showToast('Server unreachable — data remains safely queued locally.', 'error');
    } finally {
      setSyncingNow(false);
    }
  };

  // ── Export Full Backup (JSON) ─────────────────────────────────────────────
  const handleExportFullBackup = async () => {
    setExportingBackup(true);
    try {
      let vaultData = null;
      try {
        const vRes = await syncAPI.getVault();
        if (vRes?.data && !vRes._fromOfflineCache) {
          vaultData = vRes.data;
        }
      } catch {
        // fallback to local vault below
      }

      const localFallback = readVaultSync(user && user.email) || {};
      const src = vaultData || localFallback;

      const backupPayload = {
        app: 'Money Manager AI',
        backup_version: 2,
        version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.2.9',
        exported_at: new Date().toISOString(),
        user_profile: src.user_profile || {
          full_name: profile.full_name,
          email: (user && user.email) || '',
          currency: profile.currency,
          monthly_income: Number(profile.monthly_income || 0),
          target_savings_goal: Number(profile.target_savings_goal || 0),
          sms_webhook_token: webhookToken || null,
        },
        data: {
          transactions: src.transactions || [],
          wallets: src.wallets || [],
          wallet_transfers: src.wallet_transfers || [],
          loans: src.loans || [],
          bills: src.bills || [],
          goals: src.goals || [],
          category_budgets: src.category_budgets || [],
          budgets: src.category_budgets || [],
          custom_categories: src.custom_categories || [],
          offline_queue: getQueue(),
        },
      };

      const blob = new Blob([JSON.stringify(backupPayload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `money_manager_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Complete JSON backup (with Bills, Loans & Wallets) downloaded!');
    } catch {
      showToast('Failed to export backup.', 'error');
    } finally {
      setExportingBackup(false);
    }
  };

  // ── Restore Full Backup (JSON) ────────────────────────────────────────────
  const handleRestoreFullBackup = async (file) => {
    if (!file) return;
    setRestoringBackup(true);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw);
      const d = parsed?.data || parsed || {};
      const payload = {
        mode: 'replace_all',
        restore_transactions: Array.isArray(d.transactions),
        user_profile: parsed?.user_profile || null,
        custom_categories: Array.isArray(d.custom_categories) ? d.custom_categories : [],
        wallets: Array.isArray(d.wallets) ? d.wallets : [],
        wallet_transfers: Array.isArray(d.wallet_transfers) ? d.wallet_transfers : [],
        loans: Array.isArray(d.loans) ? d.loans : [],
        bills: Array.isArray(d.bills) ? d.bills : [],
        goals: Array.isArray(d.goals) ? d.goals : [],
        category_budgets: Array.isArray(d.category_budgets)
          ? d.category_budgets
          : (Array.isArray(d.budgets) ? d.budgets : []),
        transactions: Array.isArray(d.transactions) ? d.transactions : [],
      };
      const res = await syncAPI.restoreVault(payload);
      await reconcileWithServerVault(user);
      if (onForceSync) await onForceSync();
      window.dispatchEvent(new CustomEvent('mm-data-synced', { detail: { restored: true } }));
      const c = res?.data?.restored || {};
      showToast(
        `Restored ${c.bills || 0} bills, ${c.loans || 0} loans, ${c.wallets || 0} wallets, ${c.transactions || 0} transactions!`
      );
    } catch (err) {
      showToast(err?.response?.data?.detail || 'Invalid backup file or restore failed.', 'error');
    } finally {
      setRestoringBackup(false);
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  // ── Reset Account Data ────────────────────────────────────────────────────
  const handleConfirmResetData = async () => {
    setResettingData(true);
    try {
      const [budRes, goalRes, billRes, walRes, loanRes, catRes] = await Promise.allSettled([
        budgetsAPI.list(),
        goalsAPI.list(),
        billsAPI.list(),
        walletsAPI.list(),
        loansAPI.list(),
        categoriesAPI.list(),
      ]);

      const buds = (budRes.status === 'fulfilled' && budRes.value?.data) || [];
      const goals = (goalRes.status === 'fulfilled' && goalRes.value?.data) || [];
      const bills = (billRes.status === 'fulfilled' && billRes.value?.data) || [];
      const wallets = (walRes.status === 'fulfilled' && walRes.value?.data?.wallets) || [];
      const loans = (loanRes.status === 'fulfilled' && loanRes.value?.data?.loans) || [];
      const customCats = (catRes.status === 'fulfilled' && catRes.value?.data?.custom_categories) || [];

      await transactionsAPI.deleteAll().catch(() => {});
      await Promise.allSettled([
        ...buds.map(b => budgetsAPI.delete(b.id)),
        ...goals.map(g => goalsAPI.delete(g.id)),
        ...bills.map(bl => billsAPI.delete(bl.id)),
        ...wallets.map(w => walletsAPI.delete(w.id)),
        ...loans.map(l => loansAPI.delete(l.id)),
        ...customCats.map(c => categoriesAPI.delete(c.id)),
      ]);

      clearQueue();
      markVaultReset();
      clearUserHttpCaches();
      setQueueCount(0);
      setShowResetModal(false);
      setResetConfirmText('');
      if (onDataReset) onDataReset();
      showToast('All account data has been reset!');
    } catch {
      showToast('Error while resetting account data.', 'error');
    } finally {
      setResettingData(false);
    }
  };

  const activeCurrencySymbol = CURRENCY_SYMBOLS[profile.currency] || '৳';
  const inputCls = 'w-full px-4 py-2.5 border border-gray-200 dark:border-slate-600 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-shadow dark:bg-slate-900 dark:text-slate-100';
  const currencies = ['BDT', 'USD', 'EUR', 'GBP', 'PKR'];

  return (
    <>
      <Toast msg={toast && toast.msg} type={toast && toast.type} />

      {/* Page header */}
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-800 dark:text-slate-100">Settings</h1>
        <p className="text-sm text-gray-400 dark:text-slate-400 mt-0.5">
          Manage your profile, financial preferences, smart alert rules, and data backups.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">

        {/* ── Left Column: Avatar Card & Offline Sync Status Widget ───────── */}
        <div className="lg:col-span-1 space-y-6">
          <div className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 shadow-sm p-6 text-center relative overflow-hidden">
            <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(34,211,238,0.5)]" />
            <div className="w-20 h-20 rounded-full bg-gradient-to-br from-emerald-600 via-teal-500 to-amber-400 flex items-center justify-center mx-auto mb-4 shadow-md">
              <span className="text-white text-3xl font-bold">
                {((user && user.full_name && user.full_name[0]) || 'U').toUpperCase()}
              </span>
            </div>
            <p className="font-bold text-gray-800 dark:text-slate-100">{(user && user.full_name) || 'User'}</p>
            <p className="text-xs text-gray-400 dark:text-slate-400 mt-0.5 truncate">{user && user.email}</p>

            <div className="mt-4 pt-4 border-t border-gray-100 dark:border-slate-700 text-left space-y-2">
              {[
                { label: 'Currency',     value: `${activeCurrencySymbol} (${profile.currency})` },
                { label: 'Income',       value: profile.monthly_income ? `${activeCurrencySymbol}${Number(profile.monthly_income).toLocaleString()}` : '—' },
                { label: 'Savings Goal', value: profile.target_savings_goal ? `${activeCurrencySymbol}${Number(profile.target_savings_goal).toLocaleString()}` : '—' },
              ].map(row => (
                <div key={row.label} className="flex justify-between text-xs">
                  <span className="text-gray-400 dark:text-slate-400">{row.label}</span>
                  <span className="font-medium text-gray-700 dark:text-slate-200">{row.value}</span>
                </div>
              ))}
            </div>

            <div className="mt-4 pt-3 border-t border-gray-100 dark:border-slate-700 flex items-center justify-center gap-1.5 text-xs text-green-600 dark:text-emerald-400">
              <AppIcon name="shield-check" size={14} />
              <span>JWT secured account</span>
            </div>
          </div>

          {/* ── Offline Sync Status Widget ─────────────────────────────────── */}
          <div className="mm-neon-card bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 shadow-sm p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2.5">
                <div className={`p-2 rounded-xl ${
                  isOnlineState
                    ? 'bg-emerald-50 dark:bg-emerald-950/60'
                    : 'bg-amber-50 dark:bg-amber-950/60'
                }`}>
                  <AppIcon name="cloud" size={18} className={isOnlineState ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'} />
                </div>
                <div>
                  <h3 className="font-bold text-gray-800 dark:text-slate-100 text-sm">Offline Sync Status</h3>
                  <p className="text-[11px] text-gray-400 dark:text-slate-400">Local cache &amp; cloud queue</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleToggleOfflineMode}
                title="Click to toggle Offline / Online mode"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer transition-all ${
                  isOnlineState
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100'
                    : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${isOnlineState ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
                {isOnlineState ? 'Online' : 'Offline'}
              </button>
            </div>

            <div className="bg-slate-50 dark:bg-slate-900/60 rounded-xl p-3 border border-slate-100 dark:border-slate-700 mb-2.5 flex items-center justify-between">
              <span className="text-xs text-gray-500 dark:text-slate-400">Offline Queue:</span>
              <span className={`text-xs font-bold ${
                queueCount > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-gray-800 dark:text-slate-100'
              }`}>
                {queueCount} pending action{queueCount === 1 ? '' : 's'}
              </span>
            </div>

            <div className="bg-slate-50 dark:bg-slate-900/60 rounded-xl px-3 py-2.5 border border-slate-100 dark:border-slate-700 mb-3 flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-gray-700 dark:text-slate-200">Work Offline Mode</p>
                <p className="text-[10px] text-gray-400 dark:text-slate-400">Queue changes locally without internet</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!isOnlineState}
                onClick={handleToggleOfflineMode}
                className={`relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  !isOnlineState ? 'bg-amber-500' : 'bg-gray-200 dark:bg-slate-600'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                    !isOnlineState ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <button
              type="button"
              onClick={handleForceCloudSync}
              disabled={syncingNow}
              className={`w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 ${
                queueCount > 0
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-700 hover:bg-emerald-50 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 hover:text-emerald-600'
              }`}
            >
              <AppIcon name="refresh-cw" size={14} className={syncingNow ? 'animate-spin' : ''} />
              {syncingNow
                ? 'Syncing with Cloud…'
                : queueCount > 0
                  ? `Force Cloud Sync (${queueCount} pending)`
                  : 'Force Cloud Sync'}
            </button>
          </div>
        </div>

        {/* ── Right Column: Settings Sections ────────────────────────────── */}
        <div className="lg:col-span-2 space-y-6">

          {/* 1. Profile & Financial Preferences */}
          <Section
            icon="user"
            title="Profile & Financial Preferences"
            subtitle="Changes apply to dashboard calculations and AI recommendations."
          >
            <form onSubmit={handleProfileSave} className="space-y-4">
              <Field label="Full Name">
                <input
                  type="text"
                  className={inputCls}
                  value={profile.full_name}
                  onChange={e => setProfile(p => ({ ...p, full_name: e.target.value }))}
                  placeholder="e.g. Rahim Khan"
                />
              </Field>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field
                  label={`Monthly Income (${activeCurrencySymbol})`}
                  hint="Used by the AI to compute savings rate and budget targets."
                >
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-500 dark:text-slate-400 text-sm font-bold select-none">
                      {activeCurrencySymbol}
                    </span>
                    <input
                      type="number" min="0" step="1"
                      className={`${inputCls} pl-9`}
                      value={profile.monthly_income}
                      onChange={e => setProfile(p => ({ ...p, monthly_income: e.target.value }))}
                      placeholder="e.g. 50000"
                    />
                  </div>
                </Field>

                <Field
                  label={`Savings Goal (${activeCurrencySymbol})`}
                  hint="Track progress toward a monthly savings target."
                >
                  <div className="relative">
                    <AppIcon name="target" size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                    <input
                      type="number" min="0" step="1"
                      className={`${inputCls} pl-9`}
                      value={profile.target_savings_goal}
                      onChange={e => setProfile(p => ({ ...p, target_savings_goal: e.target.value }))}
                      placeholder="e.g. 10000"
                    />
                  </div>
                </Field>
              </div>

              <Field
                label={`Monthly Allowance / Base Income Hint (${activeCurrencySymbol})`}
                hint="Optional. Keeps adaptive student budgets grounded without counting semester/edu fees."
              >
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-500 dark:text-slate-400 text-sm font-bold select-none">
                    {activeCurrencySymbol}
                  </span>
                  <input
                    type="number" min="0" step="100"
                    className={`${inputCls} pl-9`}
                    value={profile.monthly_base_income_hint}
                    onChange={e => setProfile(p => ({ ...p, monthly_base_income_hint: e.target.value }))}
                    placeholder="e.g. 15000 (optional)"
                  />
                </div>
              </Field>

              <Field label="Preferred Currency" hint="Dynamically updates currency icons and formatting across the entire app.">
                <div className="relative">
                  <AppIcon name="globe" size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <select
                    className={`${inputCls} pl-9 bg-white dark:bg-slate-900`}
                    value={profile.currency}
                    onChange={e => setProfile(p => ({ ...p, currency: e.target.value }))}
                  >
                    {currencies.map(c => (
                      <option key={c} value={c}>
                        {c === 'BDT' ? '৳ BDT — Bangladeshi Taka' :
                         c === 'USD' ? '$ USD — US Dollar' :
                         c === 'EUR' ? '€ EUR — Euro' :
                         c === 'GBP' ? '£ GBP — British Pound' :
                         '₨ PKR — Pakistani Rupee'}
                      </option>
                    ))}
                  </select>
                </div>
              </Field>

              <Field label={`${t('language')} (App Interface)`} hint="Switch UI labels between English and বাংলা instantly.">
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { code: 'en', label: '🇬🇧 English' },
                    { code: 'bn', label: '🇧🇩 বাংলা (Bangla)' },
                  ].map((item) => (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => { switchLang(item.code); showToast(`Language changed to ${item.label}`); }}
                      className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition-all ${
                        lang === item.code
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-500 text-emerald-700 dark:text-emerald-300'
                          : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700 text-gray-600 dark:text-slate-300 hover:bg-gray-50'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </Field>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={profileLoading}
                  className="flex items-center gap-2 px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 text-white text-sm font-semibold rounded-xl transition-all"
                >
                  {profileLoading
                    ? <><AppIcon name="refresh-cw" size={15} className="animate-spin" /> Saving…</>
                    : 'Save Profile'}
                </button>
              </div>
            </form>
          </Section>

          {/* 2. Notification & Alert Preferences */}
          <Section
            icon="bell"
            title="Alert Preferences"
            subtitle="Customize which smart financial triggers appear in your Notification Center and toast pop-ups."
            iconBg="bg-amber-50 dark:bg-amber-950/50"
            iconColor="text-amber-500 dark:text-amber-400"
          >
            <div className="space-y-1">
              <ToggleRow
                title="Budget 80% / 100% Threshold Alerts"
                description="Trigger warnings when a category reaches 80% of its monthly budget and critical alerts at 100%."
                checked={localAlertPrefs.budgetAlerts}
                onChange={(val) => handleTogglePref('budgetAlerts', val)}
              />
              <ToggleRow
                title="Upcoming Bill Reminders (3-Day Alert)"
                description="Receive reminders for unpaid bills due within the next 3 days and overdue bill warnings."
                checked={localAlertPrefs.billReminders}
                onChange={(val) => handleTogglePref('billReminders', val)}
              />
              <ToggleRow
                title="AI High Spending Velocity Warnings"
                description="Notify when AI spending velocity predicts a month-end budget deficit against your income."
                checked={localAlertPrefs.velocityAlerts}
                onChange={(val) => handleTogglePref('velocityAlerts', val)}
              />
            </div>
          </Section>

          {/* 3. Data Management & Privacy */}
          <Section
            icon="database"
            title="Data Management & Cloud Persistence"
            subtitle="Auto-Vault protection, full JSON export/restore across updates, and account reset."
            iconBg="bg-emerald-50 dark:bg-emerald-950/60"
            iconColor="text-emerald-600 dark:text-emerald-400"
          >
            <div className="space-y-4">
              {/* Persistence Mode Status Banner */}
              <div className={`p-4 rounded-xl border text-xs ${
                persistenceInfo.mode === 'postgresql' || persistenceInfo.mode === 'persistent-disk-sqlite'
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                  : 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/70 text-amber-800 dark:text-amber-200'
              }`}>
                <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
                  <span className="font-bold flex items-center gap-1.5">
                    <AppIcon name="shield-check" size={15} />
                    {persistenceInfo.mode === 'postgresql'
                      ? 'Cloud PostgreSQL Active (Permanent Server Storage)'
                      : persistenceInfo.mode === 'persistent-disk-sqlite'
                      ? 'Persistent Disk SQLite Active'
                      : 'Auto-Vault Recovery Shield Active (Bills, Loans, Wallets & Budgets Protected)'}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white/70 dark:bg-slate-900/60 font-mono text-[10px]">
                    {persistenceInfo.database}
                  </span>
                </div>
                <p className="opacity-90 leading-relaxed">
                  {persistenceInfo.mode === 'postgresql'
                    ? 'Your data is stored permanently in PostgreSQL across all updates and devices.'
                    : 'Your browser & IndexedDB keep a synced Vault snapshot of all Bills, Loans, Wallets, Budgets, Goals, Custom Categories & Transactions and automatically restore them if a cloud container restarts. For multi-device permanent storage, attach a free PostgreSQL DATABASE_URL in Render Environment Variables.'}
                </p>
              </div>

              {/* Export & Restore Backup Row */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700">
                <div>
                  <p className="text-sm font-semibold text-gray-800 dark:text-slate-100">Full JSON Backup &amp; Restore</p>
                  <p className="text-xs text-gray-400 dark:text-slate-400 mt-0.5">
                    Includes Transactions, Wallets, Loans, Bills, Budgets, Goals &amp; Custom Categories.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportFullBackup}
                    disabled={exportingBackup}
                    className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap"
                  >
                    <AppIcon name="download" size={15} />
                    {exportingBackup ? 'Preparing…' : 'Export Backup'}
                  </button>
                  <label className="cursor-pointer flex items-center justify-center gap-1.5 px-3.5 py-2.5 bg-white dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-slate-700 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap">
                    <AppIcon name="upload" size={15} />
                    {restoringBackup ? 'Restoring…' : 'Restore Backup'}
                    <input
                      ref={restoreInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      disabled={restoringBackup}
                      onChange={e => handleRestoreFullBackup(e.target.files && e.target.files[0])}
                    />
                  </label>
                </div>
              </div>

              {/* Danger Zone */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-red-50/60 dark:bg-red-950/25 border border-red-200 dark:border-red-800/70">
                <div>
                  <div className="flex items-center gap-1.5">
                    <AppIcon name="alert-triangle" size={15} className="text-red-600 dark:text-red-400" />
                    <p className="text-sm font-bold text-red-700 dark:text-red-300">Danger Zone — Reset Account Data</p>
                  </div>
                  <p className="text-xs text-red-600/80 dark:text-red-400/80 mt-0.5">
                    Permanently wipe all transactions, wallets, loans, budgets, goals, and bills to start fresh.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => { setResetConfirmText(''); setShowResetModal(true); }}
                  className="flex items-center justify-center gap-1.5 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap"
                >
                  <AppIcon name="trash-2" size={15} /> Reset Account Data
                </button>
              </div>
            </div>
          </Section>

          {/* 4. Auto bKash / Nagad / Rocket SMS Sync (Webhook) */}
          <Section
            icon="smartphone"
            title="Auto bKash / Nagad / Rocket SMS Sync"
            subtitle="Connect Android (MacroDroid / SMS Forwarder) or iOS Shortcuts so incoming MFS & Bank SMS auto-save transactions and update matching Wallets."
            iconBg="bg-emerald-50 dark:bg-emerald-950/60"
            iconColor="text-emerald-600 dark:text-emerald-400"
          >
            <div className="space-y-4">
              {isLocalWebhook && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
                  <strong>Phone Tip:</strong> You are viewing localhost. On your phone automation app, replace <code>localhost</code> with your deployed backend URL (e.g. <code>https://money-manager-fydp.onrender.com/api/analytics/sms-webhook</code>) so your phone can reach it over mobile data.
                </div>
              )}

              {/* Webhook Endpoint URL */}
              <div>
                <label className="block text-xs font-semibold text-gray-600 dark:text-slate-300 mb-1.5">Personal Webhook POST URL</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    readOnly
                    value={publicWebhookUrl}
                    className={`${inputCls} font-mono text-xs bg-slate-50 dark:bg-slate-900`}
                  />
                  <button
                    type="button"
                    onClick={() => handleCopyText(publicWebhookUrl, 'Webhook URL')}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 text-xs font-semibold whitespace-nowrap"
                  >
                    <AppIcon name="copy" size={14} /> Copy URL
                  </button>
                </div>
              </div>

              {/* Secret Token */}
              <div>
                <label className="block text-xs font-semibold text-gray-600 dark:text-slate-300 mb-1.5">Secret Webhook Token</label>
                <div className="flex flex-wrap gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <AppIcon name="key-round" size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                    <input
                      type={showWebhookToken ? 'text' : 'password'}
                      readOnly
                      value={webhookToken || 'Loading...'}
                      className={`${inputCls} pl-9 pr-10 font-mono text-xs bg-slate-50 dark:bg-slate-900`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowWebhookToken(s => !s)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                      title={showWebhookToken ? 'Hide token' : 'Show token'}
                    >
                      <AppIcon name={showWebhookToken ? 'eye-off' : 'eye'} size={15} />
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={!webhookToken}
                    onClick={() => handleCopyText(webhookToken, 'Webhook Token')}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 text-xs font-semibold disabled:opacity-50"
                  >
                    <AppIcon name="copy" size={14} /> Copy Token
                  </button>
                  <button
                    type="button"
                    disabled={rotatingToken}
                    onClick={handleRotateWebhookToken}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200 text-xs font-semibold disabled:opacity-50"
                  >
                    <AppIcon name="refresh-cw" size={14} className={rotatingToken ? 'animate-spin' : ''} /> Rotate
                  </button>
                </div>
              </div>

              {/* Phone Automation Setup Guide */}
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 space-y-2.5 text-xs">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <p className="font-bold text-gray-800 dark:text-slate-100">Android Setup (MacroDroid / SMS Forwarder — Free):</p>
                  <button
                    type="button"
                    disabled={!webhookToken}
                    onClick={() =>
                      handleCopyText(
                        JSON.stringify({ token: webhookToken, sender: '[sms_number]', text: '[sms_body]' }, null, 2),
                        'JSON Payload'
                      )
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
                  >
                    <AppIcon name="copy" size={13} /> Copy JSON Template
                  </button>
                </div>
                <ol className="list-decimal list-inside space-y-1 text-gray-600 dark:text-slate-300">
                  <li>Install <strong>MacroDroid</strong> or <strong>SMS Forwarder</strong> on Android.</li>
                  <li>Set Trigger: <strong>SMS Received</strong> from <code>bKash</code>, <code>Nagad</code>, <code>16216</code> (Rocket), or your Bank.</li>
                  <li>Set Action: <strong>HTTP POST</strong> to your Webhook URL above with header <code>Content-Type: application/json</code> and body:</li>
                </ol>
                <pre className="p-2.5 rounded-lg bg-slate-900 text-emerald-300 font-mono text-[11px] overflow-x-auto">
{`{"token": "${webhookToken ? webhookToken.slice(0, 8) + '...' : 'YOUR_TOKEN'}", "sender": "[sms_number]", "text": "[sms_body]"}`}
                </pre>
                <p className="text-[11px] text-gray-400 dark:text-slate-400">
                  Name a Wallet <strong>bKash</strong>, <strong>Nagad</strong>, or <strong>Rocket</strong> in Wallets to auto-deduct or credit its balance on every incoming SMS!
                </p>
              </div>

              {/* Built-in Live Simulator / Tester */}
              <div className="p-4 rounded-xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-3">
                <p className="text-xs font-bold text-emerald-800 dark:text-emerald-300">Live SMS Auto-Sync Tester</p>
                <div className="flex flex-wrap gap-2">
                  {[
                    { sender: 'bKash',  text: 'bKash Payment Tk 450.00 to Foodpanda successful. Ref Lunch.' },
                    { sender: 'Nagad',  text: 'Nagad Money Received. Amount: Tk 2,000.00 from 01811000000.' },
                    { sender: 'Rocket', text: 'DBBL Rocket Cash-Out Tk 500.00 from 01700000000. Bal Tk 390.72.' },
                  ].map((preset) => (
                    <button
                      key={preset.sender}
                      type="button"
                      onClick={() => { setTestSmsSender(preset.sender); setTestSmsText(preset.text); }}
                      className="text-[11px] px-2.5 py-1 rounded-full bg-white dark:bg-slate-800 border border-emerald-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 hover:border-emerald-500 transition-colors"
                    >
                      Sample {preset.sender}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={testSmsText}
                  onChange={e => setTestSmsText(e.target.value)}
                  className={`${inputCls} text-xs bg-white dark:bg-slate-900`}
                  placeholder="Paste a bKash, Nagad, or Rocket SMS to simulate auto-sync..."
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-gray-500 dark:text-slate-400">
                    Sender: <strong>{testSmsSender}</strong>
                  </span>
                  <button
                    type="button"
                    disabled={testingWebhook || !webhookToken || !testSmsText.trim()}
                    onClick={handleTestWebhook}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                  >
                    <AppIcon name="send" size={14} />
                    {testingWebhook ? 'Syncing SMS...' : 'Test Auto-Sync Now'}
                  </button>
                </div>
                {webhookResult && (
                  <div className="p-2.5 rounded-lg bg-white dark:bg-slate-800 border border-emerald-200 dark:border-emerald-800 text-xs text-gray-700 dark:text-slate-200">
                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">Status: {webhookResult.status}</span>
                    {webhookResult.reason ? ` — ${webhookResult.reason}.` : ` — Imported ${webhookResult.imported_count || 0} transaction(s).`}
                    {webhookResult.matched_wallets?.length > 0 && (
                      <span className="ml-1">
                        Updated wallet: <strong>{webhookResult.matched_wallets.map(w => `${w.name} (${w.new_balance})`).join(', ')}</strong>
                      </span>
                    )}
                    {!webhookResult.matched_wallets?.length && webhookResult.matched_wallet && (
                      <span className="ml-1">
                        Wallet: <strong>{webhookResult.matched_wallet}</strong>
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </Section>

          {/* 5. Account Security */}
          <Section
            icon="lock"
            title="Account Security"
            subtitle="Change your login password. You'll need your registered email address."
            iconBg="bg-orange-50 dark:bg-orange-950/60"
            iconColor="text-orange-600 dark:text-orange-400"
          >
            <form onSubmit={handlePasswordReset} className="space-y-4">
              <Field label="Email Address">
                <div className="relative">
                  <AppIcon name="mail" size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="email"
                    readOnly
                    className={`${inputCls} pl-9 bg-gray-50 cursor-not-allowed text-gray-500`}
                    value={pwd.email}
                  />
                </div>
              </Field>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="New Password" hint="Min 8 chars with uppercase, lowercase, number &amp; symbol (@$!%*?&amp;#).">
                  <input
                    type="password"
                    className={inputCls}
                    value={pwd.new_password}
                    onChange={e => setPwd(p => ({ ...p, new_password: e.target.value }))}
                    placeholder="••••••••"
                    minLength={8}
                    required
                  />
                </Field>

                <Field label="Confirm New Password">
                  <input
                    type="password"
                    className={`${inputCls} ${
                      pwd.confirm && pwd.confirm !== pwd.new_password
                        ? 'border-red-300 focus:ring-red-400'
                        : ''
                    }`}
                    value={pwd.confirm}
                    onChange={e => setPwd(p => ({ ...p, confirm: e.target.value }))}
                    placeholder="••••••••"
                  />
                  {pwd.confirm && pwd.confirm !== pwd.new_password && (
                    <p className="text-red-500 text-xs mt-1">Passwords don't match</p>
                  )}
                </Field>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={pwdLoading || (pwd.confirm && pwd.confirm !== pwd.new_password)}
                  className="flex items-center gap-2 px-6 py-2.5 bg-orange-500 hover:bg-orange-600 disabled:bg-gray-300 text-white text-sm font-semibold rounded-xl transition-all"
                >
                  {pwdLoading
                    ? <><AppIcon name="refresh-cw" size={15} className="animate-spin" /> Updating…</>
                    : 'Update Password'}
                </button>
              </div>
            </form>
          </Section>

          {/* App info */}
          <div className="bg-gradient-to-r from-emerald-50 via-teal-50/70 to-amber-50/60 dark:from-[#102119] dark:to-[#172e23] rounded-2xl border border-emerald-200/80 dark:border-emerald-800/50 px-6 py-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <img
                src="/logo.png"
                alt="Money Manager AI"
                className="w-10 h-10 rounded-xl object-cover ring-1 ring-emerald-500/30 dark:ring-amber-400/30 flex-shrink-0"
              />
              <div>
                <p className="text-sm font-semibold text-gray-700 dark:text-slate-100">Money Manager AI</p>
                <p className="text-xs text-gray-400 dark:text-slate-400 mt-0.5">
                  FYDP · FastAPI + React + ML · v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.2.9'} • Stable
                  {typeof __BUILD_DATE__ !== 'undefined' ? ` (${__BUILD_DATE__})` : ''}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 px-3 py-1.5 rounded-full font-medium">
              <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              All systems operational
            </div>
          </div>
        </div>
      </div>

      {/* ── Strict Confirmation Modal for Reset Account Data ─────────────── */}
      {showResetModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={() => setShowResetModal(false)}>
          <div
            className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-md border border-red-200 dark:border-red-800/70 p-6"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-red-100 dark:bg-red-950/70 rounded-xl">
                  <AppIcon name="alert-triangle" size={20} className="text-red-600 dark:text-red-400" />
                </div>
                <h3 className="text-base font-bold text-gray-800 dark:text-slate-100">Reset Account Data?</h3>
              </div>
              <button onClick={() => setShowResetModal(false)} className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg">
                <AppIcon name="x" size={18} className="text-gray-400" />
              </button>
            </div>

            <p className="text-xs text-gray-600 dark:text-slate-300 leading-relaxed mb-4">
              This action will permanently delete all your <strong>transactions, budgets, saving goals, and recurring bills</strong>. Your account login and profile settings will be preserved.
            </p>

            <div className="mb-5">
              <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1.5">
                Type <span className="font-mono text-red-600 dark:text-red-400">RESET</span> to confirm:
              </label>
              <input
                type="text"
                value={resetConfirmText}
                onChange={e => setResetConfirmText(e.target.value)}
                placeholder="Type RESET"
                className={inputCls}
              />
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setShowResetModal(false)}
                className="flex-1 py-2.5 border border-gray-200 dark:border-slate-600 rounded-xl text-xs font-semibold text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resetConfirmText.trim().toUpperCase() !== 'RESET' || resettingData}
                onClick={handleConfirmResetData}
                className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 disabled:bg-gray-300 dark:disabled:bg-slate-700 disabled:cursor-not-allowed text-white rounded-xl text-xs font-semibold transition-colors"
              >
                {resettingData ? 'Wiping Data…' : 'Wipe All Data'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
