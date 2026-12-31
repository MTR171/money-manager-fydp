import React from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, ArrowRight } from 'lucide-react';
import AppIcon from './AppIcon';
import {
  KpiIconBadge,
  KpiNetBalanceIcon,
  KpiIncomeIcon,
  KpiExpensesIcon,
  KpiSavingsIcon,
} from './icons/MoneyManagerIcons';
import { useI18n } from '../i18n/I18nContext';

const formatCompactK = (val, sym) => {
  const n = Math.abs(Number(val || 0));
  if (n >= 1000) {
    return `${sym}${(n / 1000).toFixed(n >= 10000 ? 1 : 1)}k`;
  }
  return `${sym}${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
};

const RiskBadge = ({ riskLevel, confidence }) => {
  const isLow = riskLevel === 'Low';
  const isHigh = riskLevel === 'High';
  const cls = isLow
    ? 'bg-[#10B981]/10 text-[#10B981] border-[#10B981]/30'
    : isHigh
    ? 'bg-[#F43F5E]/10 text-[#F43F5E] border-[#F43F5E]/30'
    : 'bg-[#F97316]/10 text-[#F97316] border-[#F97316]/30';
  const dotCls = isLow ? 'bg-[#10B981]' : isHigh ? 'bg-[#F43F5E]' : 'bg-[#F97316]';

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.25 }}
      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border ${cls}`}
    >
      <span className={`w-2 h-2 rounded-full ${dotCls}`} />
      {isLow ? (
        <CheckCircle2 size={14} strokeWidth={1.75} className="shrink-0" />
      ) : (
        <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0" />
      )}
      <span className="text-sm font-semibold">{riskLevel} Risk</span>
      {confidence > 0 && <span className="text-xs opacity-80 mm-tabular">({(confidence * 100).toFixed(0)}%)</span>}
    </motion.div>
  );
};

const DesktopStatCard = ({ title, value, subtitle, icon, customBadge, colorClass, accentClass = 'from-emerald-500 to-teal-500', prefix = '', index = 0 }) => (
  <motion.div
    initial={{ opacity: 0, y: 14 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: 0.28, delay: index * 0.05, ease: 'easeOut' }}
    whileHover={{ y: -4, transition: { duration: 0.16 } }}
    className="bg-white dark:bg-[#121A17] rounded-2xl p-5 sm:p-6 shadow-sm border border-slate-200 dark:border-[#1F2D27] relative overflow-hidden group"
  >
    <div className={`absolute top-0 inset-x-0 h-[2px] bg-gradient-to-r ${accentClass} opacity-65`} />
    <div className="flex items-start justify-between mb-4 relative z-10">
      {customBadge ? (
        <div className="transition-transform duration-200 group-hover:scale-105">
          {customBadge}
        </div>
      ) : (
        <div className={`w-11 h-11 rounded-xl flex items-center justify-center border border-[#1F2D27] transition-transform duration-200 group-hover:scale-105 ${colorClass}`}>
          <AppIcon name={icon} size={22} className="text-white" />
        </div>
      )}
    </div>
    <p className="text-gray-500 dark:text-[#8EA39A] text-xs sm:text-sm font-medium mb-1 relative z-10">{title}</p>
    <p className="text-2xl font-bold tracking-tight text-gray-800 dark:text-[#DCE7E2] relative z-10 mm-tabular">
      {prefix}{typeof value === 'number' ? value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : value}
    </p>
    {subtitle && <p className="text-xs text-gray-400 dark:text-[#8EA39A] mt-1 relative z-10 truncate">{subtitle}</p>}
  </motion.div>
);

