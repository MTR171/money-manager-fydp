import { useState, useEffect, useCallback } from 'react';
import { loansAPI } from '../api/client';
import { HandCoins, Plus, Check, Trash2, X, User, TrendingUp, TrendingDown } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

const fmt = (n, currency = 'BDT') => {
  const symbols = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' };
  const sym = symbols[currency] || '৳';
  return `${sym}${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export default function LoansView({ currency = 'BDT' }) {
  const { t } = useI18n();
  const [loans, setLoans] = useState([]);
  const [summary, setSummary] = useState({ total_lent: 0, total_borrowed: 0, net: 0 });
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('lent');
  const [showSettled, setShowSettled] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({ person_name: '', amount: '', type: 'lent', note: '', date: new Date().toISOString().split('T')[0] });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const res = await loansAPI.list();
      setLoans(res.data.loans || []);
      setSummary(res.data.summary || { total_lent: 0, total_borrowed: 0, net: 0 });
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await loansAPI.create({ ...form, amount: parseFloat(form.amount) });
      setShowModal(false);
      setForm({ person_name: '', amount: '', type: 'lent', note: '', date: new Date().toISOString().split('T')[0] });
      loadData();
    } catch (e) {
      setError(e.response?.data?.detail || 'Error saving');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSettle = async (id) => {
    await loansAPI.settle(id);
    loadData();
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this entry?')) return;
    await loansAPI.delete(id);
    loadData();
  };

  const filtered = loans.filter(l => l.type === activeTab && (showSettled ? true : !l.is_settled));

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="p-2 md:p-4 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <HandCoins className="w-6 h-6 text-amber-500" />
            {t('loans')} Tracker
          </h2>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">Lend & Borrow records</p>
        </div>
        <button onClick={() => { setShowModal(true); setForm(f => ({ ...f, type: activeTab })); setError(''); }}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white transition text-sm font-medium shadow">
          <Plus className="w-4 h-4" /> Add Entry
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-gray-100 dark:border-slate-700 shadow-sm">
          <div className="flex items-center gap-2 mb-2">
            <TrendingUp className="w-4 h-4 text-emerald-500" />
            <p className="text-xs text-gray-500 dark:text-slate-400 uppercase tracking-wider">{t('i_lent')}</p>
          </div>
          <p className="text-xl font-bold text-emerald-500">{fmt(summary.total_lent, currency)}</p>
          <p className="text-xs text-gray-400 mt-1">People owe you</p>
        </div>
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-gray-100 dark:border-slate-700 shadow-sm">
          <div className="flex items-center gap-2 mb-2">
            <TrendingDown className="w-4 h-4 text-red-400" />
            <p className="text-xs text-gray-500 dark:text-slate-400 uppercase tracking-wider">{t('i_borrowed')}</p>
          </div>
          <p className="text-xl font-bold text-red-400">{fmt(summary.total_borrowed, currency)}</p>
          <p className="text-xs text-gray-400 mt-1">You owe others</p>
        </div>
        <div className={`bg-white dark:bg-slate-800 rounded-2xl p-4 border shadow-sm ${summary.net >= 0 ? 'border-emerald-100 dark:border-emerald-900/40' : 'border-red-100 dark:border-red-900/40'}`}>
          <div className="flex items-center gap-2 mb-2">
            <HandCoins className="w-4 h-4 text-amber-500" />
            <p className="text-xs text-gray-500 dark:text-slate-400 uppercase tracking-wider">Net Position</p>
          </div>
          <p className={`text-xl font-bold ${summary.net >= 0 ? 'text-emerald-500' : 'text-red-400'}`}>{fmt(Math.abs(summary.net), currency)}</p>
          <p className="text-xs text-gray-400 mt-1">{summary.net >= 0 ? 'Net you receive' : 'Net you owe'}</p>
        </div>
      </div>

      {/* Tabs + Show settled toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 p-1 bg-gray-100 dark:bg-slate-800 rounded-xl w-fit">
          <button onClick={() => setActiveTab('lent')}
            className={`px-5 py-2 rounded-lg text-sm font-medium transition ${activeTab === 'lent' ? 'bg-white dark:bg-slate-700 text-emerald-600 dark:text-emerald-400 shadow' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700'}`}>
            💸 {t('i_lent')}
          </button>
          <button onClick={() => setActiveTab('borrowed')}
            className={`px-5 py-2 rounded-lg text-sm font-medium transition ${activeTab === 'borrowed' ? 'bg-white dark:bg-slate-700 text-red-500 shadow' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700'}`}>
            🤲 {t('i_borrowed')}
          </button>
        </div>

        <button onClick={() => setShowSettled(s => !s)}
          className={`text-xs px-3 py-1.5 rounded-full border transition ${showSettled ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400' : 'border-gray-200 dark:border-slate-700 text-gray-500 dark:text-slate-400'}`}>
          {showSettled ? '✓ Showing All' : 'Show Settled'}
        </button>
      </div>

      {/* Loan List */}
      {filtered.length === 0 ? (
        <div className="text-center py-16 text-gray-400 dark:text-slate-500">
          <HandCoins className="w-14 h-14 mx-auto mb-3 opacity-30" />
          <p className="text-lg font-medium">{activeTab === 'lent' ? 'No money lent' : 'No money borrowed'}</p>
          <p className="text-sm">Add a new entry above</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map(l => (
            <div key={l.id}
              className={`bg-white dark:bg-slate-800 rounded-2xl p-4 border shadow-sm flex items-center gap-4 ${l.is_settled ? 'opacity-60 border-gray-100 dark:border-slate-700' : 'border-gray-100 dark:border-slate-700'}`}>
              <div className={`flex-shrink-0 w-11 h-11 rounded-full flex items-center justify-center ${activeTab === 'lent' ? 'bg-emerald-50 dark:bg-emerald-950/50' : 'bg-red-50 dark:bg-red-950/50'}`}>
                <User className={`w-5 h-5 ${activeTab === 'lent' ? 'text-emerald-500' : 'text-red-400'}`} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <p className="font-semibold text-gray-900 dark:text-slate-100 truncate">{l.person_name}</p>
                  {l.is_settled && <span className="text-xs px-2 py-0.5 rounded-full bg-green-100 dark:bg-green-950/50 text-green-600 dark:text-green-400">{t('settled')}</span>}
                </div>
                {l.note && <p className="text-xs text-gray-400 dark:text-slate-400 truncate">{l.note}</p>}
                <p className="text-xs text-gray-400 dark:text-slate-500 mt-0.5">
                  {l.date ? new Date(l.date).toLocaleDateString('en-BD', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}
                  {l.is_settled && l.settled_date ? ` · ${t('settled')} ${new Date(l.settled_date).toLocaleDateString()}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <p className={`font-bold text-lg ${activeTab === 'lent' ? 'text-emerald-500' : 'text-red-400'}`}>{fmt(l.amount, currency)}</p>
                {!l.is_settled && (
                  <button onClick={() => handleSettle(l.id)} title={t('mark_settled')}
                    className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-500 hover:bg-emerald-100 transition">
                    <Check className="w-4 h-4" />
                  </button>
                )}
                <button onClick={() => handleDelete(l.id)} title={t('delete')}
                  className="p-2 rounded-xl bg-red-50 dark:bg-red-950/50 text-red-400 hover:bg-red-100 transition">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add Loan Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-md p-6 border border-slate-100 dark:border-slate-700">
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">Add Loan Entry</h3>
              <button onClick={() => setShowModal(false)} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            {error && <p className="text-red-500 text-sm mb-3">{error}</p>}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="flex gap-1 p-1 bg-gray-100 dark:bg-slate-900 rounded-xl">
                <button type="button" onClick={() => setForm(f => ({ ...f, type: 'lent' }))}
                  className={`flex-1 py-2 rounded-lg text-sm font-medium transition ${form.type === 'lent' ? 'bg-white dark:bg-slate-700 text-emerald-600 dark:text-emerald-400 shadow' : 'text-gray-500'}`}>
                  💸 {t('i_lent')}
                </button>
                <button type="button" onClick={() => setForm(f => ({ ...f, type: 'borrowed' }))}
                  className={`flex-1 py-2 rounded-lg text-sm font-medium transition ${form.type === 'borrowed' ? 'bg-white dark:bg-slate-700 text-red-500 shadow' : 'text-gray-500'}`}>
                  🤲 {t('i_borrowed')}
                </button>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('person_name')}</label>
                <input value={form.person_name} onChange={e => setForm(f => ({ ...f, person_name: e.target.value }))} required
                  placeholder="e.g. Imran, Meem" className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('amount')}</label>
                <input type="number" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} required
                  min="0.01" step="0.01" placeholder="0.00" className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('date')}</label>
                <input type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t('note')} (optional)</label>
                <input value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="Reason or details"
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-900 text-gray-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setShowModal(false)}
                  className="flex-1 py-2 rounded-xl border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-slate-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-slate-700 transition">
                  {t('cancel')}
                </button>
                <button type="submit" disabled={submitting}
                  className={`flex-1 py-2 rounded-xl text-white text-sm font-medium transition disabled:opacity-60 ${form.type === 'lent' ? 'bg-emerald-500 hover:bg-emerald-600' : 'bg-red-500 hover:bg-red-600'}`}>
                  {submitting ? 'Saving...' : 'Add Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
