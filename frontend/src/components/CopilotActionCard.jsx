import React, { useState } from 'react';
import { Check, X, RotateCcw, Loader2, Sparkles, Wallet, Calendar, Tag } from 'lucide-react';

const FLOW_CHIPS = [
  { id: 'base_recurring', label: 'Core' },
  { id: 'earmarked_pass_through', label: 'Edu Fee' },
  { id: 'debt_or_transfer', label: 'Loan/Debt' },
  { id: 'irregular_one_off', label: 'One-off' },
];

const QUICK_SECTOR_CHIPS = [
  'Meals/Canteen',
  'Tea/Snacks',
  'Transport',
  'Net/Recharge',
  'Academic',
  'Semester/Exam Fees',
  'Other',
];

function fmtMoney(val, sym = '৳') {
  const n = Number(val || 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}${sym}${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: Math.abs(n) % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

const DEFAULT_BUDGET_SPLIT = [
  { category: 'Food', share: 0.5 },
  { category: 'Transport', share: 0.2 },
  { category: 'Utilities', share: 0.15 },
  { category: 'Personal', share: 0.15 },
];

function resolveBudgetAllocations(action) {
  const total = Number(action?.total_budget || 0);
  const buffer = Math.max(0, Number(action?.buffer || 0));
  const raw = action?.allocations;
  const rows = [];

  if (Array.isArray(raw)) {
    raw.forEach((r) => {
      if (!r || typeof r !== 'object') return;
      const category = String(r.category || r.name || '').trim();
      const amount = Number(r.amount ?? r.limit ?? r.monthly_limit ?? 0);
      if (category && amount > 0) rows.push({ category, amount });
    });
  } else if (raw && typeof raw === 'object') {
    Object.entries(raw).forEach(([k, v]) => {
      const category = String(k || '').trim();
      const amount = Number(v || 0);
      if (category && amount > 0) rows.push({ category, amount });
    });
  }

  if (rows.length > 0) return rows;

  const spendable = Math.max(0, total > buffer ? total - buffer : total);
  if (spendable <= 0) return [];
  let running = 0;
  return DEFAULT_BUDGET_SPLIT.map((item, idx) => {
    const amount =
      idx === DEFAULT_BUDGET_SPLIT.length - 1
        ? Math.max(0, Math.round((spendable - running) * 100) / 100)
        : Math.round(spendable * item.share * 100) / 100;
    running += amount;
    return { category: item.category, amount };
  }).filter((r) => r.amount > 0);
}

export default function CopilotActionCard({
  action,
  status = 'pending', // 'pending' | 'confirmed' | 'cancelled' | 'undone'
  receipt = null,
  errorText = '',
  busy = false,
  wallets = [],
  currencySymbol = '৳',
  onConfirm,
  onCancel,
  onUndo,
}) {
  const [selectedWalletId, setSelectedWalletId] = useState(
    action?.wallet_id != null ? String(action.wallet_id) : ''
  );
  const [tagDrafts, setTagDrafts] = useState(() => {
    const map = {};
    if (action?.type === 'classify_items') {
      (action.updates || []).forEach((u) => {
        map[u.tx_id] = {
          category: u.category || u.current_category || 'Other',
          flow_class: u.flow_class || 'base_recurring',
          wallet_id: u.wallet_id != null ? String(u.wallet_id) : '',
        };
      });
    }
    return map;
  });

  if (!action) return null;

  if (status === 'cancelled') {
    return (
      <div className="mt-2 rounded-xl border border-[#1F2D27] bg-[#0B0F0E]/70 px-3 py-2 text-[11px] text-[#8EA39A]">
        Cancelled — nothing changed.
      </div>
    );
  }

  if (status === 'undone') {
    return (
      <div className="mt-2 rounded-xl border border-[#1F2D27] bg-[#0B0F0E]/70 px-3 py-2 text-[11px] text-[#8EA39A]">
        Reverted cleanly — original state restored.
      </div>
    );
  }

  if (status === 'confirmed') {
    const doneLabel =
      action.type === 'budget_plan'
        ? 'Applied ✓'
        : action.type === 'mark_bill_paid'
        ? 'Paid ✓'
        : action.type === 'classify_items'
        ? 'Updated ✓'
        : 'Added ✓';
    return (
      <div className="mt-2 rounded-xl border border-[#10B981]/45 bg-[#10B981]/10 px-3 py-2.5 text-xs text-[#DCE7E2] space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#10B981]">
            <Check size={14} strokeWidth={2.2} />
            {doneLabel}
          </span>
          {receipt?.undo_token && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onUndo?.(action, receipt)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#1F2D27] bg-[#121A17] px-2 py-1 text-[11px] font-semibold text-[#DCE7E2] hover:border-[#10B981]/50 disabled:opacity-50"
            >
              {busy ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
              Undo
            </button>
          )}
        </div>
        {receipt?.summary && (
          <p className="text-[11px] text-[#8EA39A] mm-tabular">{receipt.summary}</p>
        )}
      </div>
    );
  }

  const handleConfirmClick = () => {
    let payload = {};
    if (action.type === 'batch_entries') {
      payload = { items: action.items || [] };
    } else if (action.type === 'budget_plan') {
      payload = {
        month: action.month,
        year: action.year,
        month_num: action.month_num,
        total_budget: action.total_budget,
        allocations: resolveBudgetAllocations(action),
        buffer: action.buffer || 0,
        daily_safe_limit: action.daily_safe_limit || 0,
        notes: action.notes || '',
      };
    } else if (action.type === 'mark_bill_paid') {
      payload = {
        bill_id: action.bill_id,
        amount: action.amount,
        wallet_id: selectedWalletId ? Number(selectedWalletId) : null,
        note: action.note || `Paid Bill: ${action.bill_title}`,
      };
    } else if (action.type === 'classify_items') {
      payload = {
        updates: (action.updates || []).map((u) => {
          const d = tagDrafts[u.tx_id] || {};
          return {
            tx_id: u.tx_id,
            category: d.category || u.category || u.current_category || 'Other',
            flow_class: d.flow_class || u.flow_class || 'base_recurring',
            wallet_id: d.wallet_id ? Number(d.wallet_id) : null,
            review_status: 'ok',
          };
        }),
      };
    }
    onConfirm?.(action, payload);
  };

  const primaryLabel =
    action.type === 'budget_plan'
      ? 'Apply Plan to Budgets'
      : action.type === 'mark_bill_paid'
      ? 'Mark Paid'
      : action.type === 'classify_items'
      ? 'Save Changes'
      : 'Confirm All';

  return (
    <div className="mt-2.5 rounded-2xl border border-[#1F2D27] bg-[#0B0F0E] p-3 text-xs text-[#DCE7E2] space-y-2.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#18221E] pb-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#DCE7E2] min-w-0">
          <Sparkles size={13} strokeWidth={2} className="text-[#10B981] shrink-0" />
          <span className="truncate">{action.title || 'Preview Action'}</span>
        </span>
        <span className="text-[9.5px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-[#18221E] text-[#14B8A6] border border-[#1F2D27] shrink-0">
          Preview
        </span>
      </div>

      {/* Mode 2: Batch Transactions + Loans */}
      {action.type === 'batch_entries' && (
        <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
          {(action.items || []).map((it, idx) => {
            const isLoan = it.entry_kind === 'loan';
            const isIncome = it.entry_kind === 'income';
            const isEarmarked = it.flow_class === 'earmarked_pass_through';
            return (
              <div
                key={it.temp_id || idx}
                className="flex items-start justify-between gap-2 rounded-xl border border-[#1F2D27] bg-[#121A17] px-2.5 py-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`text-[9.5px] font-bold uppercase px-1.5 py-0.5 rounded ${
                        isLoan
                          ? 'bg-[#F97316]/15 text-[#F97316]'
                          : isIncome
                          ? 'bg-[#10B981]/15 text-[#10B981]'
                          : 'bg-[#F43F5E]/15 text-[#F43F5E]'
                      }`}
                    >
                      {isLoan ? `Loan · ${it.loan_direction || 'borrowed'}` : it.entry_kind}
                    </span>
                    {isEarmarked && (
                      <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-[#14B8A6]/15 text-[#14B8A6]">
                        Separate
                      </span>
                    )}
                    {it.possible_duplicate && (
                      <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-[#F97316]/15 text-[#F97316]">
                        Possible dup
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] font-medium text-[#DCE7E2] truncate">
                    {isLoan ? `${it.person_name || 'Friend'} (${it.loan_direction})` : (it.note || it.category)}
                  </p>
                  <p className="text-[10px] text-[#8EA39A] truncate">
                    {it.category}
                    {it.wallet_label ? ` · ${it.wallet_label}` : ''}
                    {it.date ? ` · ${it.date}` : ''}
                  </p>
                </div>
                <span
                  className={`font-bold text-[12px] mm-tabular shrink-0 ${
                    isIncome ? 'text-[#10B981]' : isLoan ? 'text-[#F97316]' : 'text-[#DCE7E2]'
                  }`}
                >
                  {isIncome ? '+' : isLoan ? '' : '-'}{fmtMoney(it.amount, currencySymbol)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Mode 1: Budget Plan */}
      {action.type === 'budget_plan' && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-[#1F2D27] bg-[#121A17] px-2.5 py-2">
              <p className="text-[9.5px] uppercase tracking-wide text-[#8EA39A]">Daily Safe-to-Spend</p>
              <p className="text-sm font-bold text-[#10B981] mm-tabular mt-0.5">
                {fmtMoney(action.daily_safe_limit, currencySymbol)}/day
              </p>
            </div>
            <div className="rounded-xl border border-[#1F2D27] bg-[#121A17] px-2.5 py-2">
              <p className="text-[9.5px] uppercase tracking-wide text-[#8EA39A]">Total · Buffer</p>
              <p className="text-xs font-bold text-[#DCE7E2] mm-tabular mt-0.5">
                {fmtMoney(action.total_budget, currencySymbol)} · {fmtMoney(action.buffer, currencySymbol)}
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            {resolveBudgetAllocations(action).map((row) => {
              const pct = action.total_budget > 0
                ? Math.min(100, Math.round((Number(row.amount) / Number(action.total_budget)) * 100))
                : 0;
              return (
                <div key={row.category} className="space-y-0.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#DCE7E2] truncate">{row.category}</span>
                    <span className="text-[#8EA39A] mm-tabular shrink-0">
                      {fmtMoney(row.amount, currencySymbol)} ({pct}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#18221E] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#10B981]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          {action.notes && (
            <p className="text-[10.5px] text-[#8EA39A] leading-snug">{action.notes}</p>
          )}
        </div>
      )}

      {/* Mode 4: Lazy Data Cleanup */}
      {action.type === 'classify_items' && (
        <div className="space-y-2 max-h-60 overflow-y-auto pr-0.5">
          {(action.updates || []).map((u) => {
            const draft = tagDrafts[u.tx_id] || {};
            return (
              <div
                key={u.tx_id}
                className="rounded-xl border border-[#1F2D27] bg-[#121A17] p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#DCE7E2] truncate">
                    {u.note || u.current_category || `Entry #${u.tx_id}`}
                  </span>
                  <span className="text-[11px] font-bold text-[#14B8A6] mm-tabular shrink-0">
                    {fmtMoney(u.amount, currencySymbol)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {FLOW_CHIPS.map((fc) => (
                    <button
                      key={fc.id}
                      type="button"
                      onClick={() =>
                        setTagDrafts((prev) => ({
                          ...prev,
                          [u.tx_id]: { ...prev[u.tx_id], flow_class: fc.id },
                        }))
                      }
                      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                        draft.flow_class === fc.id
                          ? 'bg-[#10B981]/20 border-[#10B981]/50 text-[#10B981]'
                          : 'bg-[#0B0F0E] border-[#1F2D27] text-[#8EA39A]'
                      }`}
                    >
                      <Tag size={9} /> {fc.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1">
                  {QUICK_SECTOR_CHIPS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() =>
                        setTagDrafts((prev) => ({
                          ...prev,
                          [u.tx_id]: { ...prev[u.tx_id], category: sec },
                        }))
                      }
                      className={`rounded-md px-1.5 py-0.5 text-[9.5px] border ${
                        draft.category === sec
                          ? 'bg-[#14B8A6]/20 border-[#14B8A6]/50 text-[#14B8A6] font-semibold'
                          : 'bg-[#0B0F0E] border-[#1F2D27] text-[#8EA39A]'
                      }`}
                    >
                      {sec}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Bill Paid Confirmation */}
      {action.type === 'mark_bill_paid' && (
        <div className="space-y-2 rounded-xl border border-[#1F2D27] bg-[#121A17] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#DCE7E2]">
              <Calendar size={13} className="text-[#F97316]" />
              {action.bill_title || `Bill #${action.bill_id}`}
            </span>
            <span className="font-bold text-[#F97316] mm-tabular">
              {fmtMoney(action.amount, currencySymbol)}
            </span>
          </div>
          {wallets.length > 0 && (
            <label className="flex items-center gap-2 text-[10.5px] text-[#8EA39A]">
              <Wallet size={12} className="shrink-0" />
              <select
                value={selectedWalletId}
                onChange={(e) => setSelectedWalletId(e.target.value)}
                className="flex-1 min-w-0 rounded-lg border border-[#1F2D27] bg-[#0B0F0E] px-2 py-1 text-base sm:text-xs text-[#DCE7E2] focus:outline-none focus:ring-1 focus:ring-[#10B981]"
              >
                <option value="">No wallet deduction</option>
                {wallets.map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {errorText && (
        <p className="text-[11px] text-[#F43F5E] break-words">{errorText}</p>
      )}

      {/* Footer Actions */}
      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="button"
          disabled={busy}
          onClick={handleConfirmClick}
          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#10B981] hover:bg-[#34D399] px-3 py-2 text-xs font-bold text-[#052016] disabled:opacity-50 transition-colors"
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} strokeWidth={2.5} />}
          {busy ? 'Saving...' : primaryLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onCancel?.(action)}
          className="inline-flex items-center justify-center gap-1 rounded-xl border border-[#1F2D27] bg-[#121A17] hover:bg-[#18221E] px-3 py-2 text-xs font-semibold text-[#8EA39A] hover:text-[#DCE7E2] disabled:opacity-50"
        >
          <X size={13} />
          Cancel
        </button>
      </div>
    </div>
  );
}
