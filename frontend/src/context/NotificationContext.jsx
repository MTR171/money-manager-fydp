import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  AlertTriangle,
  AlertCircle,
  Info,
  CheckCheck,
  CheckCircle2,
  Trash2,
  X,
  ArrowUpRight,
  Calendar,
  Wallet,
  Flame,
  Cloud,
  Sparkles,
} from 'lucide-react';
import { budgetsAPI, billsAPI } from '../api/client';
import { useI18n } from '../i18n/I18nContext';

const NotificationContext = createContext(null);

const CURRENCY_SYMBOLS = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' };

const fmtAmt = (val, currency) => {
  const sym = CURRENCY_SYMBOLS[currency] || '৳';
  const n = Number(val || 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}${sym}${Math.abs(n).toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(n) % 1 !== 0 ? 2 : 0,
  })}`;
};

const fmtCompactK = (val, currency) => {
  const sym = CURRENCY_SYMBOLS[currency] || '৳';
  const n = Math.abs(Number(val || 0));
  if (n >= 1000) return `${sym}${(n / 1000).toFixed(1)}k`;
  return `${sym}${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
};

const safeReadArray = (key) => {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const safeWriteArray = (key, arr) => {
  try {
    localStorage.setItem(key, JSON.stringify(arr));
  } catch {
    // Ignore storage quota / iOS Safari private mode errors
  }
};

const formatExpectedCycle = (w) => {
  if (!w?.expected_date) return '';
  const d = new Date(`${w.expected_date}T00:00:00`);
  const monYr = !Number.isNaN(d.getTime())
    ? d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
    : w.expected_date;
  if (w.source === 'manual' || Number(w.days_until) <= 1) {
    return `Expected ${monYr}`;
  }
  return `in ${w.days_until}d · ${monYr}`;
};

export function NotificationProvider({
  children,
  user,
  dashboardData,
  recommendations,
  insightsSummary = null,
  adaptivePlan = null,
  dashboardScope = 'core',
  earmarkedInAmount = 0,
  earmarkedOutAmount = 0,
  transactions,
  isOnline,
  syncStatus,
  onNavigate,
}) {
  const currency = (user && user.currency) || 'BDT';
  const userScope = String(user?.id || user?.email || 'anon').trim().toLowerCase();
  const readKey = `mm_notif_read_ids_v2:${userScope}`;
  const dismissedKey = `mm_notif_dismissed_ids_v2:${userScope}`;

  const [budgetsStatus, setBudgetsStatus] = useState([]);
  const [billsList, setBillsList] = useState([]);
  const [customEvents, setCustomEvents] = useState([]);
  const [toasts, setToasts] = useState([]);

  const [readIds, setReadIds] = useState(() => safeReadArray(readKey));
  const [dismissedIds, setDismissedIds] = useState(() => safeReadArray(dismissedKey));

  useEffect(() => {
    setReadIds(safeReadArray(readKey));
    setDismissedIds(safeReadArray(dismissedKey));
  }, [readKey, dismissedKey]);

  const [alertPrefs, setAlertPrefs] = useState(() => {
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

  const updateAlertPrefs = useCallback((patch) => {
    setAlertPrefs(prev => {
      const next = { ...prev, ...patch };
      try { localStorage.setItem('mm_alert_prefs', JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  const toastedRuleIdsRef = useRef(new Set());
  const initialLoadDoneRef = useRef(false);
  const prevOnlineRef = useRef(isOnline);
  const prevSyncRef = useRef(syncStatus);

  const dismissToast = useCallback((id) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const pushToast = useCallback((message, severityOrType = 'info', title = '') => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const normalizedSeverity =
      severityOrType === 'error' || severityOrType === 'critical'
        ? 'critical'
        : severityOrType === 'warning'
        ? 'warning'
        : severityOrType === 'success'
        ? 'success'
        : 'info';

    const newToast = {
      id,
      title: title || (
        normalizedSeverity === 'critical' ? 'Critical Alert' :
        normalizedSeverity === 'warning'  ? 'Warning' :
        normalizedSeverity === 'success'  ? 'Success' : 'Notification'
      ),
      message,
      severity: normalizedSeverity,
      createdAt: new Date().toISOString(),
    };

    setToasts(prev => [newToast, ...prev].slice(0, 4));
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 4500);
  }, []);

  const refreshAlerts = useCallback(async () => {
    if (!user || !navigator.onLine) return;
    const now = new Date();
    try {
      const [bRes, billsRes] = await Promise.allSettled([
        budgetsAPI.status(now.getMonth() + 1, now.getFullYear()),
        billsAPI.list(),
      ]);
      if (bRes.status === 'fulfilled' && bRes.value && Array.isArray(bRes.value.data)) {
        setBudgetsStatus(bRes.value.data);
      }
      if (billsRes.status === 'fulfilled' && billsRes.value && Array.isArray(billsRes.value.data)) {
        setBillsList(billsRes.value.data);
      }
    } catch {
      // ignore offline/network errors
    }
  }, [user]);

  useEffect(() => {
    refreshAlerts();
  }, [refreshAlerts, transactions, dashboardData]);

  useEffect(() => {
    if (prevOnlineRef.current !== isOnline) {
      prevOnlineRef.current = isOnline;
      const evtId = `sys_online_${Date.now()}`;
      if (!isOnline) {
        setCustomEvents(prev => [
          {
            id: evtId,
            severity: 'warning',
            category: 'System',
            title: 'Offline Mode Active',
            message: 'Network disconnected. New changes are queued locally in offline storage.',
            timestamp: new Date().toISOString(),
          },
          ...prev,
        ].slice(0, 15));
        pushToast('Working offline — changes saved locally', 'warning', 'Offline Mode');
      } else {
        setCustomEvents(prev => [
          {
            id: evtId,
            severity: 'info',
            category: 'System',
            title: 'Connection Restored',
            message: 'Back online. Synchronizing local changes with the cloud.',
            timestamp: new Date().toISOString(),
          },
          ...prev,
        ].slice(0, 15));
      }
    }
  }, [isOnline, pushToast]);

  useEffect(() => {
    if (prevSyncRef.current !== syncStatus && syncStatus === 'synced') {
      const evtId = `sys_sync_${Date.now()}`;
      setCustomEvents(prev => [
        {
          id: evtId,
          severity: 'info',
          category: 'System',
          title: 'Cloud Sync Complete',
          message: 'All locally queued transactions have been synced to the cloud.',
          timestamp: new Date().toISOString(),
        },
        ...prev,
      ].slice(0, 15));
      pushToast('All pending offline changes synced to cloud!', 'success', 'Synced to Cloud');
    }
    prevSyncRef.current = syncStatus;
  }, [syncStatus, pushToast]);

  // Evaluate honest, real, deduplicated alerts across Critical / Warning / Info
  const evaluatedAlerts = React.useMemo(() => {
    const list = [];
    const now = new Date();
    const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const isColdStart = Boolean(insightsSummary?.cold_start);
    const hasAnyTx = Array.isArray(transactions) ? transactions.length > 0 : Boolean(dashboardData?.current_month?.total_income || dashboardData?.current_month?.total_expense);

    // ── 1. Budget Alerts (Warning 80–99%, Critical >= 100%) ──────────────────
    if (alertPrefs.budgetAlerts !== false) {
      budgetsStatus.forEach(item => {
        const limit = Number(item.effective_limit || item.monthly_limit || 0);
        const spent = Number(item.spent || 0);
        if (limit <= 0) return;
        const pct = Math.round((spent / limit) * 100);

        if (pct >= 100) {
          list.push({
            id: `budget_crit_${monthKey}_${item.category}`,
            severity: 'critical',
            category: 'Budget',
            title: `Budget Exceeded: ${item.category}`,
            message: `Spent ${pct}% (${fmtAmt(spent, currency)} of ${fmtAmt(limit, currency)}).`,
            actionLabel: 'View Budgets',
            targetView: 'budgets',
            timestamp: now.toISOString(),
          });
        } else if (pct >= 80) {
          list.push({
            id: `budget_warn_${monthKey}_${item.category}`,
            severity: 'warning',
            category: 'Budget',
            title: `Budget Near Limit: ${item.category}`,
            message: `At ${pct}% (${fmtAmt(spent, currency)} of ${fmtAmt(limit, currency)} limit).`,
            actionLabel: 'View Budgets',
            targetView: 'budgets',
            timestamp: now.toISOString(),
          });
        }
      });
    }

    // ── 2. Bill Reminders (Overdue = Critical, Due <= 3d = Warning) ──────────
    if (alertPrefs.billReminders !== false) {
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      billsList.forEach(bill => {
        if (bill.is_paid || !bill.due_date) return;
        const due = new Date(bill.due_date);
        const dueStart = new Date(due.getFullYear(), due.getMonth(), due.getDate());
        const diffDays = Math.round((dueStart - todayStart) / (1000 * 60 * 60 * 24));

        if (diffDays < 0) {
          list.push({
            id: `bill_overdue_${bill.id}_${bill.due_date.slice(0, 10)}`,
            severity: 'critical',
            category: 'Bills',
            title: `Overdue Bill: ${bill.title}`,
            message: `${fmtAmt(bill.amount, currency)} was due ${Math.abs(diffDays)} day${Math.abs(diffDays) === 1 ? '' : 's'} ago.`,
            actionLabel: 'Pay Bill',
            targetView: 'bills',
            timestamp: now.toISOString(),
          });
        } else if (diffDays <= 3) {
          list.push({
            id: `bill_due_${bill.id}_${bill.due_date.slice(0, 10)}`,
            severity: 'warning',
            category: 'Bills',
            title: `Upcoming Bill: ${bill.title}`,
            message: diffDays === 0
              ? `${fmtAmt(bill.amount, currency)} is due today.`
              : `${fmtAmt(bill.amount, currency)} is due in ${diffDays} day${diffDays === 1 ? '' : 's'}.`,
            actionLabel: 'Open Bills',
            targetView: 'bills',
            timestamp: now.toISOString(),
          });
        }
      });
    }

    // ── 3. Spending Velocity / Severe Core Deficit (suppressed in cold-start) ─
    if (alertPrefs.velocityAlerts !== false && !isColdStart && hasAnyTx) {
      const coreNet = insightsSummary?.core?.net_savings;
      const coreIncome = insightsSummary?.core?.income;
      const metrics = (recommendations && recommendations.budget_metrics) || {};
      const projected = Number(insightsSummary?.metrics?.projected_spend ?? metrics.projected_monthly_spend ?? 0);
      const incomeRef = Number(coreIncome ?? metrics.income_ref ?? dashboardData?.current_month?.total_income ?? 0);
      const netVal = Number(coreNet ?? dashboardData?.current_month?.period_net ?? 0);

      if (incomeRef > 0 && netVal < 0) {
        list.push({
          id: `velocity_negative_${monthKey}`,
          severity: 'critical',
          category: 'Velocity',
          title: 'Core Deficit This Month',
          message: `Personal expenses exceed income by ${fmtAmt(Math.abs(netVal), currency)}.`,
          actionLabel: 'View Insights',
          targetView: 'insights',
          timestamp: now.toISOString(),
        });
      } else if (!insightsSummary?.is_final && incomeRef > 0 && projected > incomeRef) {
        const deficit = projected - incomeRef;
        list.push({
          id: `velocity_deficit_${monthKey}`,
          severity: 'warning',
          category: 'Velocity',
          title: 'Spending Velocity Alert',
          message: `Projected spend (${fmtAmt(projected, currency)}) exceeds income by ${fmtAmt(deficit, currency)}.`,
          actionLabel: 'View Insights',
          targetView: 'insights',
          timestamp: now.toISOString(),
        });
      }
    }

    // ── 4. Real Insights Warning Signals (category spikes / borrowed debt) ────
    if (insightsSummary && !isColdStart) {
      (insightsSummary.active_alerts || []).forEach((a) => {
        if (String(a.id || '').startsWith('spike:')) {
          list.push({
            id: `ins_${a.id}`,
            severity: 'warning',
            category: 'Insights',
            title: a.title,
            message: a.message,
            actionLabel: a.action_label || 'View Insights',
            targetView: a.action_route || 'insights',
            targetFilter: a.filter || null,
            timestamp: now.toISOString(),
          });
        }
      });
      const lp = insightsSummary.loans_pressure;
      if (lp && Number(lp.borrowed || 0) > Number(lp.lent || 0) && Number(lp.borrowed || 0) > 0) {
        list.push({
          id: `loan_pressure_${monthKey}_${Math.round(Number(lp.borrowed))}`,
          severity: 'warning',
          category: 'Loans',
          title: `Open Debt Pressure: ${fmtAmt(lp.borrowed, currency)} borrowed`,
          message: `Unsettled borrowed amount exceeds lent (${fmtAmt(lp.lent, currency)}).`,
          actionLabel: 'Open Loans',
          targetView: 'loans',
          timestamp: now.toISOString(),
        });
      }
    }

    // ── 5. Offline persistent warning ────────────────────────────────────────
    if (!isOnline) {
      list.push({
        id: 'sys_currently_offline',
        severity: 'warning',
        category: 'System',
        title: 'Offline Storage Active',
        message: 'Transactions are stored locally and will sync automatically.',
        timestamp: now.toISOString(),
      });
    }

    // ── 6. INFO TAB — Real, Data-Backed Non-Urgent & Hygiene Items ───────────
    // 6a. Upcoming / Seasonal Earmarked Radar
    const periodicWarnings =
      (Array.isArray(dashboardData?.periodic_warnings) && dashboardData.periodic_warnings.length > 0)
        ? dashboardData.periodic_warnings
        : (insightsSummary?.seasonal_radar?.warnings || []);
    periodicWarnings.slice(0, 2).forEach((w) => {
      list.push({
        id: `info_periodic_${w.id}_${w.expected_date}`,
        severity: 'info',
        category: 'Seasonal',
        badgeLabel: 'Separate',
        title: `Upcoming ${w.title}`,
        message: `${formatExpectedCycle(w)} · Est. ${fmtAmt(w.expected_min, currency)}–${fmtAmt(w.expected_max, currency)}.`,
        actionLabel: 'View Budgets',
        actionLabelKey: 'view_budgets',
        targetView: 'budgets',
        timestamp: now.toISOString(),
      });
    });

    // 6b. Missing Wallet Data Hygiene
    const missingWalletCount = Number(
      insightsSummary?.data_quality?.missing_wallet_count ??
      dashboardData?.current_month?.unassigned_wallet_count ??
      0
    );
    if (missingWalletCount > 0) {
      list.push({
        id: `info_missing_wallet_${monthKey}_${missingWalletCount}`,
        severity: 'info',
        category: 'Hygiene',
        title: `${missingWalletCount} ${missingWalletCount === 1 ? 'entry' : 'entries'} missing wallet tag`,
        message: 'Legacy imported rows stay counted accurately; wallet balances stay untouched.',
        actionLabel: 'Review',
        actionLabelKey: 'review_now',
        targetView: 'transactions',
        timestamp: now.toISOString(),
      });
    }

    // 6c. SMS Auto-Sync Review Queue
    const needsReviewCount = Number(
      insightsSummary?.data_quality?.needs_review_count ??
      dashboardData?.needs_review_count ??
      0
    );
    if (needsReviewCount > 0) {
      list.push({
        id: `info_sms_review_${monthKey}_${needsReviewCount}`,
        severity: 'info',
        category: 'SMS Sync',
        title: `${needsReviewCount} SMS ${needsReviewCount === 1 ? 'entry' : 'entries'} waiting for sector`,
        message: 'Confirm auto-synced bKash, Nagad, or Rocket categories in one tap.',
        actionLabel: 'Review Now',
        actionLabelKey: 'review_now',
        targetView: 'transactions',
        targetFilter: { review_only: true },
        timestamp: now.toISOString(),
      });
    }

    // 6d. Adaptive Budget Draft Ready
    if (
      adaptivePlan &&
      !adaptivePlan.dismissed &&
      Array.isArray(adaptivePlan.adaptive_draft) &&
      adaptivePlan.adaptive_draft.length > 0
    ) {
      list.push({
        id: `info_adaptive_draft_${adaptivePlan.target_year}_${adaptivePlan.target_month}`,
        severity: 'info',
        category: 'Budget',
        title: 'Adaptive budget draft ready',
        message: `${adaptivePlan.learning_label || 'Next-month draft'} is ready to review or apply.`,
        actionLabel: 'Open Budgets',
        actionLabelKey: 'open_budgets',
        targetView: 'budgets',
        timestamp: now.toISOString(),
      });
    }

    // 6e. Core vs All Exclusion Summary
    const exclIn = Number(earmarkedInAmount || insightsSummary?.all_flows?.excluded_in_amount || 0);
    const exclOut = Number(earmarkedOutAmount || insightsSummary?.all_flows?.excluded_out_amount || 0);
    if (dashboardScope === 'core' && (exclIn > 0 || exclOut > 0)) {
      list.push({
        id: `info_core_excl_${monthKey}_${Math.round(exclIn)}_${Math.round(exclOut)}`,
        severity: 'info',
        category: 'Core View',
        title: 'Pass-through flows excluded in Core',
        message: `Excluded ${fmtCompactK(exclIn, currency)} in / ${fmtCompactK(exclOut, currency)} out of Edu Fees & Debt.`,
        actionLabel: 'View Insights',
        targetView: 'insights',
        timestamp: now.toISOString(),
      });
    }

    // 6f. Goal Progress & Positive Safe-to-Spend (real data only — zero filler)
    const goal = insightsSummary?.goal_progress;
    if (goal && Number(goal.target || 0) > 0) {
      list.push({
        id: `info_goal_${monthKey}_${String(goal.title || 'goal').replace(/\s+/g, '_')}`,
        severity: 'info',
        category: 'Goals',
        title: `Goal: ${goal.title}`,
        message: `${fmtAmt(goal.current, currency)} / ${fmtAmt(goal.target, currency)} (${Number(goal.pct || 0).toFixed(1)}%).`,
        actionLabel: 'Add to Goal',
        actionLabelKey: 'add_to_goal',
        targetView: 'goals',
        timestamp: now.toISOString(),
      });
    }

    const sts = insightsSummary?.safe_to_spend;
    if (sts && sts.available && Number(sts.daily_limit || 0) > 0) {
      list.push({
        id: `info_safe_spend_${monthKey}`,
        severity: 'info',
        category: 'Forecast',
        title: `Safe to spend: ${sts.label}`,
        message: `${fmtAmt(sts.remaining_envelope, currency)} remaining across ${sts.remaining_days} day${sts.remaining_days === 1 ? '' : 's'}.`,
        actionLabel: 'View Insights',
        targetView: 'insights',
        timestamp: now.toISOString(),
      });
    }

    return list;
  }, [
    budgetsStatus,
    billsList,
    recommendations,
    insightsSummary,
    adaptivePlan,
    dashboardData,
    dashboardScope,
    earmarkedInAmount,
    earmarkedOutAmount,
    transactions,
    isOnline,
    currency,
    alertPrefs,
  ]);

  // Fire toast ONLY for NEW critical/warning rule crossings (never passive Info items)
  useEffect(() => {
    if (!evaluatedAlerts.length) return;
    if (!initialLoadDoneRef.current) {
      evaluatedAlerts.forEach(a => toastedRuleIdsRef.current.add(a.id));
      initialLoadDoneRef.current = true;
      return;
    }
    evaluatedAlerts.forEach(alert => {
      if (!toastedRuleIdsRef.current.has(alert.id)) {
        toastedRuleIdsRef.current.add(alert.id);
        if (alert.severity === 'critical' || alert.severity === 'warning') {
          pushToast(alert.message, alert.severity, alert.title);
        }
      }
    });
  }, [evaluatedAlerts, pushToast]);

  const notifications = React.useMemo(() => {
    const combined = [...evaluatedAlerts, ...customEvents];
    const seen = new Set();
    const deduped = [];
    for (const item of combined) {
      if (!seen.has(item.id) && !dismissedIds.includes(item.id)) {
        seen.add(item.id);
        deduped.push({
          ...item,
          isRead: readIds.includes(item.id),
        });
      }
    }
    const order = { critical: 0, warning: 1, info: 2 };
    return deduped.sort((a, b) => (order[a.severity] ?? 2) - (order[b.severity] ?? 2));
  }, [evaluatedAlerts, customEvents, readIds, dismissedIds]);

  const unreadCount = notifications.filter(n => !n.isRead).length;
  const urgentUnreadCount = notifications.filter(
    n => !n.isRead && (n.severity === 'critical' || n.severity === 'warning')
  ).length;
  const infoUnreadCount = notifications.filter(
    n => !n.isRead && n.severity === 'info'
  ).length;
  const hasCriticalUnread = notifications.some(n => !n.isRead && n.severity === 'critical');

  const markAsRead = useCallback((id) => {
    setReadIds(prev => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      safeWriteArray(readKey, next);
      return next;
    });
  }, [readKey]);

  const markAllAsRead = useCallback(() => {
    const allIds = notifications.map(n => n.id);
    setReadIds(prev => {
      const next = Array.from(new Set([...prev, ...allIds]));
      safeWriteArray(readKey, next);
      return next;
    });
  }, [notifications, readKey]);

  const dismissNotification = useCallback((id) => {
    setDismissedIds(prev => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      safeWriteArray(dismissedKey, next);
      return next;
    });
  }, [dismissedKey]);

  const clearAll = useCallback(() => {
    const allIds = notifications.map(n => n.id);
    setDismissedIds(prev => {
      const next = Array.from(new Set([...prev, ...allIds]));
      safeWriteArray(dismissedKey, next);
      return next;
    });
    setCustomEvents([]);
  }, [notifications, dismissedKey]);

  const value = {
    notifications,
    unreadCount,
    urgentUnreadCount,
    infoUnreadCount,
    hasCriticalUnread,
    markAsRead,
    markAllAsRead,
    dismissNotification,
    clearAll,
    toasts,
    pushToast,
    dismissToast,
    refreshAlerts,
    onNavigate,
    alertPrefs,
    updateAlertPrefs,
  };

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  return useContext(NotificationContext);
}

// ── Header Notification Center (Desktop Dropdown / Mobile Portaled Bottom Sheet) ──
export function NotificationBell() {
  const ctx = useNotifications();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('all'); // 'all' | 'critical' | 'warning' | 'info'
  const [isMobile, setIsMobile] = useState(() => (
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false
  ));
  const dropdownRef = useRef(null);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const handleClickOutside = (e) => {
      if (!isMobile && dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', handleClickOutside);
    let prevOverflow = '';
    if (isMobile) {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', handleClickOutside);
      if (isMobile) {
        document.body.style.overflow = prevOverflow;
      }
    };
  }, [open, isMobile]);

  if (!ctx) return null;
  const {
    notifications,
    unreadCount,
    urgentUnreadCount,
    infoUnreadCount,
    hasCriticalUnread,
    markAsRead,
    markAllAsRead,
    dismissNotification,
    clearAll,
    onNavigate,
  } = ctx;

  const filtered = notifications.filter(n => filter === 'all' || n.severity === filter);

  const severityMeta = {
    critical: {
      badge: 'bg-[#F43F5E]/15 text-[#F43F5E] border-[#F43F5E]/35',
      card: 'border-l-4 border-l-[#F43F5E] bg-rose-50/40 dark:bg-[#0B0F0E]/60',
      IconComp: AlertTriangle,
      iconCls: 'text-[#F43F5E]',
      label: t('alert_critical') || 'Critical',
    },
    warning: {
      badge: 'bg-[#F97316]/15 text-[#F97316] border-[#F97316]/35',
      card: 'border-l-4 border-l-[#F97316] bg-amber-50/35 dark:bg-[#0B0F0E]/60',
      IconComp: AlertCircle,
      iconCls: 'text-[#F97316]',
      label: t('alert_warning') || 'Warning',
    },
    info: {
      badge: 'bg-[#10B981]/15 text-[#10B981] border-[#10B981]/30',
      card: 'border-l-4 border-l-[#14B8A6] bg-emerald-50/25 dark:bg-[#0B0F0E]/60',
      IconComp: Info,
      iconCls: 'text-[#14B8A6]',
      label: t('alert_info') || 'Info',
    },
  };

  const CategoryIcon = ({ cat }) => {
    const cls = 'shrink-0';
    if (cat === 'Budget' || cat === 'Hygiene') return <Wallet size={11} strokeWidth={1.75} className={cls} />;
    if (cat === 'Bills' || cat === 'Seasonal') return <Calendar size={11} strokeWidth={1.75} className={cls} />;
    if (cat === 'Velocity') return <Flame size={11} strokeWidth={1.75} className={cls} />;
    if (cat === 'System' || cat === 'SMS Sync') return <Cloud size={11} strokeWidth={1.75} className={cls} />;
    if (cat === 'Insights' || cat === 'Forecast') return <Sparkles size={11} strokeWidth={1.75} className={cls} />;
    return <Info size={11} strokeWidth={1.75} className={cls} />;
  };

  const renderPanelContent = () => (
    <>
      <div className="h-[2px] w-full bg-[#10B981]/70 flex-shrink-0" />
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-100 dark:border-[#1F2D27] flex items-center justify-between gap-2 flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="text-sm font-bold text-gray-800 dark:text-[#DCE7E2] truncate">
            {t('smart_alert_center') || 'Smart Alert Center'}
          </h3>
          {unreadCount > 0 && (
            <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/30 shrink-0 mm-tabular">
              {unreadCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={markAllAsRead}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#10B981] hover:underline"
              title={t('mark_all_read') || 'Mark all read'}
            >
              <CheckCheck size={14} strokeWidth={1.75} />
              <span className="hidden min-[380px]:inline">{t('mark_all_read') || 'Mark all read'}</span>
            </button>
          )}
          {notifications.length > 0 && (
            <button
              type="button"
              onClick={clearAll}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-400 hover:text-[#F43F5E] transition-colors"
              title={t('clear_alerts') || 'Clear'}
            >
              <Trash2 size={13} strokeWidth={1.75} />
              <span>{t('clear_alerts') || 'Clear'}</span>
            </button>
          )}
          {isMobile && (
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close alerts"
              className="p-1 text-gray-400 hover:text-[#DCE7E2]"
            >
              <X size={16} strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      {/* Severity Filter Tabs */}
      <div className="px-3 py-2 bg-slate-50 dark:bg-[#0B0F0E] border-b border-slate-100 dark:border-[#1F2D27] flex items-center gap-1.5 overflow-x-auto flex-shrink-0">
        {[
          { id: 'all',      label: `${t('alert_all') || 'All'} (${notifications.length})` },
          { id: 'critical', label: `${t('alert_critical') || 'Critical'} (${notifications.filter(n => n.severity === 'critical').length})` },
          { id: 'warning',  label: `${t('alert_warning') || 'Warning'} (${notifications.filter(n => n.severity === 'warning').length})` },
          { id: 'info',     label: `${t('alert_info') || 'Info'} (${notifications.filter(n => n.severity === 'info').length})` },
        ].map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFilter(tab.id)}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap flex items-center gap-1 ${
              filter === tab.id
                ? 'bg-[#10B981] text-[#052016]'
                : 'text-gray-500 dark:text-[#8EA39A] hover:bg-gray-200/60 dark:hover:bg-[#18221E]'
            }`}
          >
            <span>{tab.label}</span>
            {tab.id === 'info' && infoUnreadCount > 0 && filter !== 'info' && (
              <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
            )}
          </button>
        ))}
      </div>

      {/* Alert List */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain max-h-80 md:max-h-96 divide-y divide-slate-100 dark:divide-[#18221E]">
        {filtered.length === 0 ? (
          <div className="py-10 px-4 text-center">
            <CheckCircle2 size={28} strokeWidth={1.75} className="mx-auto mb-2 text-[#10B981] opacity-80" />
            <p className="text-xs font-semibold text-gray-700 dark:text-[#DCE7E2]">
              {t('all_caught_up') || 'All caught up!'}
            </p>
            <p className="text-[11px] text-gray-400 dark:text-[#8EA39A] mt-0.5">
              {t('no_active_alerts') || 'No active alerts in this tab right now.'}
            </p>
          </div>
        ) : (
          filtered.map(item => {
            const meta = severityMeta[item.severity] || severityMeta.info;
            const SevIcon = meta.IconComp;
            return (
              <div
                key={item.id}
                onClick={() => {
                  markAsRead(item.id);
                  if (item.targetView && onNavigate) {
                    onNavigate(item.targetView, item.targetFilter || null);
                    setOpen(false);
                  }
                }}
                className={`p-3.5 transition-colors cursor-pointer hover:bg-slate-50 dark:hover:bg-[#18221E]/70 ${meta.card} ${
                  item.isRead ? 'opacity-70' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <SevIcon size={16} strokeWidth={1.75} className={`${meta.iconCls} mt-0.5 shrink-0`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap mb-0.5">
                        <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase border ${meta.badge}`}>
                          {meta.label}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-gray-400 dark:text-[#8EA39A]">
                          <CategoryIcon cat={item.category} /> {item.category}
                        </span>
                        {item.badgeLabel && (
                          <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-[#F97316]/15 text-[#F97316] border border-[#F97316]/30">
                            {item.badgeLabel}
                          </span>
                        )}
                        {!item.isRead && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" title="Unread" />
                        )}
                      </div>
                      <p className="text-xs font-bold text-gray-800 dark:text-[#DCE7E2] leading-snug">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-gray-600 dark:text-[#8EA39A] mt-0.5 leading-snug mm-tabular">
                        {item.message}
                      </p>
                      {item.actionLabel && item.targetView && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            markAsRead(item.id);
                            onNavigate?.(item.targetView, item.targetFilter || null);
                            setOpen(false);
                          }}
                          className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[#10B981] hover:underline"
                        >
                          <span>{item.actionLabelKey ? (t(item.actionLabelKey) || item.actionLabel) : item.actionLabel}</span>
                          <ArrowUpRight size={12} strokeWidth={2} />
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      dismissNotification(item.id);
                    }}
                    className="p-1 text-gray-400 hover:text-[#DCE7E2] rounded-md shrink-0"
                    aria-label="Dismiss alert"
                  >
                    <X size={14} strokeWidth={1.75} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </>
  );

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setOpen(prev => !prev)}
        className="relative p-1.5 sm:p-2 shrink-0 hover:bg-[#efe8d8] dark:hover:bg-[#18221E] rounded-xl transition-colors outline-none focus:outline-none"
        title={t('smart_alert_center') || 'Notifications & Smart Alerts'}
        aria-label={urgentUnreadCount > 0 ? `Notifications (${urgentUnreadCount} urgent unread)` : 'Notifications'}
      >
        <Bell size={19} strokeWidth={1.75} className="text-gray-600 dark:text-[#DCE7E2]" />
        {urgentUnreadCount > 0 ? (
          <span
            className={`absolute top-0.5 right-0.5 min-w-[16px] h-[16px] px-1 rounded-full text-[9.5px] font-bold flex items-center justify-center ring-2 ring-white dark:ring-[#0B0F0E] ${
              hasCriticalUnread ? 'bg-[#F43F5E] text-white' : 'bg-[#F97316] text-white'
            }`}
          >
            {urgentUnreadCount > 9 ? '9+' : urgentUnreadCount}
          </span>
        ) : infoUnreadCount > 0 ? (
          <span
            className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#10B981] ring-2 ring-white dark:ring-[#0B0F0E]"
            title={`${infoUnreadCount} info update${infoUnreadCount === 1 ? '' : 's'}`}
          />
        ) : null}
      </button>

      {open && !isMobile && (
        <div className="absolute right-0 mt-2 w-96 bg-white dark:bg-[#121A17] rounded-2xl shadow-2xl border border-slate-200 dark:border-[#1F2D27] z-50 overflow-hidden flex flex-col">
          {renderPanelContent()}
        </div>
      )}

      {open && isMobile && createPortal(
        <>
          <div
            className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('smart_alert_center') || 'Smart Alert Center'}
            className="fixed bottom-0 left-0 right-0 z-[80] mx-auto w-full max-w-md max-h-[75dvh] bg-white dark:bg-[#121A17] rounded-t-3xl border-t border-slate-200 dark:border-[#1F2D27] shadow-2xl overflow-hidden flex flex-col"
            style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}
          >
            {renderPanelContent()}
          </div>
        </>,
        document.body
      )}
    </div>
  );
}

// ── Non-Intrusive Stacked Toast Engine ───────────────────────────────────────
export function ToastContainer() {
  const ctx = useNotifications();
  if (!ctx || !ctx.toasts.length) return null;

  const { toasts, dismissToast } = ctx;

  const styles = {
    critical: {
      wrap: 'bg-white dark:bg-[#121A17] border-l-4 border-l-[#F43F5E] border border-rose-200 dark:border-[#1F2D27]',
      IconComp: AlertTriangle,
      iconCls: 'text-[#F43F5E]',
    },
    warning: {
      wrap: 'bg-white dark:bg-[#121A17] border-l-4 border-l-[#F97316] border border-amber-200 dark:border-[#1F2D27]',
      IconComp: AlertCircle,
      iconCls: 'text-[#F97316]',
    },
    success: {
      wrap: 'bg-white dark:bg-[#121A17] border-l-4 border-l-[#10B981] border border-emerald-200 dark:border-[#1F2D27]',
      IconComp: CheckCircle2,
      iconCls: 'text-[#10B981]',
    },
    info: {
      wrap: 'bg-white dark:bg-[#121A17] border-l-4 border-l-[#14B8A6] border border-teal-200 dark:border-[#1F2D27]',
      IconComp: Info,
      iconCls: 'text-[#14B8A6]',
    },
  };

  return (
    <div className="fixed top-16 right-4 z-50 flex flex-col gap-2.5 w-80 max-w-[calc(100vw-2rem)] pointer-events-none">
      {toasts.map(t => {
        const st = styles[t.severity] || styles.info;
        const ToastIcon = st.IconComp;
        return (
          <div
            key={t.id}
            className={`pointer-events-auto rounded-xl shadow-xl p-3.5 flex items-start gap-3 transition-all duration-200 animate-fade-in ${st.wrap}`}
          >
            <ToastIcon size={17} strokeWidth={1.75} className={`${st.iconCls} mt-0.5 shrink-0`} />
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold text-gray-800 dark:text-[#DCE7E2] leading-tight">{t.title}</p>
              <p className="text-xs text-gray-600 dark:text-[#8EA39A] mt-0.5 leading-snug">{t.message}</p>
            </div>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="Dismiss toast"
              className="p-1 text-gray-400 hover:text-[#DCE7E2] rounded-md"
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
