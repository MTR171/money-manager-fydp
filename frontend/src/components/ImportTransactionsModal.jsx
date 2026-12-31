import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import AppIcon from './AppIcon';
import { analyticsAPI } from '../api/client';

const RECOGNIZED_CATEGORIES = [
  'Food/Dining',
  'Housing/Rent',
  'Transport',
  'Entertainment',
  'Utilities',
  'Healthcare',
  'Shopping',
  'Other',
  'Savings/Goal Contribution',
];

const CATEGORY_ALIASES = {
  'food': 'Food/Dining',
  'dining': 'Food/Dining',
  'food/dining': 'Food/Dining',
  'housing': 'Housing/Rent',
  'rent': 'Housing/Rent',
  'housing/rent': 'Housing/Rent',
  'transport': 'Transport',
  'transportation': 'Transport',
  'entertainment': 'Entertainment',
  'utilities': 'Utilities',
  'utility': 'Utilities',
  'healthcare': 'Healthcare',
  'health': 'Healthcare',
  'medical': 'Healthcare',
  'shopping': 'Shopping',
  'other': 'Other',
  'income': 'Other',
  'salary': 'Other',
  'savings': 'Savings/Goal Contribution',
  'savings/goal contribution': 'Savings/Goal Contribution',
  'goal': 'Savings/Goal Contribution',
};

function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function normalizeCategory(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  const exact = RECOGNIZED_CATEGORIES.find(c => c.toLowerCase() === trimmed.toLowerCase());
  if (exact) return exact;
  return CATEGORY_ALIASES[trimmed.toLowerCase()] || trimmed; // allow user custom categories cleanly
}

function validateRow(raw, index) {
  const errors = [];

  const rawDate = (raw.date !== undefined && raw.date !== null) ? raw.date : ((raw.Date !== undefined && raw.Date !== null) ? raw.Date : '');
  const parsedDate = rawDate ? new Date(rawDate) : new Date(NaN);
  const validDate = !isNaN(parsedDate.getTime());
  if (!validDate) errors.push('Invalid date');

  let dateISO = null;
  if (validDate) {
    const y = parsedDate.getFullYear();
    const m = String(parsedDate.getMonth() + 1).padStart(2, '0');
    const d = String(parsedDate.getDate()).padStart(2, '0');
    dateISO = `${y}-${m}-${d}T12:00:00.000Z`;
  }

  const rawCategory = (raw.category !== undefined && raw.category !== null) ? raw.category : ((raw.Category !== undefined && raw.Category !== null) ? raw.Category : '');
  const normalizedCat = normalizeCategory(rawCategory);
  if (!normalizedCat) errors.push(`Unrecognized category "${rawCategory || 'empty'}"`);

  const rawTypeVal = (raw.type !== undefined && raw.type !== null) ? raw.type : ((raw.Type !== undefined && raw.Type !== null) ? raw.Type : '');
  const rawType = String(rawTypeVal).trim().toLowerCase();
  const validType = rawType === 'income' || rawType === 'expense';
  if (!validType) errors.push('Type must be income or expense');

  const rawAmount = (raw.amount !== undefined && raw.amount !== null) ? raw.amount : ((raw.Amount !== undefined && raw.Amount !== null) ? raw.Amount : '');
  const numAmount = parseFloat(String(rawAmount).replace(/[^0-9.-]/g, ''));
  const validAmount = !isNaN(numAmount) && numAmount > 0;
  if (!validAmount) errors.push('Amount must be > 0');

  const rawNote = (raw.note !== undefined && raw.note !== null) ? raw.note : ((raw.Note !== undefined && raw.Note !== null) ? raw.Note : (raw.description || ''));
  const note = String(rawNote).trim();

  return {
    rowNum: index + 1,
    rawDate: String(rawDate),
    dateISO,
    category: normalizedCat || String(rawCategory || '—'),
    type: validType ? rawType : String(rawType || '—'),
    amount: validAmount ? numAmount : rawAmount,
    note,
    isValid: errors.length === 0,
    errors,
  };
}

