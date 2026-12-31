import React, { useState } from 'react';
import { motion } from 'framer-motion';
import {
  PieChart, Pie, Cell, Tooltip, Legend, ResponsiveContainer,
  BarChart, Bar, XAxis, YAxis, CartesianGrid, ReferenceLine,
  AreaChart, Area
} from 'recharts';
import { BreakdownIcon, WeeklyTrendIcon } from './icons/MoneyManagerIcons';
import { useI18n } from '../i18n/I18nContext';

const COLORS = [
  '#f59e0b', '#06b6d4', '#10b981', '#8b5cf6',
  '#3b82f6', '#f43f5e', '#f97316', '#84cc16'
];

const CATEGORY_COLORS = {
  'Food/Dining': '#f59e0b',     // Warm Gold
  'Housing/Rent': '#3b82f6',    // Bright Blue
  'Transport': '#10b981',       // Emerald Green
  'Entertainment': '#8b5cf6',   // Electric Violet
  'Utilities': '#06b6d4',       // Vibrant Cyan
  'Healthcare': '#f43f5e',      // Coral Rose
  'Shopping': '#f97316',        // Vivid Orange
  'Other': '#84cc16',           // Fresh Lime
};

const CustomTooltip = ({ active, payload, label, currencySymbol }) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-white dark:bg-[#102119] border border-gray-200 dark:border-[#224032] rounded-xl shadow-lg p-3">
        {label && <p className="text-xs text-gray-500 dark:text-emerald-200/70 mb-1">{label}</p>}
        {payload.map((entry, i) => (
          <p key={i} className="text-sm font-semibold" style={{ color: entry.color || '#10b981' }}>
            {entry.name}: {currencySymbol}{Number(entry.value).toLocaleString('en-US', { minimumFractionDigits: 2 })}
          </p>
        ))}
      </div>
    );
  }
  return null;
};

const PieTooltip = ({ active, payload, currencySymbol }) => {
  if (active && payload && payload.length) {
    const data = payload[0].payload;
    return (
      <div className="bg-white dark:bg-[#102119] border border-gray-200 dark:border-[#224032] rounded-xl shadow-lg p-3">
        <p className="font-semibold text-gray-800 dark:text-emerald-50">{data.category}</p>
        <p className="text-sm text-gray-600 dark:text-emerald-200">{currencySymbol}{Number(data.amount).toLocaleString('en-US', { minimumFractionDigits: 2 })}</p>
        <p className="text-xs text-gray-400 dark:text-emerald-300/70">{Number(data.percentage).toFixed(1)}% of total</p>
      </div>
    );
  }
  return null;
};