const MobileKpiCard = ({ title, formattedValue, subtitle, icon, badgeCls, accentBarCls, pillText, pillCls }) => (
  <div className="relative overflow-hidden rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] p-3.5 flex flex-col justify-between min-w-0">
    <div className={`absolute top-0 inset-x-0 h-[2px] ${accentBarCls} opacity-75`} />
    <div className="flex items-center justify-between gap-1.5 mb-2">
      <div className="flex items-center gap-2 min-w-0">
        <span className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${badgeCls}`}>
          {icon}
        </span>
        <span className="text-[11px] font-medium text-gray-500 dark:text-[#8EA39A] truncate">
          {title}
        </span>
      </div>
      {pillText && (
        <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full mm-tabular shrink-0 ${pillCls}`}>
          {pillText}
        </span>
      )}
    </div>
    <p className="text-[17px] min-[390px]:text-[19px] font-bold tracking-tight text-gray-900 dark:text-[#DCE7E2] mm-tabular whitespace-nowrap leading-tight">
      {formattedValue}
    </p>
    {subtitle && (
      <p className="text-[10.5px] text-gray-400 dark:text-[#8EA39A] mt-1 truncate leading-tight">
        {subtitle}
      </p>
    )}
  </div>
);

const DashboardCards = ({
  dashboardData,
  currency = 'USD',
  flowScope = 'all',
  earmarkedInAmount = 0,
  onOpenInsights = null,
  onOpenUntagged = null,
}) => {
  const { t } = useI18n();
  if (!dashboardData) {
    return (
      <>
        <div className="grid grid-cols-2 gap-2.5 md:hidden">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-[104px] bg-white dark:bg-[#121A17] rounded-2xl border border-slate-200 dark:border-[#1F2D27] animate-pulse" />
          ))}
        </div>
        <div className="hidden md:grid sm:grid-cols-2 xl:grid-cols-5 gap-4">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="bg-white dark:bg-[#121A17] rounded-2xl p-6 border border-slate-200 dark:border-[#1F2D27] animate-pulse">
              <div className="h-12 w-12 bg-gray-200 dark:bg-[#18221E] rounded-xl mb-4" />
              <div className="h-4 bg-gray-200 dark:bg-[#18221E] rounded mb-2 w-3/4" />
              <div className="h-6 bg-gray-200 dark:bg-[#18221E] rounded w-1/2" />
            </div>
          ))}
        </div>
      </>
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
    unassigned_wallet_count = 0,
  } = dashboardData.current_month || {};
  const risk = dashboardData.risk_prediction || {};
  const netSaved = Number(total_income || 0) - Number(total_expense || 0);

  const periodLabel = is_all_time
    ? t('all_time')
    : is_filtered && month && year
    ? `${new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}`
    : t('this_month');

  const netSubtitle = is_all_time
    ? t('all_time')
    : is_filtered && all_time_net_balance !== undefined
    ? `All-time: ${currencySymbol}${Number(all_time_net_balance).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : t('current_month');

  const fmtAmt = (n) => {
    const num = Number(n || 0);
    const sign = num < 0 ? '-' : '';
    return `${sign}${currencySymbol}${Math.abs(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const incomeSubtitle =
    flowScope === 'core' && earmarkedInAmount > 0
      ? `+${formatCompactK(earmarkedInAmount, currencySymbol)} earmarked`
      : periodLabel;

  const isLowRisk = risk.risk_level === 'Low';
  const isHighRisk = risk.risk_level === 'High';
  const riskColor = isLowRisk ? 'text-[#10B981]' : isHighRisk ? 'text-[#F43F5E]' : 'text-[#F97316]';
  const riskConf = Math.round((risk.confidence_score || 0) * 100);

  const cards = [
    {
      title: t('net_balance'),
      value: net_balance,
      subtitle: netSubtitle,
      customBadge: (
        <KpiIconBadge variant="balance" className="text-slate-700 dark:text-[#DCE7E2]">
          <KpiNetBalanceIcon size={21} strokeWidth={1.75} primaryColor="currentColor" />
        </KpiIconBadge>
      ),
      accentClass: net_balance >= 0 ? 'from-[#14B8A6] to-[#10B981]' : 'from-[#F43F5E] to-rose-600',
      prefix: currencySymbol,
    },
    {
      title: is_all_time ? `${t('income')} (${t('all_time')})` : t('monthly_income'),
      value: total_income,
      subtitle: incomeSubtitle,
      customBadge: (
        <KpiIconBadge variant="income" className="text-emerald-600 dark:text-[#10B981]">
          <KpiIncomeIcon size={21} strokeWidth={1.9} />
        </KpiIconBadge>
      ),
      accentClass: 'from-[#10B981] to-[#14B8A6]',
      prefix: currencySymbol,
    },
    {
      title: is_all_time ? `${t('expense')} (${t('all_time')})` : t('total_expenses'),
      value: total_expense,
      subtitle: periodLabel,
      customBadge: (
        <KpiIconBadge variant="expenses" className="text-orange-500 dark:text-[#F97316]">
          <KpiExpensesIcon size={21} strokeWidth={1.9} />
        </KpiIconBadge>
      ),
      accentClass: 'from-[#F97316] to-[#F43F5E]',
      prefix: currencySymbol,
    },
    {
      title: t('savings_rate'),
      value: `${Number(savings_rate || 0).toFixed(1)}%`,
      subtitle: `${fmtAmt(netSaved)} · ${t('of_income_saved')}`,
      customBadge: (
        <KpiIconBadge variant="savings" className="text-slate-700 dark:text-[#DCE7E2]">
          <KpiSavingsIcon size={21} strokeWidth={1.75} primaryColor="currentColor" />
        </KpiIconBadge>
      ),
      accentClass: 'from-[#F43F5E] to-[#F97316]',
      prefix: '',
    },
    {
      title: t('ai_risk_level'),
      value: risk.risk_level || 'N/A',
      subtitle: `Confidence: ${riskConf}%`,
      icon: risk.risk_level === 'Low' ? 'shield-check' : 'alert-triangle',
      colorClass: isLowRisk
        ? 'bg-[#10B981]/15 border-[#10B981]/35 text-[#10B981]'
        : isHighRisk
        ? 'bg-[#F43F5E]/15 border-[#F43F5E]/35 text-[#F43F5E]'
        : 'bg-[#F97316]/15 border-[#F97316]/35 text-[#F97316]',
      accentClass: isLowRisk ? 'from-[#10B981] to-[#14B8A6]' : isHighRisk ? 'from-[#F43F5E] to-rose-600' : 'from-[#F97316] to-amber-500',
      prefix: '',
    },
  ];

  const driverColors = [
    'bg-[#18221E] text-[#14B8A6] border-[#1F2D27]',
    'bg-[#18221E] text-[#10B981] border-[#1F2D27]',
    'bg-[#18221E] text-[#F97316] border-[#1F2D27]',
  ];

  return (
    <div className="space-y-3 md:space-y-4">
      {/* Mobile (< md): Crisp 2x2 KPI Grid — all 4 core metrics simultaneously above the fold */}
      <div className="grid grid-cols-2 gap-2.5 md:hidden">
        <MobileKpiCard
          title={t('net_balance')}
          formattedValue={fmtAmt(net_balance)}
          subtitle={netSubtitle}
          badgeCls="bg-[#14B8A6]/10 border-[#14B8A6]/35 text-[#14B8A6]"
          accentBarCls={net_balance >= 0 ? 'bg-[#14B8A6]' : 'bg-[#F43F5E]'}
          icon={<KpiNetBalanceIcon size={17} strokeWidth={1.75} primaryColor="#DCE7E2" accentColor="#14B8A6" />}
        />
        <MobileKpiCard
          title={is_all_time ? t('income') : 'Income'}
          formattedValue={fmtAmt(total_income)}
          subtitle={incomeSubtitle}
          badgeCls="bg-[#10B981]/10 border-[#10B981]/35 text-[#10B981]"
          accentBarCls="bg-[#10B981]"
          icon={<KpiIncomeIcon size={17} strokeWidth={1.9} />}
        />
        <MobileKpiCard
          title={is_all_time ? t('expense') : 'Expenses'}
          formattedValue={fmtAmt(total_expense)}
          subtitle={periodLabel}
          badgeCls="bg-[#F97316]/10 border-[#F97316]/35 text-[#F97316]"
          accentBarCls="bg-[#F97316]"
          icon={<KpiExpensesIcon size={17} strokeWidth={1.9} />}
        />
        <MobileKpiCard
          title="Savings"
          formattedValue={fmtAmt(netSaved)}
          subtitle={flowScope === 'core' ? 'Core net saved' : t('of_income_saved')}
          pillText={`${Number(savings_rate || 0).toFixed(1)}%`}
          pillCls={netSaved >= 0 ? 'bg-[#10B981]/15 text-[#10B981]' : 'bg-[#F43F5E]/15 text-[#F43F5E]'}
          badgeCls="bg-[#F43F5E]/10 border-[#F43F5E]/35 text-[#F43F5E]"
          accentBarCls="bg-[#F43F5E]"
          icon={<KpiSavingsIcon size={17} strokeWidth={1.75} primaryColor="#DCE7E2" accentColor="#F43F5E" />}
        />
      </div>

      {/* Mobile (< md): Compact clickable single-row Risk / Insights Strip */}
      {risk.risk_level && (
        <div className="md:hidden flex items-center justify-between gap-2 px-3 py-2.5 rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27]">
          <button
            type="button"
            onClick={() => onOpenInsights?.()}
            className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
          >
            {isLowRisk ? (
              <CheckCircle2 size={15} strokeWidth={1.75} className="text-[#10B981] shrink-0" />
            ) : (
              <AlertTriangle size={15} strokeWidth={1.75} className={`${riskColor} shrink-0`} />
            )}
            <span className={`text-xs font-bold whitespace-nowrap ${riskColor}`}>
              Risk: {risk.risk_level}
            </span>
            {riskConf > 0 && (
              <span className="text-[11px] text-gray-400 dark:text-[#8EA39A] mm-tabular whitespace-nowrap">
                ({riskConf}%)
              </span>
            )}
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            {unassigned_wallet_count > 0 && (
              <button
                type="button"
                onClick={() => (onOpenUntagged ? onOpenUntagged() : onOpenInsights?.())}
                className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#18221E] border border-slate-200 dark:border-[#1F2D27] text-gray-600 dark:text-[#8EA39A] mm-tabular whitespace-nowrap"
              >
                {unassigned_wallet_count} untagged
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenInsights?.()}
              aria-label="Open Insights"
              className="p-1 text-[#10B981]"
            >
              <ArrowRight size={15} strokeWidth={2} />
            </button>
          </div>
        </div>
      )}

      {/* Desktop (>= md): 5-card grid + AI Assessment row */}
      <div className="hidden md:grid sm:grid-cols-2 xl:grid-cols-5 gap-4">
        {cards.map((card, i) => (
          <DesktopStatCard key={i} index={i} {...card} />
        ))}
      </div>
      {risk.risk_level && (
        <div className="hidden md:flex flex-wrap items-center gap-2 sm:gap-3 min-w-0 max-w-full">
          <span className="text-sm text-gray-500 dark:text-[#8EA39A] font-medium shrink-0">AI Assessment:</span>
          <RiskBadge riskLevel={risk.risk_level} confidence={risk.confidence_score} />
          {risk.key_drivers && risk.key_drivers.length > 0 && (
            <div className="flex flex-wrap gap-1.5 sm:gap-2 min-w-0 max-w-full">
              {risk.key_drivers.map((d, i) => (
                <span key={i} className={`text-xs font-medium px-2.5 py-1 rounded-full border whitespace-normal break-words max-w-full mm-tabular ${driverColors[i % driverColors.length]}`}>{d}</span>
              ))}
            </div>
          )}
          {unassigned_wallet_count > 0 && (
            <span className="text-[11px] font-medium px-2.5 py-1 rounded-full border border-slate-200 dark:border-[#1F2D27] bg-slate-50 dark:bg-[#121A17] text-slate-500 dark:text-[#8EA39A] mm-tabular">
              {unassigned_wallet_count} entries untagged (no wallet)
            </span>
          )}
        </div>
      )}
    </div>
  );
};

export default DashboardCards;
