import React from 'react';
import { motion } from 'framer-motion';
import { TrendingUp, TrendingDown, PiggyBank, AlertTriangle, CheckCircle, Wallet } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

const RiskBadge = ({ riskLevel, confidence }) => {
  const config = {
    Low: { bg: 'bg-green-100 dark:bg-green-950/50', text: 'text-green-700 dark:text-green-400', border: 'border-green-200 dark:border-green-800', icon: CheckCircle, dot: 'bg-green-500' },
    Medium: { bg: 'bg-yellow-100 dark:bg-yellow-950/50', text: 'text-yellow-700 dark:text-yellow-400', border: 'border-yellow-200 dark:border-yellow-800', icon: AlertTriangle, dot: 'bg-yellow-500' },
    High: { bg: 'bg-red-100 dark:bg-red-950/50', text: 'text-red-700 dark:text-red-400', border: 'border-red-200 dark:border-red-800', icon: AlertTriangle, dot: 'bg-red-500' },
  }[riskLevel] || { bg: 'bg-gray-100 dark:bg-slate-800', text: 'text-gray-600 dark:text-slate-300', border: 'border-gray-200 dark:border-slate-700', icon: AlertTriangle, dot: 'bg-gray-400' };
  
  const Icon = config.icon;
  
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.25 }}
      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border ${config.bg} ${config.text} ${config.border}`}
    >
      <span className={`w-2 h-2 rounded-full ${config.dot} animate-pulse`} />
      <Icon size={14} />
      <span className="text-sm font-semibold">{riskLevel} Risk</span>
      {confidence && <span className="text-xs opacity-70">({(confidence * 100).toFixed(0)}%)</span>}
    </motion.div>
  );
};

const StatCard = ({ title, value, subtitle, icon: Icon, colorClass, accentClass = 'from-emerald-500 to-teal-500', neonVariant = '', trend, prefix = '', index = 0 }) => (
  <motion.div
    initial={{ opacity: 0, y: 14 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: 0.28, delay: index * 0.05, ease: 'easeOut' }}
    whileHover={{ y: -5, scale: 1.015, transition: { duration: 0.16 } }}
    className={`mm-neon-card ${neonVariant} bg-white dark:bg-slate-800/90 rounded-2xl p-6 shadow-sm border border-slate-100 dark:border-slate-800 relative overflow-hidden group`}
  >
    <div className={`absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r ${accentClass} shadow-[0_0_12px_rgba(16,185,129,0.6)]`} />
    <div className="pointer-events-none absolute -top-12 -right-12 w-32 h-32 rounded-full bg-emerald-400/15 blur-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
    <div className="flex items-start justify-between mb-4 relative z-10">
      <div className={`p-3 rounded-xl shadow-sm transition-transform duration-200 group-hover:scale-110 ${colorClass}`}>
        <Icon size={22} className="text-white" />
      </div>
      {trend !== undefined && (
        <span className={`text-sm font-medium flex items-center gap-1 ${trend >= 0 ? 'text-green-500' : 'text-red-500'}`}>
          {trend >= 0 ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
          {Math.abs(trend).toFixed(1)}%
        </span>
      )}
    </div>
    <p className="text-gray-500 dark:text-slate-400 text-sm font-medium mb-1 relative z-10">{title}</p>
    <p className="text-2xl font-bold text-gray-800 dark:text-slate-100 relative z-10">{prefix}{typeof value === 'number' ? value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : value}</p>
    {subtitle && <p className="text-xs text-gray-400 dark:text-slate-500 mt-1 relative z-10">{subtitle}</p>}
  </motion.div>
);

const DashboardCards = ({ dashboardData, currency = 'USD' }) => {
  const { t } = useI18n();
  if (!dashboardData) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        {[...Array(5)].map((_, i) => (
          <div key={i} className="bg-white rounded-2xl p-6 shadow-sm border border-gray-100 animate-pulse">
            <div className="h-12 w-12 bg-gray-200 rounded-xl mb-4" />
            <div className="h-4 bg-gray-200 rounded mb-2 w-3/4" />
            <div className="h-6 bg-gray-200 rounded w-1/2" />
          </div>
        ))}
      </div>
    );
  }

  const currencySymbol = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[currency] || '৳';
  const {
    total_income = 0,
    total_expense = 0,
    net_balance = 0,
    all_time_net_balance,
    savings_rate = 0,
    is_filtered = false,
    is_all_time = false,
    month,
    year,
  } = dashboardData.current_month || {};
  const risk = dashboardData.risk_prediction || {};
  const periodLabel = is_all_time
    ? t('all_time')
    : is_filtered && month && year
    ? `${new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}`
    : t('this_month');

  const netSubtitle = is_all_time
    ? t('all_time')
    : is_filtered && all_time_net_balance !== undefined
    ? `${periodLabel} · All-time: ${currencySymbol}${Number(all_time_net_balance).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : t('current_month');

  const cards = [
    {
      title: t('net_balance'),
      value: net_balance,
      subtitle: netSubtitle,
      icon: Wallet,
      colorClass: net_balance >= 0 ? 'bg-gradient-to-br from-emerald-500 to-cyan-600 ring-2 ring-amber-400/45 shadow-[0_0_18px_rgba(16,185,129,0.45)]' : 'bg-gradient-to-br from-rose-500 to-red-600',
      accentClass: net_balance >= 0 ? 'from-emerald-500 via-cyan-400 to-amber-400' : 'from-rose-500 to-red-600',
      neonVariant: net_balance >= 0 ? 'mm-neon-cyan' : 'mm-neon-rose',
      prefix: currencySymbol,
    },
    {
      title: is_all_time ? `${t('income')} (${t('all_time')})` : t('monthly_income'),
      value: total_income,
      subtitle: periodLabel,
      icon: TrendingUp,
      colorClass: 'bg-gradient-to-br from-emerald-400 to-green-600 shadow-[0_0_16px_rgba(16,185,129,0.4)]',
      accentClass: 'from-emerald-400 to-green-500',
      neonVariant: '',
      prefix: currencySymbol,
    },
    {
      title: is_all_time ? `${t('expense')} (${t('all_time')})` : t('total_expenses'),
      value: total_expense,
      subtitle: periodLabel,
      icon: TrendingDown,
      colorClass: 'bg-gradient-to-br from-rose-500 to-orange-500 shadow-[0_0_16px_rgba(244,63,94,0.4)]',
      accentClass: 'from-rose-500 to-orange-400',
      neonVariant: 'mm-neon-rose',
      prefix: currencySymbol,
    },
    {
      title: t('savings_rate'),
      value: `${savings_rate.toFixed(1)}%`,
      subtitle: t('of_income_saved'),
      icon: PiggyBank,
      colorClass: savings_rate >= 20 ? 'bg-gradient-to-br from-teal-500 to-cyan-600 shadow-[0_0_16px_rgba(34,211,238,0.4)]' : savings_rate >= 10 ? 'bg-gradient-to-br from-amber-400 to-orange-500 shadow-[0_0_16px_rgba(245,158,11,0.4)]' : 'bg-gradient-to-br from-pink-500 to-rose-600 shadow-[0_0_16px_rgba(244,63,94,0.4)]',
      accentClass: savings_rate >= 20 ? 'from-teal-500 to-cyan-400' : savings_rate >= 10 ? 'from-amber-400 to-orange-500' : 'from-pink-500 to-rose-500',
      neonVariant: savings_rate >= 20 ? 'mm-neon-cyan' : savings_rate >= 10 ? 'mm-neon-amber' : 'mm-neon-rose',
      prefix: '',
    },
    {
      title: t('ai_risk_level'),
      value: risk.risk_level || 'N/A',
      subtitle: `Confidence: ${((risk.confidence_score || 0) * 100).toFixed(0)}%`,
      icon: AlertTriangle,
      colorClass: risk.risk_level === 'Low' ? 'bg-gradient-to-br from-emerald-500 to-teal-500 shadow-[0_0_16px_rgba(16,185,129,0.4)]' : risk.risk_level === 'High' ? 'bg-gradient-to-br from-red-500 to-rose-600 shadow-[0_0_16px_rgba(244,63,94,0.45)]' : 'bg-gradient-to-br from-amber-400 to-orange-500 shadow-[0_0_16px_rgba(245,158,11,0.45)]',
      accentClass: risk.risk_level === 'Low' ? 'from-emerald-400 to-teal-500' : risk.risk_level === 'High' ? 'from-red-500 to-rose-600' : 'from-amber-400 to-orange-500',
      neonVariant: risk.risk_level === 'Low' ? '' : risk.risk_level === 'High' ? 'mm-neon-rose' : 'mm-neon-amber',
      prefix: '',
    },
  ];

  const driverColors = [
    'bg-cyan-50 dark:bg-cyan-950/50 text-cyan-700 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800/60',
    'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
    'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        {cards.map((card, i) => (
          <StatCard key={i} index={i} {...card} />
        ))}
      </div>
      {risk.risk_level && (
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-sm text-gray-500 dark:text-slate-400 font-medium">AI Assessment:</span>
          <RiskBadge riskLevel={risk.risk_level} confidence={risk.confidence_score} />
          {risk.key_drivers && risk.key_drivers.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {risk.key_drivers.map((d, i) => (
                <span key={i} className={`text-xs font-medium px-2.5 py-1 rounded-full border ${driverColors[i % driverColors.length]}`}>{d}</span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default DashboardCards;
