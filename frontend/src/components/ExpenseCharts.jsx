import React, { useState } from 'react';
import {
  PieChart, Pie, Cell, Tooltip, Legend, ResponsiveContainer,
  BarChart, Bar, XAxis, YAxis, CartesianGrid, ReferenceLine,
  LineChart, Line
} from 'recharts';
import { BarChart2, PieChart as PieChartIcon } from 'lucide-react';

const COLORS = [
  '#09b279', '#14b8a6', '#e9af31', '#f43f5e',
  '#34d399', '#fbbf24', '#059669', '#6ee7b7'
];

const CATEGORY_COLORS = {
  'Food/Dining': '#e9af31',
  'Housing/Rent': '#14b8a6',
  'Transport': '#09b279',
  'Entertainment': '#fbbf24',
  'Utilities': '#34d399',
  'Healthcare': '#f43f5e',
  'Shopping': '#f97316',
  'Other': '#6ee7b7',
};

const CustomTooltip = ({ active, payload, label, currencySymbol }) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl shadow-lg p-3">
        {label && <p className="text-xs text-gray-500 mb-1">{label}</p>}
        {payload.map((entry, i) => (
          <p key={i} className="text-sm font-semibold" style={{ color: entry.color }}>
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
      <div className="bg-white border border-gray-200 rounded-xl shadow-lg p-3">
        <p className="font-semibold text-gray-800">{data.category}</p>
        <p className="text-sm text-gray-600">{currencySymbol}{Number(data.amount).toLocaleString('en-US', { minimumFractionDigits: 2 })}</p>
        <p className="text-xs text-gray-400">{Number(data.percentage).toFixed(1)}% of total</p>
      </div>
    );
  }
  return null;
};

const ExpenseCharts = ({ categoryBreakdown = [], weeklyTrend = [], monthlyIncome = 0, currency = 'USD' }) => {
  const [activeChart, setActiveChart] = useState('pie');
  const currencySymbol = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[currency] || '$';
  
  const dailyBudget = monthlyIncome / 30;
  const weeklyBudget = dailyBudget * 7;
  
  const weeklyData = weeklyTrend.map(w => ({
    ...w,
    budget: weeklyBudget,
  }));

  const pieData = categoryBreakdown.filter(c => c.amount > 0);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Expense Breakdown Pie Chart */}
      <div className="bg-white rounded-2xl p-6 shadow-sm border border-slate-100 hover:shadow-md transition-all duration-200">
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-lg font-semibold text-gray-800 flex items-center gap-2">
            <PieChartIcon size={20} className="text-emerald-500" />
            Expense Breakdown
          </h3>
        </div>
        {pieData.length === 0 ? (
          <div className="flex items-center justify-center h-48 text-gray-400">
            <div className="text-center">
              <PieChartIcon size={48} className="mx-auto mb-2 opacity-30" />
              <p>No expense data yet</p>
            </div>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            <PieChart>
              <Pie
                data={pieData}
                cx="50%"
                cy="50%"
                innerRadius={60}
                outerRadius={100}
                paddingAngle={3}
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
                formatter={(value) => <span className="text-xs text-gray-600">{value}</span>}
              />
            </PieChart>
          </ResponsiveContainer>
        )}
      </div>

      {/* Weekly Spending vs Budget */}
      <div className="bg-white rounded-2xl p-6 shadow-sm border border-slate-100 hover:shadow-md transition-all duration-200">
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-lg font-semibold text-gray-800 flex items-center gap-2">
            <BarChart2 size={20} className="text-amber-500" />
            Weekly Spending Trend
          </h3>
          <div className="flex gap-2">
            <button
              onClick={() => setActiveChart('bar')}
              className={`px-3 py-1 text-xs rounded-lg transition-colors ${
                activeChart === 'bar' ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-medium' : 'text-gray-500 hover:bg-gray-100'
              }`}
            >
              Bar
            </button>
            <button
              onClick={() => setActiveChart('line')}
              className={`px-3 py-1 text-xs rounded-lg transition-colors ${
                activeChart === 'line' ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-medium' : 'text-gray-500 hover:bg-gray-100'
              }`}
            >
              Line
            </button>
          </div>
        </div>
        {weeklyData.length === 0 ? (
          <div className="flex items-center justify-center h-48 text-gray-400">
            <div className="text-center">
              <BarChart2 size={48} className="mx-auto mb-2 opacity-30" />
              <p>No spending data yet</p>
            </div>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            {activeChart === 'bar' ? (
              <BarChart data={weeklyData} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2f2ea" />
                <XAxis dataKey="week" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip content={<CustomTooltip currencySymbol={currencySymbol} />} />
                <Bar dataKey="amount" fill="#09b279" name="Spent" radius={[4, 4, 0, 0]} />
                {weeklyBudget > 0 && <ReferenceLine y={weeklyBudget} stroke="#e9af31" strokeDasharray="5 5" label={{ value: 'Budget', position: 'right', fontSize: 10, fill: '#e9af31' }} />}
              </BarChart>
            ) : (
              <LineChart data={weeklyData} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2f2ea" />
                <XAxis dataKey="week" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip content={<CustomTooltip currencySymbol={currencySymbol} />} />
                <Line type="monotone" dataKey="amount" stroke="#09b279" strokeWidth={2.5} dot={{ fill: '#e9af31', stroke: '#09b279', strokeWidth: 2, r: 4 }} name="Spent" />
                {weeklyBudget > 0 && <Line type="monotone" dataKey="budget" stroke="#e9af31" strokeDasharray="5 5" strokeWidth={1.5} name="Budget" dot={false} />}
              </LineChart>
            )}
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
};

export default ExpenseCharts;
