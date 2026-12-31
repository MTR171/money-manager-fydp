import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { RefreshCw, Sparkles, ChevronDown, ChevronUp, ArrowUpRight, Clock, X, ShieldCheck, AlertTriangle } from 'lucide-react';
import { InsightsIcon } from './icons/MoneyManagerIcons';
import { insightsAPI } from '../api/client';
import { useI18n } from '../i18n/I18nContext';

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const CURRENCY_SYMBOLS = {
  BDT: '৳',
  USD: '$',
  EUR: '€',
  GBP: '£',
  PKR: '₨',
};

const fmtMoney = (val, currency = 'BDT') => {
  const sym = CURRENCY_SYMBOLS[currency] || '৳';
  const n = Number(val || 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}${sym}${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: Math.abs(n) % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
};

const storageKeyForUser = (userId) => `mm_insights_dismissed_v2:${userId || 'anon'}`;

const readDismissedMap = (userId) => {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKeyForUser(userId)) || '{}');
    const now = Date.now();
    const cleaned = {};
    Object.entries(raw || {}).forEach(([key, expiresAt]) => {
      if (expiresAt === -1 || Number(expiresAt) > now) {
        cleaned[key] = expiresAt;
      }
    });
    return cleaned;
  } catch {
    return {};
  }
};

const writeDismissedMap = (userId, map) => {
  try {
    localStorage.setItem(storageKeyForUser(userId), JSON.stringify(map));
  } catch {
    // Ignore storage quota / private mode errors
  }
};

const SEVERITY_STYLES = {
  critical: {
    border: 'border-l-[#F43F5E]',
    badge: 'bg-[#F43F5E]/15 text-[#F43F5E] border-[#F43F5E]/35',
    label: 'Critical',
  },
  watch: {
    border: 'border-l-[#F97316]',
    badge: 'bg-[#F97316]/15 text-[#F97316] border-[#F97316]/35',
    label: 'Watch',
  },
  win: {
    border: 'border-l-[#10B981]',
    badge: 'bg-[#10B981]/15 text-[#10B981] border-[#10B981]/35',
    label: 'Win',
  },
  info: {
    border: 'border-l-[#14B8A6]',
    badge: 'bg-[#14B8A6]/15 text-[#14B8A6] border-[#14B8A6]/35',
    label: 'Info',
  },
};