const ExpenseCharts = ({ categoryBreakdown = [], weeklyTrend = [], monthlyIncome = 0, currency = 'USD' }) => {
  const { t } = useI18n();
  const [activeChart, setActiveChart] = useState('pie');
  const currencySymbol = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[currency] || '$';
  
  const dailyBudget = monthlyIncome / 30;
  const weeklyBudget = dailyBudget * 7;
  
  const weeklyData = weeklyTrend.map(w => ({
    ...w,
    budget: weeklyBudget,
  }));

  const pieData = categoryBreakdown.filter(c => c.amount > 0);
  const totalPieSpend = pieData.reduce((s, c) => s + Number(c.amount || 0), 0);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Expense Breakdown Pie Chart */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32 }}
        whileHover={{ y: -3 }}
        className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800/90 rounded-2xl p-6 shadow-sm border border-slate-100 dark:border-slate-800 relative overflow-hidden group"
      >
        <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-amber-400 via-emerald-500 to-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.5)]" />
        <div className="pointer-events-none absolute -top-14 -right-14 w-36 h-36 rounded-full bg-cyan-400/15 blur-2xl opacity-45 group-hover:opacity-100 transition-opacity duration-300" />
        <div className="flex items-center justify-between mb-6 relative z-10">
          <h3 className="text-lg font-semibold text-gray-800 dark:text-emerald-50 flex items-center gap-2.5">
            <span className="inline-flex p-1.5 rounded-lg bg-emerald-50 dark:bg-[#121A17] border border-emerald-200 dark:border-[#1F2D27] text-slate-700 dark:text-[#DCE7E2]">
              <BreakdownIcon size={19} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" />
            </span>
            {t('expense_breakdown')}
          </h3>
        </div>
        {pieData.length === 0 ? (
          <div className="flex items-center justify-center h-48 text-gray-400 dark:text-emerald-200/50">
            <div className="text-center">
              <BreakdownIcon size={42} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" className="mx-auto mb-2 opacity-40" />
              <p className="text-sm">{t('no_expense_data')}</p>
            </div>
          </div>
        ) : (
          <div className="relative h-[280px]">
            <ResponsiveContainer width="100%" height={280}>
              <PieChart>
                <Pie
                  data={pieData}
                  cx="50%"
                  cy="48%"
                  innerRadius={58}
                  outerRadius={96}
                  paddingAngle={3}
                  stroke="rgba(9, 20, 16, 0.25)"
                  dataKey="amount"
                  nameKey="category"
                >
                  {pieData.map((entry, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={CATEGORY_COLORS[entry.category] || COLORS[index % COLORS.length]}
                    />
                  ))}
                </Pie>
                <Tooltip content={<PieTooltip currencySymbol={currencySymbol} />} />
                <Legend
                  formatter={(value) => <span className="text-xs text-gray-600 dark:text-emerald-200/80">{value}</span>}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-x-0 top-[44%] -translate-y-1/2 flex flex-col items-center justify-center text-center">
              <span className="text-[10px] uppercase tracking-wider font-semibold text-gray-400 dark:text-emerald-300/70">Total</span>
              <span className="text-sm sm:text-base font-bold text-gray-800 dark:text-emerald-50 mm-tabular">
                {currencySymbol}{totalPieSpend.toLocaleString('en-US', { maximumFractionDigits: 0 })}
              </span>
            </div>
          </div>
        )}
      </motion.div>

      {/* Weekly Spending vs Budget */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, delay: 0.08 }}
        whileHover={{ y: -3 }}
        className="mm-neon-card mm-neon-amber bg-white dark:bg-slate-800/90 rounded-2xl p-6 shadow-sm border border-slate-100 dark:border-slate-800 relative overflow-hidden group"
      >
        <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-emerald-500 via-teal-400 to-amber-400 shadow-[0_0_12px_rgba(16,185,129,0.5)]" />
        <div className="pointer-events-none absolute -top-14 -right-14 w-36 h-36 rounded-full bg-amber-400/15 blur-2xl opacity-45 group-hover:opacity-100 transition-opacity duration-300" />
        <div className="flex items-center justify-between mb-6 relative z-10">
          <h3 className="text-lg font-semibold text-gray-800 dark:text-emerald-50 flex items-center gap-2.5">
            <span className="inline-flex p-1.5 rounded-lg bg-emerald-50 dark:bg-[#121A17] border border-emerald-200 dark:border-[#1F2D27] text-slate-700 dark:text-[#DCE7E2]">
              <WeeklyTrendIcon size={19} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" />
            </span>
            {t('weekly_spending_trend')}
          </h3>
          <div className="flex gap-1.5 bg-[#efe8d8] dark:bg-[#0d1c15] p-1 rounded-xl border border-[#dfd3bc] dark:border-emerald-900/50 shadow-inner">
            <button
              onClick={() => setActiveChart('bar')}
              className={`px-3 py-1 text-xs rounded-lg transition-all outline-none focus:outline-none ${
                activeChart === 'bar' ? 'bg-gradient-to-b from-emerald-400 to-teal-600 text-white font-semibold shadow-[0_4px_12px_rgba(16,185,129,0.4),inset_0_1px_0_rgba(255,255,255,0.4)]' : 'text-gray-600 dark:text-emerald-200/70 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Bar
            </button>
            <button
              onClick={() => setActiveChart('line')}
              className={`px-3 py-1 text-xs rounded-lg transition-all outline-none focus:outline-none ${
                activeChart === 'line' ? 'bg-gradient-to-b from-emerald-400 to-teal-600 text-white font-semibold shadow-[0_4px_12px_rgba(16,185,129,0.4),inset_0_1px_0_rgba(255,255,255,0.4)]' : 'text-gray-600 dark:text-emerald-200/70 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Line
            </button>
          </div>
        </div>
        {weeklyData.length === 0 ? (
          <div className="flex items-center justify-center h-48 text-gray-400 dark:text-emerald-200/50">
            <div className="text-center">
              <WeeklyTrendIcon size={42} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" className="mx-auto mb-2 opacity-40" />
              <p className="text-sm">{t('no_expense_data')}</p>
            </div>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            {activeChart === 'bar' ? (
              <BarChart data={weeklyData} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
                <defs>
                  <linearGradient id="weeklyBarGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" />
                    <stop offset="55%" stopColor="#06b6d4" />
                    <stop offset="100%" stopColor="#3b82f6" />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(16, 185, 129, 0.14)" />
                <XAxis dataKey="week" tick={{ fontSize: 11, fill: '#8fb8a6' }} axisLine={{ stroke: 'rgba(16, 185, 129, 0.2)' }} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#8fb8a6' }} axisLine={false} tickLine={false} />
                <Tooltip content={<CustomTooltip currencySymbol={currencySymbol} />} />
                <Bar dataKey="amount" fill="url(#weeklyBarGrad)" name="Spent" radius={[6, 6, 0, 0]} />
                {weeklyBudget > 0 && <ReferenceLine y={weeklyBudget} stroke="#f59e0b" strokeDasharray="5 5" strokeWidth={2} label={{ value: 'Budget', position: 'right', fontSize: 10, fill: '#f59e0b' }} />}
              </BarChart>
            ) : (
              <AreaChart data={weeklyData} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
                <defs>
                  <linearGradient id="weeklyLineStroke" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#06b6d4" />
                    <stop offset="50%" stopColor="#10b981" />
                    <stop offset="100%" stopColor="#f59e0b" />
                  </linearGradient>
                  <linearGradient id="weeklyAreaFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" stopOpacity={0.32} />
                    <stop offset="65%" stopColor="#06b6d4" stopOpacity={0.10} />
                    <stop offset="100%" stopColor="#10b981" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(16, 185, 129, 0.14)" />
                <XAxis dataKey="week" tick={{ fontSize: 11, fill: '#8fb8a6' }} axisLine={{ stroke: 'rgba(16, 185, 129, 0.2)' }} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#8fb8a6' }} axisLine={false} tickLine={false} />
                <Tooltip content={<CustomTooltip currencySymbol={currencySymbol} />} />
                <Area type="monotone" dataKey="amount" stroke="url(#weeklyLineStroke)" strokeWidth={3} fill="url(#weeklyAreaFill)" dot={{ fill: '#f59e0b', stroke: '#10b981', strokeWidth: 2, r: 4.5 }} activeDot={{ r: 6, fill: '#f59e0b', stroke: '#ffffff', strokeWidth: 2 }} name="Spent" />
                {weeklyBudget > 0 && <ReferenceLine y={weeklyBudget} stroke="#f43f5e" strokeDasharray="5 5" strokeWidth={1.75} label={{ value: 'Budget', position: 'right', fontSize: 10, fill: '#f43f5e' }} />}
              </AreaChart>
            )}
          </ResponsiveContainer>
        )}
      </motion.div>
    </div>
  );
};

export default ExpenseCharts;
