import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import AppIcon from './AppIcon';

const TYPE_CONFIG = {
  danger:  { bg: 'bg-red-50 dark:bg-red-950/40',       border: 'border-red-200 dark:border-red-800/60',       icon: 'alert-triangle', iconColor: 'text-red-500 dark:text-red-400',    titleColor: 'text-red-700 dark:text-red-300',       msgColor: 'text-red-600 dark:text-red-400'       },
  warning: { bg: 'bg-yellow-50 dark:bg-amber-950/40',  border: 'border-yellow-200 dark:border-amber-800/60',  icon: 'alert-triangle', iconColor: 'text-yellow-500 dark:text-amber-400', titleColor: 'text-yellow-700 dark:text-amber-300',  msgColor: 'text-yellow-600 dark:text-amber-400'  },
  info:    { bg: 'bg-teal-50 dark:bg-teal-950/40',     border: 'border-teal-200 dark:border-teal-800/60',     icon: 'info',           iconColor: 'text-teal-500 dark:text-cyan-400',   titleColor: 'text-teal-700 dark:text-teal-300',     msgColor: 'text-teal-600 dark:text-teal-400'     },
};

const AlertCard = ({ alert }) => {
  const cfg = TYPE_CONFIG[alert.type] || {
    bg: 'bg-gray-50 dark:bg-slate-800', border: 'border-gray-200 dark:border-slate-700', icon: 'info',
    iconColor: 'text-gray-400', titleColor: 'text-gray-700 dark:text-slate-200', msgColor: 'text-gray-500 dark:text-slate-400',
  };
  return (
    <div className={`py-2.5 px-3 rounded-xl border ${cfg.bg} ${cfg.border}`}>
      <div className="flex items-start gap-2">
        <AppIcon name={cfg.icon} size={15} className={`${cfg.iconColor} mt-0.5 flex-shrink-0`} />
        <div className="min-w-0">
          <p className={`text-xs font-semibold leading-tight ${cfg.titleColor}`}>{alert.title}</p>
          <p className={`text-xs mt-0.5 leading-snug ${cfg.msgColor}`}>{alert.message}</p>
        </div>
      </div>
    </div>
  );
};

const TipCard = ({ tip }) => (
  <div className="flex items-start gap-2 py-2.5 px-3 bg-emerald-50 dark:bg-emerald-950/40 rounded-xl border border-emerald-100 dark:border-emerald-800/60">
    <AppIcon name="check-circle" size={15} className="text-emerald-500 dark:text-emerald-400 mt-0.5 flex-shrink-0" />
    <p className="text-xs text-emerald-800 dark:text-emerald-200 leading-snug">{tip}</p>
  </div>
);

const MetricPill = ({ label, value, negative }) => (
  <div className="bg-gray-50 dark:bg-[#0d1c15] rounded-xl px-3 py-2 border border-gray-100 dark:border-emerald-900/50 flex flex-col gap-0.5">
    <span className="text-[10px] text-gray-400 dark:text-emerald-200/60 uppercase tracking-wide">{label}</span>
    <span className={`text-xs font-bold mm-tabular ${negative ? 'text-red-600 dark:text-rose-400' : 'text-gray-800 dark:text-emerald-50'}`}>{value}</span>
  </div>
);

