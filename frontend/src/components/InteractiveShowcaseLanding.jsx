import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Bus,
  Calculator,
  Check,
  Coffee,
  GraduationCap,
  HandCoins,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Sparkles,
  UserCheck,
  Utensils,
  Wallet,
  Zap,
} from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

const EDU_FEES_SAMPLE = 72500;
const DAYS_REMAINING = 30;
const DEFAULT_CASH = 5000;
const DEFAULT_COMMAND = 'aj cha 25, bus 30, friend 500 dhar';

const PRESET_COMMANDS = [
  'aj cha 25, bus 30, friend 500 dhar',
  'meem edu fee 20k',
  '1,800 tk headphone kinbo?',
];

const BANGLA_DIGIT_MAP = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

function normalizeDigits(str) {
  return String(str || '').replace(/[০-৯]/g, (ch) => BANGLA_DIGIT_MAP[ch] || ch);
}

function titleCase(str) {
  return str
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (/^[a-zA-Z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function detectIconKey(text, kind) {
  const low = text.toLowerCase();
  if (kind === 'loan') return 'loan';
  if (/(cha|tea|coffee|snack|biscuit|nasta|চা|কফি|নাস্তা)/i.test(low)) return 'coffee';
  if (/(bus|rickshaw|riksa|cng|uber|pathao|train|metro|fare|vara|বাস|রিকশা)/i.test(low)) return 'bus';
  if (/(lunch|dinner|breakfast|khawa|meal|rice|vat|burger|pizza|food|canteen|খাবার|ভাত|দুপুরে)/i.test(low)) return 'food';
  if (/(net|wifi|recharge|data|mb|internet|রিচার্জ|ইন্টারনেট)/i.test(low)) return 'phone';
  if (/(edu|tuition|exam|semester|book|print|fee|সেমিস্টার|পরীক্ষা|বই)/i.test(low)) return 'edu';
  if (/(shop|shirt|pant|shoes|daraz|cloth|কেনাকাটা)/i.test(low)) return 'shop';
  return 'wallet';
}

function detectCategoryLabel(text, kind, direction) {
  if (kind === 'loan') return direction === 'lent' ? 'Loan Lent' : 'Loan Borrowed';
  const low = text.toLowerCase();
  if (/(cha|tea|coffee|snack|biscuit|nasta|চা|কফি|নাস্তা)/i.test(low)) return 'Food';
  if (/(bus|rickshaw|riksa|cng|uber|pathao|train|metro|fare|vara|বাস|রিকশা)/i.test(low)) return 'Transport';
  if (/(lunch|dinner|breakfast|khawa|meal|rice|vat|burger|pizza|food|canteen|খাবার|ভাত|দুপুরে)/i.test(low)) return 'Meals';
  if (/(net|wifi|recharge|data|mb|internet|রিচার্জ|ইন্টারনেট)/i.test(low)) return 'Net/Recharge';
  if (/(edu|tuition|exam|semester|book|print|fee|সেমিস্টার|পরীক্ষা|বই)/i.test(low)) return 'Academic';
  if (/(shop|shirt|pant|shoes|daraz|cloth|কেনাকাটা)/i.test(low)) return 'Shopping';
  if (kind === 'income') return 'Allowance';
  return 'General';
}

function parseSandboxCommand(rawText) {
  const normalized = normalizeDigits(rawText).trim();
  if (!normalized) return [];

  const clauses = normalized
    .split(/[,;\n।]+|\s+(?:and|plus|আর|এবং|r)\s+/i)
    .map((c) => c.trim())
    .filter(Boolean);

  const items = [];
  clauses.forEach((clause, idx) => {
    const numMatch = clause.match(/(\d[\d,]*(?:\.\d{1,2})?)\s*(k)?\b/i);
    if (!numMatch) return;
    const baseNum = Number(numMatch[1].replace(/,/g, ''));
    const amount = numMatch[2] ? baseNum * 1000 : baseNum;
    if (!Number.isFinite(amount) || amount <= 0) return;

    const low = clause.toLowerCase();
    const isWhatIf = /(kinbo|kinte parbo|afford|should i buy|can i buy|\?|কিনব|কিনবো)/i.test(low);
    const isEarmarked = /(edu|tuition fee|exam fee|semester|retake|registration|meem|সেমিস্টার|পরীক্ষা ফি)/i.test(low);
    const isLent = /(dhar dilam|lent|ধার দিলাম|ধার দিয়েছি|ধার দিয়েছি|paona|পাওনা)/i.test(low);
    const isBorrowed = /(dhar nilam|borrowed|dhar|ধার নিলাম|ধার নিয়েছি|ধার নিয়েছি|ধার|loan)/i.test(low);
    const isIncome =
      !isWhatIf &&
      !isLent &&
      !isBorrowed &&
      !isEarmarked &&
      /(salary|income|allowance|pelam|received|refund|bonus|বেতন|পেলাম|আয়|আয়|টিউশনি)/i.test(low);

    let kind = 'expense';
    let direction = null;
    if (isWhatIf) {
      kind = 'what_if';
    } else if (isEarmarked) {
      kind = 'earmarked';
    } else if (isLent) {
      kind = 'loan';
      direction = 'lent';
    } else if (isBorrowed) {
      kind = 'loan';
      direction = 'borrowed';
    } else if (isIncome) {
      kind = 'income';
    }

    let label = clause
      .replace(/(\d[\d,]*(?:\.\d{1,2})?)\s*k?\b/gi, ' ')
      .replace(/\b(aj|ajke|today|yesterday|kal|gotokal|tk|taka|bdt|theke|ke|diye|dilam|nilam|dhar|loan|borrowed|lent|kinbo|afford|can|should|buy|r)\b/gi, ' ')
      .replace(/(আজকে|আজ|গতকাল|টাকা|থেকে|ধার|নিলাম|দিলাম|লোন|কিনব|কিনবো)/g, ' ')
      .replace(/\?/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!label) {
      label = kind === 'loan' ? 'Friend' : kind === 'earmarked' ? 'Edu Fee' : detectCategoryLabel(clause, kind, direction);
    }

    items.push({
      id: `sim-${idx}-${amount}`,
      label: titleCase(label).slice(0, 28),
      category: kind === 'earmarked' ? 'Edu Fee' : detectCategoryLabel(clause, kind, direction),
      kind,
      direction,
      amount,
      iconKey: kind === 'earmarked' ? 'edu' : kind === 'what_if' ? 'shop' : detectIconKey(clause, kind),
    });
  });

  return items.slice(0, 8);
}

function RowIcon({ iconKey }) {
  const props = { size: 15, strokeWidth: 1.75 };
  if (iconKey === 'coffee') return <Coffee {...props} className="text-[#F97316]" />;
  if (iconKey === 'bus') return <Bus {...props} className="text-[#14B8A6]" />;
  if (iconKey === 'food') return <Utensils {...props} className="text-[#F97316]" />;
  if (iconKey === 'phone') return <Smartphone {...props} className="text-[#14B8A6]" />;
  if (iconKey === 'edu') return <GraduationCap {...props} className="text-[#10B981]" />;
  if (iconKey === 'shop') return <ShoppingBag {...props} className="text-[#F43F5E]" />;
  if (iconKey === 'loan') return <HandCoins {...props} className="text-[#F97316]" />;
  return <Wallet {...props} className="text-[#10B981]" />;
}

export default function InteractiveShowcaseLanding({ children }) {
  const { lang, t, switchLang } = useI18n();
  const [scope, setScope] = useState('core'); // 'core' | 'all'
  const [monthlyCash, setMonthlyCash] = useState(DEFAULT_CASH);
  const [command, setCommand] = useState(DEFAULT_COMMAND);
  const [appliedDelta, setAppliedDelta] = useState(0);
  const [appliedCount, setAppliedCount] = useState(0);
  const [hasApplied, setHasApplied] = useState(false);

  const inputRef = useRef(null);

  const parsedItems = useMemo(() => parseSandboxCommand(command), [command]);

  const effectiveCash = useMemo(() => {
    const base = scope === 'all' ? monthlyCash + EDU_FEES_SAMPLE : monthlyCash;
    return Math.max(0, base + appliedDelta);
  }, [monthlyCash, scope, appliedDelta]);

  const dailySafe = Math.floor(effectiveCash / DAYS_REMAINING);
  const isModified =
    hasApplied || monthlyCash !== DEFAULT_CASH || command !== DEFAULT_COMMAND || scope !== 'core';

  const scrollToAuth = () => {
    const el = document.getElementById('showcase-auth');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const focusSimulator = () => {
    const card = document.getElementById('student-simulator');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => inputRef.current?.focus(), 220);
  };

  const handleConfirmAll = () => {
    if (!parsedItems.length) return;
    let delta = 0;
    parsedItems.forEach((item) => {
      if (item.kind === 'expense' || item.kind === 'what_if') delta -= item.amount;
      else if (item.kind === 'income') delta += item.amount;
      // Loans and Earmarked Edu Fees stay isolated from Core personal daily cash
    });
    setAppliedDelta((prev) => prev + delta);
    setAppliedCount((prev) => prev + parsedItems.length);
    setHasApplied(true);
  };

  const hasWhatIfOnly = parsedItems.length === 1 && parsedItems[0].kind === 'what_if';
  const whatIfItem = hasWhatIfOnly ? parsedItems[0] : null;
  const whatIfAfterCash = whatIfItem ? effectiveCash - whatIfItem.amount : effectiveCash;
  const whatIfAfterDaily = Math.floor(Math.max(0, whatIfAfterCash) / DAYS_REMAINING);
  const whatIfStatus = !whatIfItem
    ? 'ok'
    : whatIfAfterCash < 0
    ? 'over'
    : whatIfAfterDaily < 110
    ? 'tight'
    : 'ok';

  const handleReset = () => {
    setScope('core');
    setMonthlyCash(DEFAULT_CASH);
    setCommand(DEFAULT_COMMAND);
    setAppliedDelta(0);
    setAppliedCount(0);
    setHasApplied(false);
  };

  const fmtBdt = (n) => `৳${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

  return (
    <div className="min-h-screen bg-[#0B0F0E] text-[#DCE7E2] overflow-x-clip">
      {/* Clean Single-Line Top Navbar (No Left Floating Sidebar) */}
      <header className="sticky top-0 z-30 border-b border-[#1F2D27] bg-[#0B0F0E]/92 backdrop-blur-md">
        <div
          className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 pb-3 flex items-center justify-between gap-1.5 sm:gap-2 min-w-0"
          style={{ paddingTop: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}
        >
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 shrink-0">
            <img
              src="/logo.png"
              alt="Money Manager AI"
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl object-cover border border-[#D4AF37]/60 shrink-0"
            />
            <div className="min-w-0 leading-tight">
              <p className="text-[12.5px] sm:text-sm font-bold text-[#DCE7E2] whitespace-nowrap">
                Money Manager <span className="text-[#10B981]">AI</span>
              </p>
              <p className="text-[8.5px] sm:text-[10px] text-[#C9B068] font-medium tracking-[0.05em] uppercase whitespace-nowrap">
                {t('lp_platform_tag')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => switchLang(lang === 'en' ? 'bn' : 'en')}
              aria-label="Toggle language"
              className="px-2 sm:px-2.5 py-1.5 rounded-lg border border-[#1F2D27] bg-[#121A17] hover:bg-[#18221E] text-[10.5px] sm:text-[11px] font-semibold text-[#DCE7E2] transition-colors whitespace-nowrap"
            >
              {lang === 'en' ? 'EN / BN' : 'BN / EN'}
            </button>
            <button
              type="button"
              onClick={scrollToAuth}
              className="inline-flex items-center gap-1 px-2.5 sm:px-4 py-1.5 rounded-lg bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-[11.5px] sm:text-xs font-bold transition-colors whitespace-nowrap active:scale-95"
            >
              <span>{t('lp_sign_in')}</span>
              <ArrowRight size={13} strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section: 2-Column on Desktop, Clean Stack on Mobile */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 sm:pt-14 pb-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          {/* Left Column */}
          <div className="lg:col-span-6 space-y-5 min-w-0">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-[#1F2D27] bg-[#121A17] text-[#10B981] text-xs font-semibold">
              <Sparkles size={13} strokeWidth={1.75} />
              <span>{t('lp_badge')}</span>
            </span>

            <h1 className="text-[30px] sm:text-[42px] lg:text-[48px] font-bold tracking-tight leading-[1.14] text-white">
              {t('lp_hero_title')}
            </h1>

            <p className="text-sm sm:text-base text-[#8EA39A] leading-relaxed max-w-xl">
              {t('lp_hero_sub')}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={scrollToAuth}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-sm font-bold transition-colors active:scale-95"
              >
                <span>{t('lp_open_app')}</span>
                <ArrowRight size={16} strokeWidth={2.2} />
              </button>
              <button
                type="button"
                onClick={focusSimulator}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl border border-[#1F2D27] bg-[#121A17] hover:bg-[#18221E] text-[#DCE7E2] text-sm font-semibold transition-colors"
              >
                <span>{t('lp_try_sim')}</span>
              </button>
            </div>

            <p className="flex items-center gap-2 text-xs text-[#8EA39A] pt-1">
              <ShieldCheck size={14} strokeWidth={1.75} className="text-[#10B981] shrink-0" />
              <span>{t('lp_trust_line')}</span>
            </p>
          </div>

          {/* Right Column: Interactive Student Budget Simulator (100% Client-Side Sandbox) */}
          <div className="lg:col-span-6 min-w-0 relative">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-6 rounded-[36px]"
              style={{
                background:
                  'radial-gradient(circle at 50% 42%, rgba(16, 185, 129, 0.11), rgba(20, 184, 166, 0.04) 45%, transparent 74%)',
              }}
            />
            <div
              id="student-simulator"
              className="relative rounded-2xl border border-[#1F2D27] bg-[#121A17] overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.45)]"
            >
              {/* Card Header */}
              <div className="px-4 sm:px-5 py-3.5 border-b border-[#18221E] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Calculator size={16} strokeWidth={1.75} className="text-[#10B981] shrink-0" />
                  <h2 className="text-sm font-bold text-[#DCE7E2] truncate">
                    {t('lp_sim_title')}
                  </h2>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isModified && (
                    <button
                      type="button"
                      onClick={handleReset}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#1F2D27] bg-[#18221E] hover:border-[#10B981]/50 text-[10.5px] font-semibold text-[#DCE7E2] transition-colors"
                    >
                      <RotateCcw size={11} strokeWidth={1.75} />
                      <span>{t('lp_sim_reset')}</span>
                    </button>
                  )}
                  <span className="px-2 py-0.5 rounded-md border border-[#1F2D27] bg-[#0B0F0E] text-[10px] font-medium text-[#8EA39A] whitespace-nowrap">
                    {t('lp_sim_sandbox')}
                  </span>
                </div>
              </div>

              <div className="p-4 sm:p-5 space-y-4">
                {/* Row 1: Core | All Flows Toggle + Edu Fees Separate Pill */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="inline-flex p-0.5 rounded-lg border border-[#1F2D27] bg-[#0B0F0E]">
                    {[
                      { id: 'core', label: t('lp_scope_core') },
                      { id: 'all', label: t('lp_scope_all') },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setScope(opt.id)}
                        className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                          scope === opt.id
                            ? 'bg-[#10B981] text-[#052016]'
                            : 'text-[#8EA39A] hover:text-[#DCE7E2]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#1F2D27] bg-[#0B0F0E] text-xs min-w-0">
                    <GraduationCap size={14} strokeWidth={1.75} className="text-[#14B8A6] shrink-0" />
                    <span className="text-[#8EA39A] whitespace-nowrap">{t('lp_edu_label')}</span>
                    <span className="font-semibold text-[#DCE7E2] mm-tabular whitespace-nowrap">
                      {fmtBdt(EDU_FEES_SAMPLE)}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold uppercase whitespace-nowrap ${
                        scope === 'core'
                          ? 'bg-[#14B8A6]/15 text-[#14B8A6]'
                          : 'bg-[#F97316]/15 text-[#F97316]'
                      }`}
                    >
                      {t('lp_separate_pill')}
                    </span>
                  </div>
                </div>

                {/* Row 2: Range Slider Monthly Cash */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#DCE7E2]">
                      {t('lp_monthly_cash')}:{' '}
                      <strong className="text-[#10B981] mm-tabular">{fmtBdt(monthlyCash)}</strong>
                    </span>
                    <span className="text-[#8EA39A] mm-tabular whitespace-nowrap">
                      {t('lp_days_left')}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1000}
                    max={25000}
                    step={500}
                    value={monthlyCash}
                    onChange={(e) => setMonthlyCash(Number(e.target.value))}
                    aria-label={t('lp_monthly_cash')}
                    className="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-[#18221E] accent-[#10B981]"
                  />
                  <div className="flex justify-between text-[10px] text-[#8EA39A] mm-tabular">
                    <span>৳1,000</span>
                    <span>৳25,000</span>
                  </div>
                </div>

                {/* Highlighted Daily Safe-to-Spend Output Box */}
                <div
                  className={`rounded-xl border px-4 py-3 transition-colors ${
                    scope === 'core'
                      ? 'border-[#10B981]/40 bg-[#0B0F0E]'
                      : 'border-[#F97316]/45 bg-[#0B0F0E]'
                  }`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-xs font-medium text-[#8EA39A]">
                      {t('lp_daily_safe')}
                    </span>
                    <span
                      className={`text-2xl font-bold tracking-tight mm-tabular ${
                        scope === 'core' ? 'text-[#10B981]' : 'text-[#F97316]'
                      }`}
                    >
                      {fmtBdt(dailySafe)}
                      <span className="text-xs font-semibold text-[#8EA39A] ml-0.5">
                        {t('lp_per_day')}
                      </span>
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                    <span className="text-[#8EA39A]">
                      {scope === 'core' ? t('lp_edu_core_note') : t('lp_edu_all_note')}
                    </span>
                    <span className="text-[#DCE7E2] font-medium mm-tabular whitespace-nowrap">
                      {t('lp_remaining_label')} {fmtBdt(effectiveCash)}
                    </span>
                  </div>
                </div>

                {/* Bottom Half: Live Command Sandbox */}
                <div className="pt-3 border-t border-[#18221E] space-y-2.5">
                  <div className="space-y-1.5">
                    <p className="text-[10.5px] font-medium text-[#8EA39A]">
                      {t('lp_preset_label')}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {PRESET_COMMANDS.map((preset) => {
                        const isActive = command.trim() === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setCommand(preset);
                              if (hasApplied) setHasApplied(false);
                              inputRef.current?.focus();
                            }}
                            className={`px-2.5 py-1 rounded-full text-[10.5px] font-medium border transition-colors text-left ${
                              isActive
                                ? 'bg-[#10B981]/15 border-[#10B981]/45 text-[#10B981]'
                                : 'bg-[#0B0F0E] border-[#1F2D27] text-[#8EA39A] hover:text-[#DCE7E2] hover:border-[#10B981]/35'
                            }`}
                          >
                            {preset}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="sim-command-input"
                      className="text-xs font-medium text-[#DCE7E2]"
                    >
                      {t('lp_cmd_label')}
                    </label>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981] text-[10px] font-semibold shrink-0">
                      <Zap size={10} strokeWidth={2} />
                      <span>{t('lp_instant')}</span>
                    </span>
                  </div>

                  <input
                    id="sim-command-input"
                    ref={inputRef}
                    type="text"
                    value={command}
                    onChange={(e) => {
                      setCommand(e.target.value);
                      if (hasApplied) setHasApplied(false);
                    }}
                    placeholder="aj cha 25, bus 30, friend 500 dhar"
                    className="w-full rounded-xl border border-[#1F2D27] bg-[#0B0F0E] px-3 py-2.5 text-base sm:text-sm text-[#DCE7E2] placeholder-[#8EA39A]/60 focus:outline-none focus:ring-2 focus:ring-[#10B981]/50 focus:border-[#10B981]/60"
                  />

                  {/* What-If Affordability Verdict Card OR Standard Parsed Preview Rows */}
                  {whatIfItem ? (
                    <div
                      className={`rounded-xl border px-3.5 py-3 space-y-2 ${
                        whatIfStatus === 'over'
                          ? 'border-[#F43F5E]/40 bg-[#0B0F0E]'
                          : whatIfStatus === 'tight'
                          ? 'border-[#F97316]/40 bg-[#0B0F0E]'
                          : 'border-[#10B981]/40 bg-[#0B0F0E]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-7 h-7 rounded-lg border border-[#1F2D27] bg-[#121A17] flex items-center justify-center shrink-0">
                            <ShoppingBag size={14} strokeWidth={1.75} className="text-[#F97316]" />
                          </span>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[#DCE7E2] truncate">
                              {whatIfItem.label} · <span className="mm-tabular">{fmtBdt(whatIfItem.amount)}</span>
                            </p>
                            <p className="text-[10px] text-[#8EA39A]">{t('lp_whatif_pill')}</p>
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                            whatIfStatus === 'over'
                              ? 'bg-[#F43F5E]/15 text-[#F43F5E]'
                              : whatIfStatus === 'tight'
                              ? 'bg-[#F97316]/15 text-[#F97316]'
                              : 'bg-[#10B981]/15 text-[#10B981]'
                          }`}
                        >
                          {whatIfStatus === 'over'
                            ? t('lp_whatif_over')
                            : whatIfStatus === 'tight'
                            ? t('lp_whatif_tight')
                            : t('lp_whatif_ok')}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="rounded-lg border border-[#1F2D27] bg-[#121A17] px-2.5 py-1.5">
                          <p className="text-[10px] text-[#8EA39A]">{t('lp_whatif_before')}</p>
                          <p className="font-bold text-[#DCE7E2] mm-tabular">
                            {fmtBdt(dailySafe)}{t('lp_per_day')}
                          </p>
                        </div>
                        <div className="rounded-lg border border-[#1F2D27] bg-[#121A17] px-2.5 py-1.5">
                          <p className="text-[10px] text-[#8EA39A]">{t('lp_whatif_after')}</p>
                          <p
                            className={`font-bold mm-tabular ${
                              whatIfStatus === 'over'
                                ? 'text-[#F43F5E]'
                                : whatIfStatus === 'tight'
                                ? 'text-[#F97316]'
                                : 'text-[#10B981]'
                            }`}
                          >
                            {fmtBdt(whatIfAfterDaily)}{t('lp_per_day')}
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : parsedItems.length > 0 ? (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                      {parsedItems.map((item) => {
                        const isLoan = item.kind === 'loan';
                        const isEarmarked = item.kind === 'earmarked';
                        const isIncome = item.kind === 'income';
                        return (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-2.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] px-3 py-2"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="w-7 h-7 rounded-lg border border-[#1F2D27] bg-[#121A17] flex items-center justify-center shrink-0">
                                <RowIcon iconKey={item.iconKey} />
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <p className="text-xs font-semibold text-[#DCE7E2] truncate">
                                    {item.label}{' '}
                                    <span className="text-[#8EA39A] font-normal">
                                      · {isLoan
                                        ? (item.direction === 'lent' ? t('lp_loan_lent') : t('lp_loan_borrowed'))
                                        : item.category}
                                    </span>
                                  </p>
                                  {isEarmarked && (
                                    <span className="px-1.5 py-0.5 rounded bg-[#14B8A6]/15 text-[#14B8A6] text-[9.5px] font-semibold whitespace-nowrap">
                                      {t('lp_earmarked_pill')}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[10px] text-[#8EA39A] truncate">
                                  {isEarmarked
                                    ? t('lp_earmarked_note')
                                    : isLoan
                                    ? t('lp_loan_note')
                                    : isIncome
                                    ? t('lp_income_tag')
                                    : t('lp_expense_tag')}
                                </p>
                              </div>
                            </div>
                            <span
                              className={`text-xs font-bold mm-tabular shrink-0 ${
                                isEarmarked
                                  ? 'text-[#14B8A6]'
                                  : isLoan
                                  ? 'text-[#F97316]'
                                  : isIncome
                                  ? 'text-[#10B981]'
                                  : 'text-[#F43F5E]'
                              }`}
                            >
                              {isEarmarked
                                ? ''
                                : isLoan
                                ? (item.direction === 'lent' ? '-' : '+')
                                : isIncome
                                ? '+'
                                : '-'}
                              {fmtBdt(item.amount)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-[11px] text-[#8EA39A] py-2">{t('lp_parsed_none')}</p>
                  )}

                  {/* Footer Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] text-[#8EA39A] mm-tabular">
                      {parsedItems.length === 1
                        ? t('lp_parsed_single')
                        : parsedItems.length > 1
                        ? `${parsedItems.length} ${t('lp_parsed_multi')}`
                        : ''}
                    </span>

                    <div className="flex items-center gap-2 ml-auto">
                      {hasApplied && (
                        <button
                          type="button"
                          onClick={handleReset}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#1F2D27] bg-[#18221E] text-[11px] font-semibold text-[#DCE7E2] hover:border-[#10B981]/50"
                        >
                          <RotateCcw size={12} strokeWidth={1.75} />
                          <span>{t('lp_sim_reset')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!parsedItems.length}
                        onClick={handleConfirmAll}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors disabled:opacity-40 ${
                          hasApplied
                            ? 'bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/45'
                            : 'bg-[#10B981] hover:bg-[#34D399] text-[#052016]'
                        }`}
                      >
                        <Check size={13} strokeWidth={2.4} />
                        <span>
                          {hasApplied
                            ? `${t('lp_applied')} ✓ (${appliedCount})`
                            : whatIfItem
                            ? t('lp_whatif_cta')
                            : t('lp_confirm_all')}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Compact 3-Card Bento Grid (Production-Ready Strengths) */}
        <div className="mt-8 sm:mt-11 grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {[
            {
              icon: Sparkles,
              accent: 'text-[#10B981] border-[#10B981]/30 bg-[#10B981]/10',
              bar: 'bg-[#10B981]',
              title: t('lp_bento_1_title'),
              desc: t('lp_bento_1_desc'),
            },
            {
              icon: Calculator,
              accent: 'text-[#14B8A6] border-[#14B8A6]/30 bg-[#14B8A6]/10',
              bar: 'bg-[#14B8A6]',
              title: t('lp_bento_2_title'),
              desc: t('lp_bento_2_desc'),
            },
            {
              icon: Bell,
              accent: 'text-[#F97316] border-[#F97316]/30 bg-[#F97316]/10',
              bar: 'bg-[#F97316]',
              title: t('lp_bento_3_title'),
              desc: t('lp_bento_3_desc'),
            },
          ].map(({ icon: Icon, accent, bar, title, desc }) => (
            <div
              key={title}
              className="relative overflow-hidden rounded-2xl border border-[#1F2D27] bg-[#121A17] p-4 space-y-2"
            >
              <div className={`absolute top-0 inset-x-0 h-[2px] ${bar} opacity-70`} />
              <span className={`w-8 h-8 rounded-lg border inline-flex items-center justify-center ${accent}`}>
                <Icon size={16} strokeWidth={1.75} />
              </span>
              <h3 className="text-sm font-bold text-[#DCE7E2]">{title}</h3>
              <p className="text-xs text-[#8EA39A] leading-relaxed">{desc}</p>
            </div>
          ))}
        </div>

        {/* Minimal Bottom Tech Strip */}
        <div className="mt-6 pt-5 border-t border-[#18221E] grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[
            { icon: Sparkles, label: t('lp_tech_sms') },
            { icon: Calculator, label: t('lp_tech_decimal') },
            { icon: Bell, label: t('lp_tech_copilot') },
            { icon: ShieldCheck, label: t('lp_tech_vault') },
          ].map(({ icon: Icon, label }) => (
            <div
              key={label}
              className="flex items-center gap-2.5 rounded-xl border border-[#1F2D27] bg-[#121A17] px-3.5 py-2.5 min-w-0"
            >
              <Icon size={16} strokeWidth={1.75} className="text-[#14B8A6] shrink-0" />
              <span className="text-xs font-medium text-[#DCE7E2] leading-snug">
                {label}
              </span>
            </div>
          ))}
        </div>
      </main>

      {/* Sign In / Register Portal (Preserves Existing Auth Flows Identically) */}
      <section
        id="showcase-auth"
        className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 pb-20 border-t border-[#18221E]"
      >
        <div className="text-center max-w-lg mx-auto mb-7 space-y-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#121A17] border border-[#1F2D27] text-[#10B981] text-xs font-semibold">
            <UserCheck size={13} strokeWidth={1.75} />
            <span>{t('lp_auth_badge')}</span>
          </span>
          <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
            {t('lp_auth_title')}
          </h2>
          <p className="text-xs sm:text-sm text-[#8EA39A]">
            {t('lp_auth_sub')}
          </p>
        </div>

        <div className="flex justify-center">{children}</div>
      </section>
    </div>
  );
}
