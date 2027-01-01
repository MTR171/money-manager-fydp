import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Legend, PieChart, Pie, Cell } from 'recharts';
import apiClient, { analyticsAPI, transactionsAPI } from '../api/client';
import AppIcon from './AppIcon';
import { useI18n } from '../i18n/I18nContext';

const fmt = (amount, currency = 'BDT') => {
  const symbols = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' };
  const sym = symbols[currency] || '৳';
  return `${sym}${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
};

const CATEGORY_COLORS = ['#f59e0b', '#eab308', '#06b6d4', '#10b981', '#8b5cf6', '#3b82f6', '#f43f5e', '#f97316', '#14b8a6', '#84cc16'];

const MONTHS = [
  { val: 1, label: 'January' }, { val: 2, label: 'February' }, { val: 3, label: 'March' },
  { val: 4, label: 'April' }, { val: 5, label: 'May' }, { val: 6, label: 'June' },
  { val: 7, label: 'July' }, { val: 8, label: 'August' }, { val: 9, label: 'September' },
  { val: 10, label: 'October' }, { val: 11, label: 'November' }, { val: 12, label: 'December' }
];
const YEARS = [2024, 2025, 2026, 2027];

export default function ReportsView({ currency = 'BDT' }) {
  const { t } = useI18n();
  const [trendMonths, setTrendMonths] = useState(6);
  const [trendData, setTrendData] = useState([]);
  const [trendLoading, setTrendLoading] = useState(true);

  const [catMonth, setCatMonth] = useState(new Date().getMonth() + 1);
  const [catYear, setCatYear] = useState(new Date().getFullYear());
  const [catData, setCatData] = useState([]);
  const [catLoading, setCatLoading] = useState(true);

  const [forecast, setForecast] = useState([]);
  const [forecastMeta, setForecastMeta] = useState({ total_projected: 0, forecast_month: '' });
  const [anomalies, setAnomalies] = useState([]);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [anomaliesLoading, setAnomaliesLoading] = useState(false);
  const [showForecast, setShowForecast] = useState(false);
  const [showAnomalies, setShowAnomalies] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const fetchTrend = async () => {
    try {
      setTrendLoading(true);
      const res = await apiClient.get('/api/analytics/cashflow-trend', { params: { months: trendMonths } });
      setTrendData(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error(err);
    } finally {
      setTrendLoading(false);
    }
  };

  const fetchCategories = async () => {
    try {
      setCatLoading(true);
      const res = await apiClient.get('/api/transactions/summary/category-breakdown', { params: { month: catMonth, year: catYear } });
      setCatData(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error(err);
    } finally {
      setCatLoading(false);
    }
  };

  useEffect(() => { fetchTrend(); }, [trendMonths]);
  useEffect(() => { fetchCategories(); }, [catMonth, catYear]);

  const normalizedCatData = catData.map(item => ({
    name: item.category || item.name,
    value: Number(item.total || item.amount || 0)
  })).filter(item => item.value > 0);

  const totalNormalized = normalizedCatData.reduce((sum, i) => sum + i.value, 0);

  // ── Monthly Statement PDF Export (Summary + Itemized Transactions) ──────────
  const handleExportPDF = async () => {
    setExportingPdf(true);
    try {
      const jsPDFModule = await import('jspdf');
      const jsPDF = jsPDFModule.default || jsPDFModule.jsPDF;
      const { default: autoTable } = await import('jspdf-autotable');

      const padM = String(catMonth).padStart(2, '0');
      const lastDay = new Date(catYear, catMonth, 0).getDate();
      let monthTxs = [];
      try {
        const txRes = await transactionsAPI.list({
          start_date: `${catYear}-${padM}-01T00:00:00`,
          end_date: `${catYear}-${padM}-${lastDay}T23:59:59`,
          limit: 500,
        });
        monthTxs = Array.isArray(txRes.data) ? txRes.data : [];
      } catch {
        monthTxs = [];
      }

      const monthIncome = monthTxs.filter(x => x.type === 'income').reduce((s, x) => s + Number(x.amount || 0), 0);
      const monthExpense = monthTxs.filter(x => x.type === 'expense').reduce((s, x) => s + Number(x.amount || 0), 0);

      const doc = new jsPDF();
      const monthLabel = MONTHS.find(m => m.val === catMonth)?.label || '';
      doc.setFontSize(18);
      doc.setTextColor(16, 185, 129);
      doc.text('Money Manager AI', 14, 18);
      doc.setFontSize(12);
      doc.setTextColor(50, 50, 50);
      doc.text(`Monthly Financial Statement — ${monthLabel} ${catYear}`, 14, 26);
      doc.setFontSize(9);
      doc.setTextColor(120, 120, 120);
      doc.text(`Generated: ${new Date().toLocaleDateString('en-BD')} | Currency: ${currency}`, 14, 33);

      // Summary totals line
      doc.setFontSize(10);
      doc.setTextColor(30, 30, 30);
      doc.text(
        `Income: ${monthIncome.toLocaleString('en-US', { minimumFractionDigits: 2 })}   |   ` +
        `Expenses: ${(monthExpense || totalNormalized).toLocaleString('en-US', { minimumFractionDigits: 2 })}   |   ` +
        `Net: ${(monthIncome - (monthExpense || totalNormalized)).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
        14,
        42
      );

      let cursorY = 48;

      if (normalizedCatData.length > 0) {
        doc.setFontSize(11);
        doc.setTextColor(16, 185, 129);
        doc.text('Category Breakdown', 14, cursorY);
        autoTable(doc, {
          startY: cursorY + 4,
          head: [['Category', `Amount (${currency})`, '% of Total']],
          body: normalizedCatData.map(d => [
            d.name,
            Number(d.value).toLocaleString('en-US', { minimumFractionDigits: 2 }),
            totalNormalized > 0 ? ((d.value / totalNormalized) * 100).toFixed(1) + '%' : '0%',
          ]),
          headStyles: { fillColor: [16, 185, 129], textColor: 255, fontStyle: 'bold' },
          alternateRowStyles: { fillColor: [240, 253, 244] },
          styles: { fontSize: 9 },
        });
        cursorY = (doc.lastAutoTable?.finalY || cursorY + 40) + 12;
      }

      if (monthTxs.length > 0) {
        if (cursorY > 240) {
          doc.addPage();
          cursorY = 20;
        }
        doc.setFontSize(11);
        doc.setTextColor(16, 185, 129);
        doc.text(`Transactions (${monthTxs.length})`, 14, cursorY);
        autoTable(doc, {
          startY: cursorY + 4,
          head: [['Date', 'Type', 'Category', `Amount (${currency})`, 'Note']],
          body: monthTxs.map(tx => [
            new Date(tx.date).toLocaleDateString(),
            tx.type,
            tx.category,
            Number(tx.amount).toLocaleString('en-US', { minimumFractionDigits: 2 }),
            tx.note || '-',
          ]),
          headStyles: { fillColor: [5, 150, 105], textColor: 255, fontStyle: 'bold' },
          alternateRowStyles: { fillColor: [248, 250, 252] },
          styles: { fontSize: 8 },
        });
      }

      doc.save(`money-manager-statement-${catYear}-${padM}.pdf`);
    } catch (err) {
      console.error('PDF export error:', err);
      alert('PDF export failed. Please try again.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleShowForecast = async () => {
    if (showForecast) { setShowForecast(false); return; }
    setForecastLoading(true);
    try {
      const res = await analyticsAPI.getForecast();
      setForecast(res.data?.forecast || []);
      setForecastMeta({
        total_projected: res.data?.total_projected || 0,
        forecast_month: res.data?.forecast_month || '',
      });
      setShowForecast(true);
    } catch (e) { console.error(e); }
    finally { setForecastLoading(false); }
  };

  const handleShowAnomalies = async () => {
    if (showAnomalies) { setShowAnomalies(false); return; }
    setAnomaliesLoading(true);
    try {
      const res = await analyticsAPI.getAnomalies();
      setAnomalies(res.data?.anomalies || []);
      setShowAnomalies(true);
    } catch (e) { console.error(e); }
    finally { setAnomaliesLoading(false); }
  };

  const CustomTooltip = ({ active, payload, label }) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-white dark:bg-slate-800 p-3 border border-slate-100 dark:border-slate-700 shadow-lg rounded-lg">
          <p className="font-semibold text-slate-800 dark:text-slate-100 mb-2">{label}</p>
          {payload.map((entry, index) => (
            <p key={index} style={{ color: entry.color }} className="text-sm">
              {entry.name}: {fmt(entry.value, currency)}
            </p>
          ))}
        </div>
      );
    }
    return null;
  };

  return (
    <div className="p-2 sm:p-4 min-h-screen space-y-6 overflow-x-hidden">
      {/* Header + Action Buttons */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">{t('reports')} & Analytics</h1>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleShowForecast}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-all ${
              showForecast
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-[0_0_16px_rgba(16,185,129,0.4)]'
                : 'bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
            }`}
          >
            <AppIcon name="trending-up" size={15} /> {forecastLoading ? 'Loading...' : t('forecast')}
          </button>
          <button
            type="button"
            onClick={handleShowAnomalies}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-all ${
              showAnomalies
                ? 'bg-amber-500 text-white border-amber-500 shadow-[0_0_16px_rgba(245,190,65,0.4)]'
                : 'bg-white dark:bg-slate-800 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-50 dark:hover:bg-amber-950/40'
            }`}
          >
            <AppIcon name="alert-triangle" size={15} /> {anomaliesLoading ? 'Checking...' : t('anomalies')}
          </button>
          <button
            type="button"
            onClick={handleExportPDF}
            disabled={exportingPdf}
            className="mm-neon-btn flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-gradient-to-r from-emerald-600 to-teal-500 hover:from-emerald-500 hover:to-teal-400 text-white transition-all disabled:opacity-60"
          >
            <AppIcon name="download" size={15} /> {exportingPdf ? 'Generating PDF...' : t('export_pdf')}
          </button>
        </div>
      </div>

      {/* Spending Forecast Panel */}
      {showForecast && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800 p-5 rounded-2xl shadow-sm border border-emerald-200/70 dark:border-emerald-800/50 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <AppIcon name="trending-up" size={18} className="text-emerald-500" /> Personal Spending Forecast ({forecastMeta.forecast_month})
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Projected end-of-month total based on your historical spending velocity: <strong className="text-emerald-500 mm-tabular">{fmt(forecastMeta.total_projected, currency)}</strong>
              </p>
            </div>
          </div>
          {forecast.length === 0 ? (
            <p className="text-sm text-slate-400">Not enough historical transactions to forecast yet.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {forecast.map((item) => (
                <div key={item.category} className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-100 dark:border-slate-700">
                  <div className="flex justify-between items-center mb-1">
                    <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">{item.category}</span>
                    <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 mm-tabular">{item.pct_used}%</span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mm-tabular">
                    Spent: <strong>{fmt(item.spent_so_far, currency)}</strong> / Projected: <strong>{fmt(item.projected_total, currency)}</strong>
                  </p>
                  <div className="w-full bg-slate-200 dark:bg-slate-700 rounded-full h-1.5 mt-2 overflow-hidden">
                    <div className="bg-emerald-500 h-1.5 rounded-full" style={{ width: `${Math.min(item.pct_used, 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </motion.div>
      )}

      {/* Anomaly Alerts Panel */}
      {showAnomalies && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="mm-neon-card mm-neon-amber bg-white dark:bg-slate-800 p-5 rounded-2xl shadow-sm border border-amber-200/70 dark:border-amber-800/50 space-y-3"
        >
          <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <AppIcon name="alert-triangle" size={18} className="text-amber-500" /> Anomaly Detection (3x Above Category Average)
          </h2>
          {anomalies.length === 0 ? (
            <p className="text-sm text-emerald-600 dark:text-emerald-400">No unusual spending spikes detected in your transaction history!</p>
          ) : (
            <div className="space-y-2">
              {anomalies.map((a) => (
                <div key={a.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
                  <div>
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {a.category} — {fmt(a.amount, currency)}
                      <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-300 font-bold">
                        {a.multiplier}x avg
                      </span>
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {a.note || 'No note'} · Category avg: {fmt(a.category_avg, currency)} · {new Date(a.date).toLocaleDateString()}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </motion.div>
      )}

      {/* Section A: Cashflow Trend */}
      <motion.div
        whileHover={{ y: -3 }}
        className="mm-neon-card bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-700 relative overflow-hidden"
      >
        <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(16,185,129,0.5)]" />
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4">
          <h2 className="text-lg font-semibold text-slate-800 dark:text-slate-100">Cashflow Trend</h2>
          <div className="flex bg-slate-100 dark:bg-slate-900 rounded-lg p-1">
            {[3, 6, 12].map(m => (
              <button
                key={m}
                onClick={() => setTrendMonths(m)}
                className={`relative px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  trendMonths === m ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
                }`}
              >
                {trendMonths === m && (
                  <motion.span layoutId="reports-months-pill" transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                    className="absolute inset-0 rounded-md bg-white dark:bg-[#1a3428] border border-emerald-400/40 shadow-[0_0_12px_rgba(16,185,129,0.25)]" />
                )}
                <span className="relative z-10">{m}M</span>
              </button>
            ))}
          </div>
        </div>

        <div className="h-80 w-full">
          {trendLoading ? (
            <div className="w-full h-full bg-slate-50 dark:bg-slate-700 animate-pulse rounded-xl"></div>
          ) : trendData.length === 0 ? (
            <div className="w-full h-full flex items-center justify-center text-slate-400">{t('no_data')}</div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={trendData} margin={{ top: 10, right: 8, left: 0, bottom: 20 }}>
                <XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fill: '#64748b', fontSize: 11 }} dy={10} />
                <YAxis
                  width={44}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#64748b', fontSize: 11 }}
                  tickFormatter={(val) => {
                    const n = Number(val || 0);
                    if (Math.abs(n) >= 100000) return `${(n / 1000).toFixed(0)}k`;
                    if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
                    return `${n}`;
                  }}
                />
                <Tooltip content={<CustomTooltip />} cursor={{ fill: 'rgba(16, 185, 129, 0.08)' }} />
                <Legend iconType="circle" wrapperStyle={{ paddingTop: '20px' }} />
                <Bar dataKey="income" name={t('income')} fill="#10b981" radius={[4, 4, 0, 0]} barSize={32} />
                <Bar dataKey="expense" name={t('expense')} fill="#f43f5e" radius={[4, 4, 0, 0]} barSize={32} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </motion.div>

      {/* Section B: Category Spending */}
      <motion.div
        whileHover={{ y: -3 }}
        className="mm-neon-card mm-neon-cyan bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-700 relative overflow-hidden"
      >
        <div className="absolute top-0 inset-x-0 h-[3px] bg-gradient-to-r from-cyan-400 via-violet-400 to-amber-400 shadow-[0_0_12px_rgba(34,211,238,0.5)]" />
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4">
          <h2 className="text-lg font-semibold text-slate-800 dark:text-slate-100">Category Spending</h2>
          <div className="flex gap-2">
            <select
              value={catMonth}
              onChange={(e) => setCatMonth(Number(e.target.value))}
              className="p-2 border border-slate-200 dark:border-slate-600 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-sm"
            >
              {MONTHS.map(m => <option key={m.val} value={m.val}>{m.label}</option>)}
            </select>
            <select
              value={catYear}
              onChange={(e) => setCatYear(Number(e.target.value))}
              className="p-2 border border-slate-200 dark:border-slate-600 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-sm"
            >
              {YEARS.map(y => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
        </div>

        {catLoading ? (
          <div className="h-64 w-full bg-slate-50 dark:bg-slate-700 animate-pulse rounded-xl"></div>
        ) : normalizedCatData.length === 0 ? (
          <div className="h-64 w-full flex items-center justify-center text-slate-400">No expenses this month</div>
        ) : (
          <div className="flex flex-col md:flex-row items-center justify-center gap-8 md:gap-16">
            <div className="relative w-56 h-56 sm:w-64 sm:h-64 max-w-full shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={normalizedCatData}
                    cx="50%"
                    cy="50%"
                    innerRadius={65}
                    outerRadius={100}
                    paddingAngle={2}
                    dataKey="value"
                    stroke="none"
                  >
                    {normalizedCatData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={CATEGORY_COLORS[index % CATEGORY_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => fmt(value, currency)} />
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-xs text-slate-500 dark:text-slate-400 uppercase font-medium">Total Spent</span>
                <span className="text-xl font-bold text-slate-800 dark:text-slate-100">{fmt(totalNormalized, currency)}</span>
              </div>
            </div>

            <div className="flex-1 w-full max-w-md min-w-0">
              <div className="space-y-3">
                {normalizedCatData.map((entry, index) => {
                  const percent = totalNormalized > 0 ? Math.round((entry.value / totalNormalized) * 100) : 0;
                  return (
                    <div key={index} className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: CATEGORY_COLORS[index % CATEGORY_COLORS.length] }}></div>
                        <span className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate">{entry.name}</span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0 mm-tabular">
                        <span className="text-sm text-slate-900 dark:text-slate-100 font-semibold whitespace-nowrap">{fmt(entry.value, currency)}</span>
                        <span className="text-xs text-slate-500 dark:text-slate-400 w-9 text-right whitespace-nowrap">{percent}%</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </motion.div>
    </div>
  );
}