const AIRecommendations = ({ recommendations, onRefresh, loading = false }) => {
  const [expanded, setExpanded] = useState(true);
  const { alerts = [], recommendations: tips = [], budget_metrics = {} } = recommendations || {};
  const hasData = alerts.length > 0 || tips.length > 0;
  const hasMetrics = Object.keys(budget_metrics).length > 0;

  const metricFields = [
    { key: 'income_ref',              label: 'Income Ref'       },
    { key: 'total_expense',           label: 'Total Spent'      },
    { key: 'actual_savings',          label: 'Net Savings'      },
    { key: 'projected_monthly_spend', label: 'Projected Spend'  },
  ].filter(({ key }) => budget_metrics[key] !== undefined);

  const fmtNum = (v) =>
    typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : v;

  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.1 }}
      className="mm-neon-card mm-neon-amber bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden relative"
    >
      <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-amber-400 via-emerald-500 to-cyan-400 shadow-[0_0_12px_rgba(245,158,11,0.5)]" />

      {/* ── Compact Header ───────────────────────────────────────────── */}
      <div
        className="flex items-center justify-between px-4 py-3 cursor-pointer select-none"
        onClick={() => setExpanded(!expanded)}
      >
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 bg-amber-50 dark:bg-amber-950/50 border border-amber-200/70 dark:border-amber-400/35 rounded-xl shadow-[0_0_14px_rgba(245,190,65,0.3)]">
            <AppIcon name="brain" size={17} className="text-amber-500 dark:text-amber-400" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-gray-700 dark:text-emerald-50 leading-none">AI Financial Insights</h3>
            <p className="text-[10px] text-gray-400 dark:text-emerald-300/65 mt-0.5 leading-none">Rule-based analysis &amp; ML</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={(e) => { e.stopPropagation(); onRefresh?.(); }}
            className={`p-1.5 hover:bg-gray-100 dark:hover:bg-emerald-950/60 rounded-lg transition-colors ${loading ? 'animate-spin' : ''}`}
            title="Refresh insights"
          >
            <AppIcon name="refresh-cw" size={15} className="text-gray-400 dark:text-emerald-300/75" />
          </button>
          <AppIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={16} className="text-gray-400 dark:text-emerald-300/60" />
        </div>
      </div>

      {/* ── Expanded Body ────────────────────────────────────────────── */}
      <AnimatePresence initial={false}>
      {expanded && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.22 }}
          className="px-4 pb-6 space-y-3 border-t border-gray-50 dark:border-emerald-900/50 overflow-hidden"
        >

          {/* Spending Overview */}
          {hasMetrics && (
            <div className="pt-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-semibold text-gray-400 dark:text-emerald-300/70 uppercase tracking-widest">
                  Spending Overview
                </span>
                <span className="text-[10px] text-gray-500 dark:text-emerald-200/80 bg-gray-100 dark:bg-emerald-950/60 border border-transparent dark:border-emerald-800/50 px-2.5 py-0.5 rounded-full">
                  {budget_metrics.custom_budgets_set > 0
                    ? `${budget_metrics.custom_budgets_set} budget${budget_metrics.custom_budgets_set > 1 ? 's' : ''} active`
                    : 'No budgets set'}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {metricFields.map(({ key, label }) => (
                  <MetricPill
                    key={key}
                    label={label}
                    value={fmtNum(budget_metrics[key])}
                    negative={key === 'actual_savings' && budget_metrics[key] < 0}
                  />
                ))}
              </div>
              {budget_metrics.custom_budgets_set === 0 && (
                <p className="text-[11px] text-emerald-700 dark:text-emerald-300 mt-2 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1.5 rounded-xl border border-emerald-200 dark:border-emerald-800/60 flex items-center gap-1.5">
                  <AppIcon name="sparkles" size={14} className="text-amber-500 dark:text-amber-400 flex-shrink-0" />
                  <span>Set limits in <strong>Budgets → My Budgets</strong> to personalise these alerts.</span>
                </p>
              )}
            </div>
          )}

          {/* Dual-column Alerts + Tips */}
          {(alerts.length > 0 || tips.length > 0) && (
            <div className={`grid grid-cols-1 gap-4 ${alerts.length > 0 && tips.length > 0 ? 'lg:grid-cols-2' : ''}`}>

              {/* Active Alerts */}
              {alerts.length > 0 && (
                <div>
                  <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-widest mb-1.5">
                    Active Alerts
                    <span className="ml-1.5 font-bold text-red-400">({alerts.length})</span>
                  </p>
                  <div className="h-[260px] overflow-y-auto pr-2 space-y-2.5 scrollbar-thin scrollbar-thumb-gray-300 scrollbar-track-transparent">
                    {alerts.map((alert, i) => <AlertCard key={i} alert={alert} />)}
                  </div>
                </div>
              )}

              {/* Actionable Tips */}
              {tips.length > 0 && (
                <div>
                  <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-widest mb-1.5">
                    Actionable Tips
                    <span className="ml-1.5 font-bold text-emerald-400">({tips.length})</span>
                  </p>
                  <div className="h-[260px] overflow-y-auto pr-2 space-y-2.5 scrollbar-thin scrollbar-thumb-gray-300 scrollbar-track-transparent">
                    {tips.map((tip, i) => <TipCard key={i} tip={tip} />)}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Empty state */}
          {!hasData && !loading && (
            <div className="flex flex-col items-center py-6 text-gray-400 dark:text-emerald-200/50">
              <AppIcon name="brain" size={30} className="mb-1.5 opacity-40" />
              <p className="text-xs">Add transactions to unlock AI insights</p>
            </div>
          )}

          {/* Loading state */}
          {loading && (
            <div className="flex items-center justify-center gap-2 py-4 text-gray-400 dark:text-emerald-300/70">
              <AppIcon name="refresh-cw" size={14} className="animate-spin" />
              <span className="text-xs">Analysing your finances…</span>
            </div>
          )}
        </motion.div>
      )}
      </AnimatePresence>
    </motion.div>
  );
};

export default AIRecommendations;