export default function ImportTransactionsModal({ isOpen, onClose, onCommit, currency = 'BDT' }) {
  const [importMode, setImportMode] = useState('file'); // 'file' | 'sms'
  const [parsedRows, setParsedRows] = useState([]);
  const [fileName, setFileName] = useState('');
  const [parseError, setParseError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // SMS & Receipt OCR states
  const [smsText, setSmsText] = useState('');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [parsingSms, setParsingSms] = useState(false);

  const fileInputRef = useRef(null);
  const receiptInputRef = useRef(null);

  const currencySymbol = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[currency] || '৳';

  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const validRows = parsedRows.filter(r => r.isValid);
  const invalidRows = parsedRows.filter(r => !r.isValid);

  const handleDownloadSample = () => {
    const sampleCSV = [
      'Date,Category,Type,Amount,Note',
      '2026-12-01,Housing/Rent,expense,12000.00,Monthly apartment rent',
      '2026-12-02,Food/Dining,expense,485.00,Weekly grocery run',
      '2026-12-03,Utilities,expense,850.00,Electricity and internet bill',
      '2026-12-05,Other,income,32000.00,Monthly salary deposit',
    ].join('\n');
    const blob = new Blob([sampleCSV], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample_transactions_template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = (file) => {
    if (!file) return;
    setFileName(file.name);
    setParseError('');
    setParsedRows([]);

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = String((e.target && e.target.result) || '').trim();
        if (!text) {
          setParseError('The selected file is empty.');
          return;
        }

        if (file.name.toLowerCase().endsWith('.json') || text.startsWith('[') || text.startsWith('{')) {
          const json = JSON.parse(text);
          const arr = Array.isArray(json) ? json : Array.isArray(json.transactions) ? json.transactions : null;
          if (!arr) {
            setParseError('JSON file must contain an array of transaction objects.');
            return;
          }
          setParsedRows(arr.map((item, idx) => validateRow(item, idx)));
        } else {
          const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
          if (lines.length === 0) {
            setParseError('No rows found in CSV file.');
            return;
          }

          const firstCols = parseCSVLine(lines[0]).map(c => c.toLowerCase());
          const hasHeader =
            firstCols.includes('date') ||
            firstCols.includes('category') ||
            firstCols.includes('amount') ||
            firstCols.includes('type');

          const headers = hasHeader ? firstCols : ['date', 'category', 'type', 'amount', 'note'];
          const dataLines = hasHeader ? lines.slice(1) : lines;

          const rows = dataLines.map((line, idx) => {
            const cols = parseCSVLine(line);
            const obj = {};
            headers.forEach((h, i) => {
              obj[h] = (cols[i] !== undefined && cols[i] !== null) ? cols[i] : '';
            });
            return validateRow(obj, idx);
          });
          setParsedRows(rows);
        }
      } catch {
        setParseError('Failed to parse file. Please upload a valid CSV or JSON file.');
      }
    };
    reader.readAsText(file);
  };

  const handleReceiptImage = async (file) => {
    if (!file) return;
    setOcrLoading(true);
    setParseError('');
    try {
      const Tesseract = await import('tesseract.js');
      const worker = await Tesseract.createWorker('eng');
      const { data: { text } } = await worker.recognize(file);
      await worker.terminate();
      const extracted = (text || '').trim();
      if (!extracted) {
        setParseError('Could not read readable text from the receipt image.');
        return;
      }
      setSmsText(prev => (prev ? `${prev}\n\n${extracted}` : extracted));
      await handleParseSmsText(extracted);
    } catch (err) {
      console.error('OCR failed:', err);
      setParseError('Receipt OCR failed. You can still paste SMS or receipt text directly below.');
    } finally {
      setOcrLoading(false);
      if (receiptInputRef.current) receiptInputRef.current.value = '';
    }
  };

  const handleParseSmsText = async (overrideText) => {
    const raw = (overrideText ?? smsText).trim();
    if (!raw) {
      setParseError('Paste bKash/Nagad/Bank SMS or upload a receipt image first.');
      return;
    }
    setParsingSms(true);
    setParseError('');
    try {
      const res = await analyticsAPI.parseSms(raw);
      const items = res.data?.items || [];
      if (items.length === 0) {
        setParseError('No transaction amounts detected. Make sure text contains Tk/BDT/Total and an amount.');
        setParsedRows([]);
        return;
      }
      setParsedRows(items.map((item, idx) => validateRow(item, idx)));
    } catch {
      setParseError('Failed to parse SMS/receipt text. Check connection.');
    } finally {
      setParsingSms(false);
    }
  };

  const handleFillSampleSMS = () => {
    const sample = [
      'You have received Tk 5,000.00 from 01711000000. Fee Tk 0.00. Balance Tk 12,450.00. TrxID 9X2K1L.',
      '',
      'bKash Payment Tk 480.00 to Foodpanda successful. Ref Dining. 01/12/2026',
      '',
      'Nagad Cash-Out Successful. Amount: Tk 1,500.00 to 01811000000.',
    ].join('\n');
    setSmsText(sample);
    handleParseSmsText(sample);
  };

  const handleCommit = async () => {
    if (validRows.length === 0) return;
    setSubmitting(true);
    try {
      const payloads = validRows.map(r => ({
        amount: Number(r.amount),
        type: r.type,
        category: r.category,
        date: r.dateISO,
        note: r.note || null,
      }));
      await onCommit(payloads);
      setParsedRows([]);
      setFileName('');
      setSmsText('');
      onClose();
    } catch {
      setParseError('Failed to import transactions. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = () => {
    setParsedRows([]);
    setFileName('');
    setSmsText('');
    setParseError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className="fixed inset-0 z-[80] flex items-center justify-center p-4 pointer-events-none"
        role="dialog"
        aria-modal="true"
        aria-label="Import Transactions"
      >
        <div
          className="pointer-events-auto bg-white dark:bg-[#121A17] rounded-2xl shadow-2xl w-full max-w-2xl border border-slate-100 dark:border-[#1F2D27] overflow-hidden max-h-[90dvh] flex flex-col"
          onClick={e => e.stopPropagation()}
        >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-slate-700">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-500/35 rounded-xl shadow-[0_0_12px_rgba(16,185,129,0.25)]">
              <AppIcon name="upload" size={19} className="text-emerald-600 dark:text-emerald-400" />
            </div>
            <div>
              <h2 className="text-base font-bold text-gray-800 dark:text-emerald-50">Import Transactions</h2>
              <p className="text-xs text-gray-400 dark:text-emerald-300/65">CSV/JSON files, bKash/Nagad SMS, or Receipt Scan (OCR)</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-gray-100 dark:hover:bg-emerald-950/60 rounded-lg transition-colors">
            <AppIcon name="x" size={18} className="text-gray-500 dark:text-emerald-300" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="px-6 pt-4">
          <div className="flex gap-1 p-1 bg-slate-100 dark:bg-[#0d1c15] rounded-xl border border-slate-200 dark:border-emerald-900/50">
            <button
              type="button"
              onClick={() => { setImportMode('file'); setParseError(''); }}
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-all ${
                importMode === 'file'
                  ? 'bg-white dark:bg-[#172e23] text-emerald-600 dark:text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.25)]'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-emerald-200'
              }`}
            >
              <AppIcon name="file-text" size={15} /> CSV / JSON File
            </button>
            <button
              type="button"
              onClick={() => { setImportMode('sms'); setParseError(''); }}
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-all ${
                importMode === 'sms'
                  ? 'bg-white dark:bg-[#172e23] text-emerald-600 dark:text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.25)]'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-emerald-200'
              }`}
            >
              <AppIcon name="message-square-text" size={15} /> bKash / Nagad SMS & Receipt OCR
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 overflow-y-auto">
          {importMode === 'file' ? (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-50 dark:bg-slate-900/60 p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700">
              <div className="flex items-center gap-3">
                <AppIcon name="file-text" size={22} className="text-emerald-500 flex-shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-gray-700 dark:text-slate-200">
                    {fileName ? `Selected: ${fileName}` : 'Choose a CSV or JSON file to preview'}
                  </p>
                  <p className="text-[11px] text-gray-400 dark:text-slate-400">
                    Columns: Date, Category, Type (income/expense), Amount, Note
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadSample}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 border border-emerald-200 dark:border-emerald-800 rounded-lg transition-colors whitespace-nowrap"
                >
                  <AppIcon name="download" size={14} /> Sample CSV
                </button>
                <label className="cursor-pointer flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap">
                  <AppIcon name="upload" size={14} /> Browse File
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.json,text/csv,application/json"
                    className="hidden"
                    onChange={e => handleFileChange(e.target.files && e.target.files[0])}
                  />
                </label>
              </div>
            </div>
          ) : (
            <div className="space-y-3 bg-slate-50 dark:bg-slate-900/60 p-4 rounded-xl border border-slate-200 dark:border-slate-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-gray-700 dark:text-slate-200">
                  Paste SMS or Scan Receipt Photo (OCR)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleFillSampleSMS}
                    className="text-xs px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 transition-colors"
                  >
                    Try Sample bKash/Nagad SMS
                  </button>
                  <label className="cursor-pointer flex items-center gap-1.5 px-3 py-1 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-lg transition-colors">
                    {ocrLoading ? <AppIcon name="loader-2" size={14} className="animate-spin" /> : <AppIcon name="camera" size={14} />}
                    {ocrLoading ? 'Scanning...' : 'Scan Receipt Image'}
                    <input
                      ref={receiptInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={ocrLoading}
                      onChange={e => handleReceiptImage(e.target.files && e.target.files[0])}
                    />
                  </label>
                </div>
              </div>
              <textarea
                rows={4}
                value={smsText}
                onChange={e => setSmsText(e.target.value)}
                placeholder="Paste one or more bKash, Nagad, Rocket, or Bank SMS messages (separated by blank lines)..."
                className="w-full p-3 text-xs rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => handleParseSmsText()}
                  disabled={parsingSms || !smsText.trim()}
                  className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <AppIcon name="sparkles" size={14} />
                  {parsingSms ? 'Parsing...' : 'Parse SMS / Text'}
                </button>
              </div>
            </div>
          )}

          {parseError && (
            <div className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-xl text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
              <AppIcon name="alert-triangle" size={15} className="flex-shrink-0" />
              <span>{parseError}</span>
            </div>
          )}

          {/* Validation Summary & Preview Table */}
          {parsedRows.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                    <AppIcon name="check-circle" size={14} /> {validRows.length} Valid
                  </span>
                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${
                    invalidRows.length > 0
                      ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                  }`}>
                    <AppIcon name="alert-triangle" size={14} /> {invalidRows.length} Invalid
                  </span>
                  <span className="text-xs text-gray-400 dark:text-slate-400">
                    ({parsedRows.length} total rows parsed)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleReset}
                  className="text-xs text-gray-500 hover:text-gray-700 dark:text-slate-400 dark:hover:text-slate-200 underline"
                >
                  Clear
                </button>
              </div>

              <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-900 sticky top-0 z-10">
                    <tr>
                      {['#', 'Date', 'Category', 'Type', 'Amount', 'Note', 'Status'].map(h => (
                        <th key={h} className="px-3 py-2 text-[11px] font-semibold text-gray-500 dark:text-slate-400 uppercase">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-700 text-xs">
                    {parsedRows.map((r) => (
                      <tr key={r.rowNum} className={r.isValid ? 'hover:bg-slate-50/80 dark:hover:bg-slate-700/40' : 'bg-red-50/40 dark:bg-red-950/20'}>
                        <td className="px-3 py-2 text-gray-400 font-mono">{r.rowNum}</td>
                        <td className="px-3 py-2 text-gray-700 dark:text-slate-300 whitespace-nowrap">
                          {r.dateISO ? new Date(r.dateISO).toLocaleDateString() : r.rawDate || '—'}
                        </td>
                        <td className="px-3 py-2 text-gray-700 dark:text-slate-300">{r.category}</td>
                        <td className="px-3 py-2">
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            r.type === 'income'
                              ? 'bg-green-100 dark:bg-green-950/50 text-green-700 dark:text-green-400'
                              : r.type === 'expense'
                              ? 'bg-red-100 dark:bg-red-950/50 text-red-700 dark:text-red-400'
                              : 'bg-gray-100 text-gray-600'
                          }`}>
                            {r.type}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-semibold text-gray-800 dark:text-slate-200 whitespace-nowrap">
                          {typeof r.amount === 'number' ? `${currencySymbol}${r.amount.toFixed(2)}` : String(r.amount || '—')}
                        </td>
                        <td className="px-3 py-2 text-gray-500 dark:text-slate-400 max-w-[140px] truncate">{r.note || '-'}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {r.isValid ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                              <AppIcon name="check-circle" size={13} /> Valid
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium" title={r.errors.join(', ')}>
                              <AppIcon name="alert-triangle" size={13} /> {r.errors[0]}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-700">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-gray-200 dark:border-slate-600 rounded-xl text-xs font-semibold text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleCommit}
              disabled={validRows.length === 0 || submitting}
              className="mm-neon-btn flex items-center gap-1.5 px-4 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:from-gray-300 disabled:to-gray-300 dark:disabled:from-slate-700 dark:disabled:to-slate-700 disabled:cursor-not-allowed text-white rounded-xl text-xs font-semibold transition-colors"
            >
              <AppIcon name="upload" size={14} />
              {submitting ? 'Importing…' : `Import ${validRows.length} Valid Transaction${validRows.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
        </div>
      </div>
    </>,
    document.body
  );
}