const DeltaBadge = ({ pct, invert = false }) => {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) return null;
  const num = Number(pct);
  const up = num >= 0;
  const good = invert ? !up : up;
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full mm-tabular ${
        good
          ? 'bg-[#10B981]/15 text-[#10B981]'
          : 'bg-[#F43F5E]/15 text-[#F43F5E]'
      }`}
    >
      {up ? '↑' : '↓'} {Math.abs(num).toFixed(1)}%
    </span>
  );
};

const RatioBar = ({ label, needsPct, wantsPct, savingsPct }) => {
  const n = Math.max(0, Number(needsPct || 0));
  const w = Math.max(0, Number(wantsPct || 0));
  const s = Math.max(0, Number(savingsPct || 0));
  const sum = Math.max(n + w + s, 100);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-gray-800 dark:text-[#DCE7E2]">{label}</span>
        <span className="text-[11px] text-gray-500 dark:text-slate-400 mm-tabular whitespace-nowrap">
          <span className="text-[#14B8A6]">{n.toFixed(0)}%</span>
          {' / '}
          <span className="text-[#F97316]">{w.toFixed(0)}%</span>
          {' / '}
          <span className="text-[#10B981]">{Number(savingsPct || 0).toFixed(0)}%</span>
        </span>
      </div>
      <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-[#18221E] overflow-hidden flex">
        <div
          className="h-full bg-[#14B8A6] transition-all duration-300"
          style={{ width: `${(n / sum) * 100}%` }}
          title={`Needs ${n.toFixed(1)}%`}
        />
        <div
          className="h-full bg-[#F97316] transition-all duration-300"
          style={{ width: `${(w / sum) * 100}%` }}
          title={`Wants ${w.toFixed(1)}%`}
        />
        <div
          className="h-full bg-[#10B981] transition-all duration-300"
          style={{ width: `${(s / sum) * 100}%` }}
          title={`Savings ${s.toFixed(1)}%`}
        />
      </div>
    </div>
  );
};

export default function InsightsView({
  user,
  currency = 'BDT',
  initialPeriod = null,
  onNavigate,
  onOpenAddTransaction,
}) {
  const { lang, t } = useI18n();
  const userId = user?.id || user?.email || 'anon';
  const now = new Date();
  const defaultPeriod = initialPeriod || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const [period, setPeriod] = useState(defaultPeriod);
  const [scope, setScope] = useState('core');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showMoreAlerts, setShowMoreAlerts] = useState(false);
  const [dismissed, setDismissed] = useState(() => readDismissedMap(userId));
  const [explainState, setExplainState] = useState({});

  const periodOptions = useMemo(() => {
    const list = [];
    for (let i = 0; i < 12; i += 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      list.push({ value: val, label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}` });
    }
    if (!list.some((item) => item.value === period)) {
      list.unshift({ value: period, label: period });
    }
    return list;
  }, [period]);

  const fetchInsights = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await insightsAPI.getInsights({ period, scope });
      setData(res.data);
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not load insights right now.');
    } finally {
      setLoading(false);
    }
  }, [period, scope]);

  useEffect(() => {
    fetchInsights();
  }, [fetchInsights]);

  useEffect(() => {
    setDismissed(readDismissedMap(userId));
  }, [userId]);

  const handleDismiss = (alertId, snooze7d = false) => {
    const expiresAt = snooze7d ? Date.now() + 7 * 24 * 60 * 60 * 1000 : -1;
    const next = { ...dismissed, [alertId]: expiresAt };
    setDismissed(next);
    writeDismissedMap(userId, next);
  };

  const handleExplain = async (alert) => {
    setExplainState((prev) => ({
      ...prev,
      [alert.id]: { loading: true, text: prev[alert.id]?.text || '', error: '', fallback: false },
    }));
    try {
      const res = await insightsAPI.explain({
        insight_id: alert.id,
        title: alert.title,
        message: alert.message,
        why: alert.why,
        payload: alert.payload || {},
        period,
        scope,
        lang: lang === 'bn' ? 'bn' : 'en',
      });
      setExplainState((prev) => ({
        ...prev,
        [alert.id]: {
          loading: false,
          text: res?.data?.explanation || '',
          error: '',
          fallback: Boolean(res?.data?.fallback_used),
        },
      }));
    } catch {
      setExplainState((prev) => ({
        ...prev,
        [alert.id]: {
          loading: false,
          text: '',
          error: 'Explanation unavailable. Tap to retry.',
          fallback: false,
        },
      }));
    }
  };

  const handleAction = (route, filter) => {
    if (route === 'add_transaction') {
      onOpenAddTransaction?.();
      return;
    }
    if (route && onNavigate) {
      onNavigate(route, filter || null);
    }
  };

  const visibleAlerts = useMemo(() => {
    const all = [...(data?.active_alerts || []), ...(data?.more_alerts || [])];
    return all.filter((a) => !dismissed[a.id]);
  }, [data, dismissed]);

  const primaryAlerts = visibleAlerts.slice(0, 3);
  const overflowAlerts = visibleAlerts.slice(3);

  const metrics = data?.metrics || {};
  const mom = data?.mom_deltas || {};
  const allFlows = data?.all_flows || {};
  const safeToSpend = data?.safe_to_spend || {};
  const ref503020 = data?.reference_50_30_20 || {};
  const dq = data?.data_quality || {};
  const radar = data?.seasonal_radar || {};
  const tips = data?.tips || [];

  const renderAlertCard = (alert) => {
    const st = SEVERITY_STYLES[alert.severity] || SEVERITY_STYLES.info;
    const exp = explainState[alert.id];
    const isTerminal = alert.id?.startsWith('all_clear:') || alert.id?.startsWith('cold_start:');

    return (
      <div
        key={alert.id}
        className={`rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] border-l-4 ${st.border} p-4 space-y-2.5`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full border ${st.badge}`}>
                {st.label}
              </span>
              <h4 className="text-sm font-bold text-gray-900 dark:text-[#DCE7E2] leading-snug">
                {alert.title}
              </h4>
            </div>
            <p className="text-xs text-gray-600 dark:text-slate-300 mt-1.5 leading-relaxed mm-tabular">
              {alert.message}
            </p>
            {alert.why && (
              <p className="text-[11px] text-gray-400 dark:text-slate-400 mt-1">
                <strong className="font-semibold text-gray-500 dark:text-slate-300">Why?</strong> {alert.why}
              </p>
            )}
          </div>
          {!isTerminal && (
            <button
              type="button"
              onClick={() => handleDismiss(alert.id, false)}
              aria-label={t('dismiss') || 'Dismiss'}
              className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-[#DCE7E2] hover:bg-gray-100 dark:hover:bg-white/5 shrink-0"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Action row */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {alert.action_label && (
            <button
              type="button"
              onClick={() => handleAction(alert.action_route, alert.filter)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-xs font-semibold transition-colors"
            >
              <span>{alert.action_label}</span>
              <ArrowUpRight size={13} />
            </button>
          )}
          {!isTerminal && (
            <>
              <button
                type="button"
                disabled={exp?.loading}
                onClick={() => handleExplain(alert)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#18221E] border border-slate-200 dark:border-[#1F2D27] text-gray-700 dark:text-[#DCE7E2] text-xs font-semibold hover:border-[#10B981]/50 transition-colors disabled:opacity-60"
              >
                <Sparkles size={13} className="text-[#10B981]" />
                <span>{exp?.loading ? 'Explaining…' : (t('explain_with_ai') || 'Explain with AI')}</span>
              </button>
              <button
                type="button"
                onClick={() => handleDismiss(alert.id, true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-medium text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors"
              >
                <Clock size={12} />
                <span>{t('snooze_7d') || 'Snooze 7d'}</span>
              </button>
            </>
          )}
        </div>

        {/* On-demand inline AI explanation */}
        {exp && (exp.text || exp.error) && (
          <div className="mt-2 p-3 rounded-xl bg-slate-50 dark:bg-[#0B0F0E] border border-slate-200 dark:border-[#1F2D27] text-xs leading-relaxed">
            {exp.text ? (
              <>
                <p className="text-gray-700 dark:text-[#DCE7E2] whitespace-pre-line">{exp.text}</p>
                {exp.fallback && (
                  <p className="text-[10px] text-gray-400 mt-1">Offline/quick summary shown.</p>
                )}
              </>
            ) : (
              <div className="flex items-center justify-between gap-2 text-[#F43F5E]">
                <span>{exp.error}</span>
                <button
                  type="button"
                  onClick={() => handleExplain(alert)}
                  className="underline font-semibold"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4 pb-28 md:pb-10">
      {/* Header */}
      <div className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="h-10 w-10 rounded-xl bg-[#10B981]/[0.12] border border-[#10B981]/35 flex items-center justify-center shrink-0">
              <InsightsIcon size={20} strokeWidth={1.75} primaryColor="#DCE7E2" accentColor="#10B981" />
            </span>
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-gray-900 dark:text-[#DCE7E2] leading-tight">
                {t('insights') || 'Insights'}
              </h1>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 truncate">
                {t('insights_subtitle') || 'Smart Analytics & Forecast'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {dq.score_pct !== undefined && (
              <button
                type="button"
                onClick={() => handleAction('transactions', dq.needs_review_count > 0 ? { review_only: true } : null)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-[#18221E] border border-slate-200 dark:border-[#1F2D27] text-gray-700 dark:text-[#DCE7E2]"
              >
                <ShieldCheck size={13} className={dq.score_pct >= 80 ? 'text-[#10B981]' : 'text-[#F97316]'} />
                <span className="mm-tabular">{t('data_quality') || 'Data Quality'}: {dq.score_pct}%</span>
              </button>
            )}
            <button
              type="button"
              onClick={fetchInsights}
              aria-label="Refresh insights"
              className="p-2 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-gray-600 dark:text-[#DCE7E2] hover:border-[#10B981]/50 transition-colors"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {/* Period + Core/All Segmented Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-[#18221E]">
          <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F0E] border border-slate-200 dark:border-[#1F2D27]">
            {[
              { id: 'core', label: t('core_personal') || 'Core (Personal)' },
              { id: 'all', label: t('all_flows') || 'All Flows' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setScope(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                  scope === opt.id
                    ? 'bg-[#10B981] text-[#052016]'
                    : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-[#DCE7E2]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select
            aria-label="Select period"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className="h-9 px-3 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-gray-800 dark:text-[#DCE7E2] text-[16px] sm:text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[#10B981]"
          >
            {periodOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-[#F43F5E]/10 border border-rose-200 dark:border-[#F43F5E]/35 text-xs text-[#F43F5E] flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={fetchInsights} className="underline font-semibold">Retry</button>
        </div>
      )}

      {loading && !data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] animate-pulse" />
          ))}
        </div>
      ) : data && (
        <>
          {/* 4 KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              {
                label: 'Income Ref',
                value: fmtMoney(metrics.income_ref, currency),
                delta: mom.income_pct,
                invert: false,
                accent: 'text-[#10B981]',
              },
              {
                label: 'Total Spent',
                value: fmtMoney(metrics.total_spent, currency),
                delta: mom.expense_pct,
                invert: true,
                accent: 'text-[#F97316]',
              },
              {
                label: 'Net Savings',
                value: fmtMoney(metrics.net_savings, currency),
                delta: mom.net_savings_pct,
                invert: false,
                accent: Number(metrics.net_savings || 0) < 0 ? 'text-[#F43F5E]' : 'text-[#14B8A6]',
              },
              {
                label: metrics.projected_label || (data.is_final ? 'Final Spend' : 'Projected Spend'),
                value: fmtMoney(metrics.projected_spend, currency),
                delta: null,
                invert: true,
                accent: 'text-gray-900 dark:text-[#DCE7E2]',
              },
            ].map((kpi) => (
              <div
                key={kpi.label}
                className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-3.5 space-y-1.5 min-w-0"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 truncate">
                    {kpi.label}
                  </span>
                  {kpi.delta !== null && <DeltaBadge pct={kpi.delta} invert={kpi.invert} />}
                </div>
                <p className={`text-lg font-bold mm-tabular truncate ${kpi.accent}`}>
                  {kpi.value}
                </p>
              </div>
            ))}
          </div>

          {/* Core isolation transparency note */}
          {scope === 'core' && allFlows.excluded_count > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] text-xs text-gray-600 dark:text-slate-300">
              <span className="mm-tabular">
                Excluded <strong>{fmtMoney(allFlows.excluded_in_amount, currency)}</strong> in /{' '}
                <strong>{fmtMoney(allFlows.excluded_out_amount, currency)}</strong> out of Edu Fees / Debt ({allFlows.excluded_count} row{allFlows.excluded_count !== 1 ? 's' : ''}).
              </span>
              <button
                type="button"
                onClick={() => setScope('all')}
                className="text-[#10B981] font-semibold hover:underline whitespace-nowrap"
              >
                Switch to All Flows
              </button>
            </div>
          )}

          {/* Safe-to-Spend Daily Limit Banner (active current month) */}
          {safeToSpend.available && (
            <div className="rounded-2xl bg-[#10B981]/[0.08] border border-[#10B981]/30 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#10B981]">
                  {t('safe_to_spend') || 'Safe to Spend'}
                </p>
                <p className="text-base font-bold text-gray-900 dark:text-[#DCE7E2] mm-tabular">
                  {safeToSpend.label}
                </p>
              </div>
              <p className="text-xs text-gray-600 dark:text-slate-300 mm-tabular">
                {fmtMoney(safeToSpend.remaining_envelope, currency)} left across {safeToSpend.remaining_days} day{safeToSpend.remaining_days !== 1 ? 's' : ''}
              </p>
            </div>
          )}

          {/* Priority Alerts (max 3) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400">
                {t('priority_alerts') || 'Priority Alerts'}
                {visibleAlerts.length > 0 && (
                  <span className="ml-1.5 text-[#10B981]">({visibleAlerts.length})</span>
                )}
              </h2>
            </div>

            {primaryAlerts.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] border-l-4 border-l-[#10B981] p-4 flex items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-bold text-gray-900 dark:text-[#DCE7E2]">
                    {t('all_clear') || 'All clear this month'}
                  </h4>
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                    Every visible alert has been resolved or snoozed.
                  </p>
                </div>
                {Object.keys(dismissed).length > 0 && (
                  <button
                    type="button"
                    onClick={() => { setDismissed({}); writeDismissedMap(userId, {}); }}
                    className="text-xs font-semibold text-[#10B981] hover:underline shrink-0"
                  >
                    Restore
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                {primaryAlerts.map(renderAlertCard)}
              </div>
            )}

            {overflowAlerts.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowMoreAlerts((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-slate-300 hover:text-[#10B981]"
                >
                  {showMoreAlerts ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  <span>{showMoreAlerts ? 'Hide' : 'Show'} {overflowAlerts.length} more alert{overflowAlerts.length !== 1 ? 's' : ''}</span>
                </button>
                {showMoreAlerts && (
                  <div className="space-y-2.5 mt-2.5">
                    {overflowAlerts.map(renderAlertCard)}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 50/30/20 Inline Reference Scale */}
          <div className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-gray-900 dark:text-[#DCE7E2]">50/30/20 Reference Scale</h2>
                <p className="text-xs text-gray-500 dark:text-slate-400 mm-tabular">
                  Computed on {fmtMoney(ref503020.income_ref || 0, currency)} {scope === 'core' ? 'core' : 'total'} income
                </p>
              </div>
              <div className="flex items-center gap-3 text-[10px] font-semibold text-gray-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-[#14B8A6]" /> Needs</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-[#F97316]" /> Wants</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-[#10B981]" /> Savings</span>
              </div>
            </div>
            <div className="space-y-3">
              {ref503020.standard && (
                <RatioBar
                  label={ref503020.standard.label}
                  needsPct={ref503020.standard.needs_pct}
                  wantsPct={ref503020.standard.wants_pct}
                  savingsPct={ref503020.standard.savings_pct}
                />
              )}
              {ref503020.actual && (
                <RatioBar
                  label={ref503020.actual.label}
                  needsPct={ref503020.actual.needs_pct}
                  wantsPct={ref503020.actual.wants_pct}
                  savingsPct={ref503020.actual.savings_pct}
                />
              )}
              {ref503020.adaptive && (
                <RatioBar
                  label={ref503020.adaptive.label}
                  needsPct={ref503020.adaptive.needs_pct}
                  wantsPct={ref503020.adaptive.wants_pct}
                  savingsPct={ref503020.adaptive.savings_pct}
                />
              )}
            </div>
          </div>

          {/* Actionable Tips + Seasonal / Earmarked Radar */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {tips.length > 0 && (
              <div className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-4 space-y-2.5">
                <h2 className="text-sm font-bold text-gray-900 dark:text-[#DCE7E2]">Actionable Signals</h2>
                <div className="space-y-2">
                  {tips.map((tip) => (
                    <div
                      key={tip.id}
                      className="flex items-start justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-[#0B0F0E] border border-slate-100 dark:border-[#18221E]"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-gray-800 dark:text-[#DCE7E2]">{tip.title}</p>
                        <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5 mm-tabular">{tip.message}</p>
                      </div>
                      {tip.action_label && (
                        <button
                          type="button"
                          onClick={() => handleAction(tip.action_route, tip.filter)}
                          className="text-[11px] font-semibold text-[#10B981] hover:underline shrink-0 whitespace-nowrap"
                        >
                          {tip.action_label}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-gray-900 dark:text-[#DCE7E2]">Seasonal &amp; Earmarked Radar</h2>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#F97316]/15 text-[#F97316] border border-[#F97316]/30">
                  {radar.tag || 'Separate / Earmarked'}
                </span>
              </div>

              {(radar.warnings?.length || 0) === 0 && (radar.current_period_events?.length || 0) === 0 ? (
                <p className="text-xs text-gray-500 dark:text-slate-400 py-2">
                  No upcoming semester/edu fee cycles detected in the next 28 days.
                </p>
              ) : (
                <div className="space-y-2">
                  {(radar.warnings || []).map((w) => (
                    <div key={w.id} className="p-3 rounded-xl bg-amber-50/80 dark:bg-[#0B0F0E] border border-amber-200 dark:border-[#F97316]/30 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-gray-900 dark:text-[#DCE7E2] flex items-center gap-1.5">
                          <AlertTriangle size={13} className="text-[#F97316]" />
                          {w.title}
                        </span>
                        <span className="text-[11px] font-semibold text-[#F97316] mm-tabular">
                          {w.days_until === 0 ? 'Today' : `${w.days_until}d`}
                        </span>
                      </div>
                      <p className="text-[11px] text-gray-600 dark:text-slate-400 mt-1 mm-tabular">
                        Est. {fmtMoney(w.expected_min, currency)}–{fmtMoney(w.expected_max, currency)}
                      </p>
                    </div>
                  ))}
                  {(radar.current_period_events || []).slice(0, 3).map((ev) => (
                    <div key={`${ev.id}-${ev.date}`} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F0E] border border-slate-100 dark:border-[#18221E] text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-800 dark:text-[#DCE7E2] truncate">{ev.note}</p>
                        <p className="text-[10px] text-gray-400">{ev.date}</p>
                      </div>
                      <span className={`font-bold mm-tabular shrink-0 ${ev.type === 'income' ? 'text-[#10B981]' : 'text-[#F97316]'}`}>
                        {ev.type === 'income' ? '+' : '-'}{fmtMoney(ev.amount, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
