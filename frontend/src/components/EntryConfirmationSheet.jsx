import React, { useEffect, useMemo, useState } from 'react';
import { Drawer } from 'vaul';
import {
  AlertTriangle,
  Check,
  Loader2,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { transactionsAPI } from '../api/client';

const ENTRY_TYPES = [
  { key: 'expense', label: 'Expense', activeCls: 'bg-rose-500/20 text-rose-200 border-rose-400/50' },
  { key: 'income', label: 'Income', activeCls: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50' },
  { key: 'transfer', label: 'Transfer', activeCls: 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50' },
  { key: 'loan', label: 'Loan', activeCls: 'bg-amber-500/20 text-amber-200 border-amber-400/50' },
];

const getWalletDotColor = (wallet) => {
  if (!wallet) return '#9CA8A3';
  const type = String(wallet.type || '').toLowerCase();
  const name = String(wallet.name || '').toLowerCase();
  if (type === 'bkash' || name.includes('bkash') || name.includes('b-kash')) return '#F472B6';
  if (type === 'nagad' || name.includes('nagad')) return '#FB923C';
  if (type === 'rocket' || name.includes('rocket')) return '#C084FC';
  if (type === 'cash' || name.includes('cash')) return '#9CA8A3';
  return wallet.color || '#38BDF8';
};

const makeIdempotencyKey = () => {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fallback below
  }
  return `batch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const formatDisplayDate = (isoYmd) => {
  if (!isoYmd) return '';
  const d = new Date(`${String(isoYmd).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return String(isoYmd).slice(0, 10);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

const formatMoney = (val) =>
  Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function EntryConfirmationSheet({
  open,
  onOpenChange,
  parseResult,
  wallets = [],
  categories = [],
  onSaved,
}) {
  const [drafts, setDrafts] = useState([]);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    if (!open || !parseResult?.items) return;
    setIdempotencyKey(makeIdempotencyKey());
    setSubmitError('');
    setDrafts(
      parseResult.items.map((item, idx) => ({
        ...item,
        temp_id: item.temp_id || `draft-${idx}-${Date.now()}`,
        included: true,
        amount: String(item.amount ?? ''),
        wallet_id: item.wallet_id != null ? String(item.wallet_id) : '',
        to_wallet_id: item.to_wallet_id != null ? String(item.to_wallet_id) : '',
        person_name: item.person_name || '',
        loan_direction: item.loan_direction || 'lent',
        category: item.category || 'Other',
        date: item.date ? String(item.date).slice(0, 10) : new Date().toISOString().slice(0, 10),
        note: item.note || '',
        needs_review_fields: Array.isArray(item.needs_review_fields) ? item.needs_review_fields : [],
        possible_duplicate: Boolean(item.possible_duplicate),
      }))
    );
  }, [open, parseResult]);

  const updateDraft = (tempId, patch) => {
    setDrafts((prev) =>
      prev.map((d) => {
        if (d.temp_id !== tempId) return d;
        const next = { ...d, ...patch };
        // Clear resolved review flags as the user edits them
        const resolved = next.needs_review_fields.filter((f) => {
          if (f === 'wallet_id' && next.wallet_id) return false;
          if (f === 'to_wallet_id' && next.to_wallet_id && next.to_wallet_id !== next.wallet_id) return false;
          if (f === 'person_name' && next.person_name.trim()) return false;
          if (f === 'loan_direction' && patch.loan_direction) return false;
          return true;
        });
        next.needs_review_fields = resolved;
        return next;
      })
    );
  };

  const removeDraft = (tempId) => {
    setDrafts((prev) => prev.filter((d) => d.temp_id !== tempId));
  };

  const selectedDrafts = useMemo(() => drafts.filter((d) => d.included), [drafts]);

  const summary = useMemo(() => {
    let expense = 0;
    let income = 0;
    let transfer = 0;
    let loan = 0;
    let invalid = false;

    for (const d of selectedDrafts) {
      const amt = parseFloat(d.amount);
      if (!amt || amt <= 0) invalid = true;
      if (d.entry_kind === 'expense') expense += amt > 0 ? amt : 0;
      else if (d.entry_kind === 'income') income += amt > 0 ? amt : 0;
      else if (d.entry_kind === 'transfer') {
        transfer += amt > 0 ? amt : 0;
        if (!d.wallet_id || !d.to_wallet_id || d.wallet_id === d.to_wallet_id) invalid = true;
      } else if (d.entry_kind === 'loan') {
        loan += amt > 0 ? amt : 0;
        if (!d.person_name.trim() || !['lent', 'borrowed'].includes(d.loan_direction)) invalid = true;
      }
    }

    return { expense, income, transfer, loan, invalid };
  }, [selectedDrafts]);

  const handleSave = async () => {
    if (saving || selectedDrafts.length === 0 || summary.invalid) return;
    setSaving(true);
    setSubmitError('');

    const payload = {
      idempotency_key: idempotencyKey || makeIdempotencyKey(),
      items: selectedDrafts.map((d) => ({
        entry_kind: d.entry_kind,
        amount: Math.round(parseFloat(d.amount) * 100) / 100,
        category: d.category || 'Other',
        wallet_id: d.wallet_id ? parseInt(d.wallet_id, 10) : null,
        to_wallet_id: d.entry_kind === 'transfer' && d.to_wallet_id ? parseInt(d.to_wallet_id, 10) : null,
        person_name: d.entry_kind === 'loan' ? d.person_name.trim() : null,
        loan_direction: d.entry_kind === 'loan' ? d.loan_direction : null,
        date: d.date,
        note: d.note.trim() || null,
      })),
    };

    try {
      const res = await transactionsAPI.batchCreateEntries(payload);
      onOpenChange(false);
      onSaved?.(res.data, payload.idempotency_key);
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setSubmitError(typeof detail === 'string' ? detail : 'Could not save entries. Please review and try again.');
    } finally {
      setSaving(false);
    }
  };

  const isFast = parseResult?.parser_source === 'fast_rule';
  const latencyMs = parseResult?.latency_ms ?? 0;

  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange} shouldScaleBackground={false}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-[90] bg-black/65 backdrop-blur-sm" />
        <Drawer.Content
          aria-describedby={undefined}
          className="fixed bottom-0 left-0 right-0 z-[95] mx-auto w-full max-w-lg flex flex-col max-h-[90dvh] rounded-t-3xl border-t sm:border-x border-white/[0.08] bg-[#0B0F0E] text-white shadow-2xl overflow-hidden outline-none"
          style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))' }}
        >
          {/* Centered drag handle inside ~48px hit target */}
          <div className="h-12 w-full flex items-center justify-center flex-shrink-0 cursor-grab active:cursor-grabbing">
            <Drawer.Handle className="!w-10 !h-1.5 !rounded-full !bg-white/20 !opacity-100 !m-0" />
          </div>

          {/* Live Summary Header */}
          <div className="px-5 pb-3.5 border-b border-white/[0.08] flex items-start justify-between gap-3 flex-shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <Drawer.Title className="text-base font-bold text-white">
                  Review Entries
                </Drawer.Title>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  {isFast ? <Zap size={10} /> : <Sparkles size={10} />}
                  <span>{isFast ? 'Instant' : 'AI'}</span>
                  <span className="text-emerald-200/70 tabular-nums">{latencyMs}ms</span>
                </span>
              </div>
              <p
                className="mt-1 text-xs text-slate-300"
                style={{ fontVariantNumeric: 'tabular-nums lining-nums' }}
              >
                {selectedDrafts.length} {selectedDrafts.length === 1 ? 'entry' : 'entries'}
                {summary.expense > 0 ? ` • Total Expense ৳${formatMoney(summary.expense)}` : ''}
                {summary.income > 0 ? ` • Income ৳${formatMoney(summary.income)}` : ''}
                {summary.transfer > 0 ? ` • Transfer ৳${formatMoney(summary.transfer)}` : ''}
                {summary.loan > 0 ? ` • Loan ৳${formatMoney(summary.loan)}` : ''}
              </p>
            </div>
            <Drawer.Close asChild>
              <button
                type="button"
                aria-label="Close entry preview"
                className="p-1.5 rounded-lg text-slate-400 hover:bg-white/10 hover:text-white transition-colors"
              >
                <X size={18} />
              </button>
            </Drawer.Close>
          </div>

          {/* Editable Cards Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 space-y-3">
            {submitError && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            {drafts.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-400">
                All preview entries removed. Close to parse again.
              </div>
            ) : (
              drafts.map((item) => {
                const needsReview = item.needs_review_fields.length > 0;
                const hasWarning = needsReview || item.possible_duplicate;
                const selectedWallet = wallets.find((w) => String(w.id) === String(item.wallet_id));
                const dotColor = getWalletDotColor(selectedWallet);

                return (
                  <div
                    key={item.temp_id}
                    className={`rounded-2xl border p-3.5 space-y-3 transition-opacity ${
                      item.included ? 'bg-[#121A17] opacity-100' : 'bg-[#121A17]/50 opacity-60'
                    } ${
                      hasWarning
                        ? 'border-amber-400/45'
                        : 'border-white/[0.08]'
                    }`}
                  >
                    {/* Row 1: Checkbox + Badges + Delete */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        <button
                          type="button"
                          onClick={() => updateDraft(item.temp_id, { included: !item.included })}
                          aria-label={item.included ? 'Skip entry' : 'Include entry'}
                          className={`h-5 w-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                            item.included
                              ? 'bg-[#10B981] border-[#10B981] text-[#052016]'
                              : 'border-white/25 bg-[#18221E] text-transparent'
                          }`}
                        >
                          <Check size={13} strokeWidth={3} />
                        </button>

                        {needsReview && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-400/35 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                            <AlertTriangle size={10} />
                            {item.needs_review_fields.includes('wallet_id') ? 'Check wallet' : 'Check details'}
                          </span>
                        )}
                        {item.possible_duplicate && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-400/35 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                            Possible duplicate
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => removeDraft(item.temp_id)}
                        aria-label="Remove entry from preview"
                        className="p-1.5 rounded-lg text-slate-400 hover:bg-rose-500/15 hover:text-rose-300 transition-colors"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>

                    {/* Row 2: Type pills */}
                    <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                      {ENTRY_TYPES.map((tOpt) => {
                        const active = item.entry_kind === tOpt.key;
                        return (
                          <button
                            key={tOpt.key}
                            type="button"
                            onClick={() => updateDraft(item.temp_id, { entry_kind: tOpt.key })}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                              active
                                ? tOpt.activeCls
                                : 'border-white/[0.08] bg-[#18221E] text-slate-400 hover:text-white'
                            }`}
                          >
                            {tOpt.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Row 3: Amount + Date */}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-medium text-slate-400 mb-1">Amount (৳)</label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-emerald-400">৳</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            min="0.01"
                            value={item.amount}
                            onChange={(e) => updateDraft(item.temp_id, { amount: e.target.value })}
                            style={{ fontVariantNumeric: 'tabular-nums lining-nums' }}
                            className="w-full rounded-xl border border-white/[0.08] bg-[#18221E] pl-7 pr-2.5 py-2 text-[16px] font-bold text-white focus:border-emerald-400/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[10px] font-medium text-slate-400 mb-1">
                          Date ({formatDisplayDate(item.date)})
                        </label>
                        <input
                          type="date"
                          value={item.date}
                          onChange={(e) => updateDraft(item.temp_id, { date: e.target.value })}
                          className="w-full rounded-xl border border-white/[0.08] bg-[#18221E] px-2.5 py-2 text-[14px] text-white focus:border-emerald-400/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                        />
                      </div>
                    </div>

                    {/* Row 4: Conditional Category / Wallet / Transfer / Loan fields */}
                    {(item.entry_kind === 'expense' || item.entry_kind === 'income') && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-medium text-slate-400 mb-1">Category</label>
                          <select
                            value={item.category}
                            onChange={(e) => updateDraft(item.temp_id, { category: e.target.value })}
                            className="w-full rounded-xl border border-white/[0.08] bg-[#18221E] px-2.5 py-2 text-sm text-white focus:border-emerald-400/60 focus:outline-none"
                          >
                            {categories.map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="flex items-center gap-1.5 text-[10px] font-medium text-slate-400 mb-1">
                            <span
                              className="inline-block h-2 w-2 rounded-full shrink-0"
                              style={{ backgroundColor: dotColor }}
                            />
                            <span>Wallet</span>
                          </label>
                          <select
                            value={item.wallet_id}
                            onChange={(e) => updateDraft(item.temp_id, { wallet_id: e.target.value })}
                            className={`w-full rounded-xl border bg-[#18221E] px-2.5 py-2 text-sm text-white focus:border-emerald-400/60 focus:outline-none ${
                              item.needs_review_fields.includes('wallet_id')
                                ? 'border-amber-400/60'
                                : 'border-white/[0.08]'
                            }`}
                          >
                            <option value="">No wallet</option>
                            {wallets.map((w) => (
                              <option key={w.id} value={w.id}>{w.name}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}

                    {item.entry_kind === 'transfer' && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="flex items-center gap-1.5 text-[10px] font-medium text-slate-400 mb-1">
                            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: dotColor }} />
                            <span>From Wallet</span>
                          </label>
                          <select
                            value={item.wallet_id}
                            onChange={(e) => updateDraft(item.temp_id, { wallet_id: e.target.value })}
                            className="w-full rounded-xl border border-white/[0.08] bg-[#18221E] px-2.5 py-2 text-sm text-white focus:border-emerald-400/60 focus:outline-none"
                          >
                            <option value="">Select source</option>
                            {wallets.map((w) => (
                              <option key={w.id} value={w.id}>{w.name}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="flex items-center gap-1.5 text-[10px] font-medium text-slate-400 mb-1">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: getWalletDotColor(wallets.find((w) => String(w.id) === String(item.to_wallet_id))) }}
                            />
                            <span>To Wallet</span>
                          </label>
                          <select
                            value={item.to_wallet_id}
                            onChange={(e) => updateDraft(item.temp_id, { to_wallet_id: e.target.value })}
                            className="w-full rounded-xl border border-white/[0.08] bg-[#18221E] px-2.5 py-2 text-sm text-white focus:border-emerald-400/60 focus:outline-none"
                          >
                            <option value="">Select target</option>
                            {wallets.map((w) => (
                              <option key={w.id} value={w.id}>{w.name}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}

                    {item.entry_kind === 'loan' && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-medium text-slate-400 mb-1">Person</label>
                          <input
                            type="text"
                            value={item.person_name}
                            onChange={(e) => updateDraft(item.temp_id, { person_name: e.target.value })}
                            placeholder="e.g. Rafiq"
                            className="w-full rounded-xl border border-white/[0.08] bg-[#18221E] px-2.5 py-2 text-sm text-white focus:border-emerald-400/60 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-medium text-slate-400 mb-1">Direction</label>
                          <div className="grid grid-cols-2 gap-1">
                            {[
                              { k: 'lent', l: 'Lent' },
                              { k: 'borrowed', l: 'Borrowed' },
                            ].map((opt) => (
                              <button
                                key={opt.k}
                                type="button"
                                onClick={() => updateDraft(item.temp_id, { loan_direction: opt.k })}
                                className={`rounded-xl border py-2 text-[11px] font-semibold transition-colors ${
                                  item.loan_direction === opt.k
                                    ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                                    : 'border-white/[0.08] bg-[#18221E] text-slate-400'
                                }`}
                              >
                                {opt.l}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Row 5: Note */}
                    <div>
                      <label className="block text-[10px] font-medium text-slate-400 mb-1">Note</label>
                      <input
                        type="text"
                        value={item.note}
                        onChange={(e) => updateDraft(item.temp_id, { note: e.target.value })}
                        placeholder="Optional note"
                        className="w-full rounded-xl border border-white/[0.08] bg-[#18221E] px-3 py-2 text-sm text-white focus:border-emerald-400/60 focus:outline-none"
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Sticky Bottom Bar */}
          <div className="flex gap-3 px-5 pt-3 pb-1 border-t border-white/[0.08] bg-[#0B0F0E] flex-shrink-0">
            <Drawer.Close asChild>
              <button
                type="button"
                disabled={saving}
                className="flex-1 h-11 rounded-xl border border-white/10 bg-[#121A17] text-sm font-semibold text-slate-300 hover:bg-white/5 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
            </Drawer.Close>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || selectedDrafts.length === 0 || summary.invalid}
              className="flex-1 h-11 inline-flex items-center justify-center gap-2 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-sm font-bold shadow-[0_6px_18px_rgba(16,185,129,0.28)] transition-all active:scale-[0.98] disabled:opacity-45 disabled:shadow-none"
            >
              {saving && <Loader2 size={15} className="animate-spin" />}
              <span>{saving ? 'Saving...' : `Save (${selectedDrafts.length})`}</span>
            </button>
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
