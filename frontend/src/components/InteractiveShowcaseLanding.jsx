import React, { useState, useEffect, useRef } from 'react';
import {
  motion,
  useScroll,
  useSpring,
  useTransform,
} from 'framer-motion';
import {
  LayoutGrid,
  GitBranch,
  UserCheck,
  Smartphone,
  Sparkles,
  ShieldCheck,
  TrendingUp,
  CheckCircle2,
  ArrowDown,
  ArrowRight,
  Cpu,
  Wallet,
} from 'lucide-react';

const STEPS = [
  {
    id: '01',
    side: 'left',
    badge: 'T + 0 · Instant Capture',
    meta: 'MFS & Bank Listener',
    title: 'bKash, Nagad & Rocket SMS Auto-Sync',
    description:
      'Forward incoming MFS or Bank SMS via personal Webhook or scan paper receipts with OCR. OTPs & duplicates are filtered cleanly in real time.',
    checkText: 'Personal webhook + 16216 / bKash / Nagad parser',
    stateLabel: 'Webhook State:',
    stateValue: 'LIVE_SYNC',
    accentColor: '#10b981',
    borderActive: 'border-emerald-400/75 shadow-[0_0_38px_rgba(16,185,129,0.28)]',
    borderIdle: 'border-emerald-500/30 hover:border-emerald-400/65',
    pillBg: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300',
    titleColor: 'text-emerald-200',
    iconBg: 'bg-emerald-500/20 text-emerald-300',
    icon: Smartphone,
  },
  {
    id: '02',
    side: 'right',
    badge: 'T + 1 · < 20ms Engine',
    meta: 'Smart Finance Router',
    title: 'Dual-Wallet & Loan Reconciliation',
    description:
      'Every transaction auto-predicts its Bangladeshi & English spending category, updates matching Cash/bKash/Rocket wallet balances, and tracks Lend & Borrow.',
    checkText: 'Auto-categorizer + atomic wallet & transfer sync',
    stateLabel: 'Queue State:',
    stateValue: 'MATCHED',
    accentColor: '#22d3ee',
    borderActive: 'border-cyan-400/80 shadow-[0_0_40px_rgba(34,211,238,0.28)]',
    borderIdle: 'border-cyan-500/35 hover:border-cyan-400/75',
    pillBg: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-300',
    titleColor: 'text-cyan-200',
    iconBg: 'bg-cyan-500/20 text-cyan-300',
    icon: Wallet,
  },
  {
    id: '03',
    side: 'left',
    badge: 'T + 2 · Real-Time ML',
    meta: 'Accredited Risk Advisor',
    title: 'AI Overspending Guard & Rollover Budgets',
    description:
      'Machine-learning risk prediction, anomaly alerts, 50/30/20 benchmarks, and automatic monthly budget rollover keep your savings rate healthy.',
    checkText: 'ML risk score + 3-day due bill notifications',
    stateLabel: 'Risk Model:',
    stateValue: 'IN_EVALUATION',
    accentColor: '#f59e0b',
    borderActive: 'border-amber-400/80 shadow-[0_0_40px_rgba(245,158,11,0.26)]',
    borderIdle: 'border-amber-500/35 hover:border-amber-400/75',
    pillBg: 'bg-amber-500/15 border-amber-400/40 text-amber-300',
    titleColor: 'text-amber-200',
    iconBg: 'bg-amber-500/20 text-amber-300',
    icon: Cpu,
  },
  {
    id: '04',
    side: 'right',
    badge: 'T + 3 · Zero Loss',
    meta: 'Auto-Vault Persistence',
    title: 'Offline Queue & Cloud Update Vault',
    description:
      'Keep recording Bills, Loans, Wallets & Expenses even offline. IndexedDB Auto-Vault & 1-click JSON/PDF export ensure zero data loss across updates.',
    checkText: 'Full IndexedDB Vault + instant cloud restore',
    stateLabel: 'Vault Shield:',
    stateValue: 'PROTECTED',
    accentColor: '#a78bfa',
    borderActive: 'border-violet-400/80 shadow-[0_0_40px_rgba(167,139,250,0.26)]',
    borderIdle: 'border-violet-500/35 hover:border-violet-400/75',
    pillBg: 'bg-violet-500/15 border-violet-400/40 text-violet-300',
    titleColor: 'text-violet-200',
    iconBg: 'bg-violet-500/20 text-violet-300',
    icon: ShieldCheck,
  },
];

const RAIL_ITEMS = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid, targetId: 'showcase-overview' },
  { id: 'how-it-works', label: 'How It Works', icon: GitBranch, targetId: 'showcase-how-it-works' },
  { id: 'auth', label: 'Login / Register', icon: UserCheck, targetId: 'showcase-auth' },
];

const LIVE_FEED_SAMPLES = [
  { provider: 'bKash', label: 'bKash Payment · Foodpanda', amount: '-৳450.00', cat: 'Food/Dining', badge: 'text-rose-300 bg-rose-500/15 border-rose-400/30' },
  { provider: 'Rocket', label: 'DBBL Rocket · Salary Credit', amount: '+৳15,000', cat: 'Income', badge: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/30' },
  { provider: 'Nagad', label: 'Nagad Bill Pay · Fiber Net', amount: '-৳1,000.00', cat: 'Utilities', badge: 'text-amber-300 bg-amber-500/15 border-amber-400/30' },
];

export default function InteractiveShowcaseLanding({ children }) {
  const [activeSection, setActiveSection] = useState('overview');
  const [activeStep, setActiveStep] = useState('02');
  const [feedIdx, setFeedIdx] = useState(0);

  const containerRef = useRef(null);
  const timelineRef = useRef(null);
  const { scrollYProgress } = useScroll({
    target: timelineRef,
    offset: ['start 72%', 'end 78%'],
  });
  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 110,
    damping: 22,
    restDelta: 0.001,
  });
  const glowOpacity = useTransform(smoothProgress, [0, 0.08, 1], [0.35, 1, 1]);

  const handleMouseMove = (e) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    containerRef.current.style.setProperty('--mx', `${e.clientX - rect.left}px`);
    containerRef.current.style.setProperty('--my', `${e.clientY - rect.top}px`);
  };

  // Cycle simulated SMS feed card gently in Overview
  useEffect(() => {
    const id = setInterval(() => {
      setFeedIdx(i => (i + 1) % LIVE_FEED_SAMPLES.length);
    }, 3200);
    return () => clearInterval(id);
  }, []);

  // Track which showcase section is currently in viewport
  useEffect(() => {
    const sections = RAIL_ITEMS.map(r => document.getElementById(r.targetId)).filter(Boolean);
    if (!sections.length || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const match = RAIL_ITEMS.find(r => r.targetId === entry.target.id);
            if (match) setActiveSection(match.id);
          }
        });
      },
      { threshold: 0.32 }
    );
    sections.forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const scrollToSection = (targetId, sectionId) => {
    if (sectionId) setActiveSection(sectionId);
    const el = document.getElementById(targetId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const currentFeed = LIVE_FEED_SAMPLES[feedIdx];

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      className="relative min-h-screen overflow-x-clip text-slate-100 select-none sm:select-auto"
      style={{
        '--mx': '50%',
        '--my': '20%',
        background:
          'radial-gradient(circle at 18% 12%, rgba(16, 185, 129, 0.22), transparent 42%), radial-gradient(circle at 84% 34%, rgba(56, 189, 248, 0.18), transparent 45%), radial-gradient(circle at 30% 72%, rgba(168, 85, 247, 0.16), transparent 48%), linear-gradient(160deg, #040a08 0%, #081511 45%, #060e16 100%)',
      }}
    >
      {/* Interactive Cursor Neon Spotlight */}
      <div
        className="pointer-events-none fixed inset-0 z-0 transition-opacity duration-300"
        style={{
          background:
            'radial-gradient(520px circle at var(--mx) var(--my), rgba(34, 211, 238, 0.13), rgba(16, 185, 129, 0.07) 40%, transparent 72%)',
        }}
      />

      {/* Blueprint Grid Overlay */}
      <div className="pointer-events-none fixed inset-0 mm-blueprint-grid opacity-65" />

      {/* Top Sticky Quick Header */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#060f0c]/75 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:pl-24 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <img
              src="/logo.png"
              alt="Money Manager AI"
              className="w-9 h-9 rounded-xl object-cover ring-1 ring-amber-400/50 shadow-lg"
            />
            <div>
              <p className="text-sm font-bold text-white leading-tight">
                Money Manager <span className="text-emerald-400">AI</span>
              </p>
              <p className="text-[10px] text-emerald-300/70 font-medium tracking-wide uppercase">
                Smart FinTech Platform
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => scrollToSection('showcase-how-it-works', 'how-it-works')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold text-slate-300 hover:text-white border border-white/10 hover:border-cyan-400/50 bg-white/5 transition-all"
            >
              <GitBranch size={13} className="text-cyan-400" />
              How It Works
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('showcase-auth', 'auth')}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-bold text-white bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 shadow-[0_0_20px_rgba(16,185,129,0.35)] transition-all active:scale-95"
            >
              Sign In / Start <ArrowRight size={13} />
            </button>
          </div>
        </div>
      </header>

      {/* Desktop Left Floating Vertical Pill Rail */}
      <nav
        aria-label="Section Navigation"
        className="hidden lg:flex fixed left-5 top-1/2 -translate-y-1/2 z-40 flex-col gap-2 p-2 rounded-[26px] bg-[#0b1613]/85 backdrop-blur-xl border border-white/10 shadow-[0_16px_48px_rgba(0,0,0,0.55)]"
      >
        {RAIL_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => scrollToSection(item.targetId, item.id)}
              className={`relative w-[68px] py-3 px-1.5 rounded-2xl flex flex-col items-center justify-center gap-1.5 text-[10px] font-semibold transition-colors ${
                isActive ? 'text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId="showcase-rail-pill"
                  transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                  className="absolute inset-0 rounded-2xl bg-gradient-to-b from-emerald-500/25 via-cyan-500/15 to-violet-500/20 border border-emerald-400/60 shadow-[0_0_22px_rgba(16,185,129,0.4)]"
                />
              )}
              {isActive && (
                <motion.span
                  layoutId="showcase-rail-dot"
                  transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                  className="absolute -right-1 top-1/2 -translate-y-1/2 w-1.5 h-3.5 rounded-full bg-emerald-300 shadow-[0_0_10px_#6ee7b7]"
                />
              )}
              <Icon size={17} className={`relative z-10 ${isActive ? 'text-emerald-300' : ''}`} />
              <span className="relative z-10 text-center leading-tight">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile Bottom Floating Pill Rail */}
      <nav
        aria-label="Mobile Section Navigation"
        className="lg:hidden fixed bottom-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 p-1.5 rounded-full bg-[#0b1613]/90 backdrop-blur-xl border border-white/15 shadow-2xl"
      >
        {RAIL_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => scrollToSection(item.targetId, item.id)}
              className={`relative flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-colors ${
                isActive ? 'text-white' : 'text-slate-400'
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId="showcase-mobile-pill"
                  transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                  className="absolute inset-0 rounded-full bg-emerald-500/25 border border-emerald-400/60 shadow-[0_0_14px_rgba(16,185,129,0.35)]"
                />
              )}
              <Icon size={13} className={`relative z-10 ${isActive ? 'text-emerald-300' : ''}`} />
              <span className="relative z-10">{item.label.split(' ')[0]}</span>
            </button>
          );
        })}
      </nav>

      {/* ── SECTION 1: OVERVIEW HERO ─────────────────────────────────────────── */}
      <section
        id="showcase-overview"
        className="relative max-w-6xl mx-auto px-4 sm:px-6 lg:pl-24 pt-12 pb-20 md:pt-20 md:pb-28"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: 'easeOut' }}
            className="lg:col-span-7 space-y-6"
          >
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-400/35 text-emerald-300 text-xs font-semibold">
              <Sparkles size={13} className="text-amber-400 animate-pulse" />
              <span>AI-Powered Personal Finance · EN &amp; বাংলা</span>
            </div>

            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-white leading-[1.15]">
              Control Every Taka with{' '}
              <span className="bg-gradient-to-r from-emerald-300 via-cyan-300 to-amber-300 bg-clip-text text-transparent">
                Live SMS Sync &amp; AI Intelligence
              </span>
            </h1>

            <p className="text-sm sm:text-base text-slate-300/90 max-w-xl leading-relaxed">
              Automatically capture bKash, Nagad &amp; Rocket SMS, track Cash &amp; Mobile Wallets, manage Loans &amp; Bills, and prevent overspending with real-time ML risk alerts — even offline.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => scrollToSection('showcase-auth', 'auth')}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl font-bold text-sm text-white bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600 hover:from-emerald-400 hover:to-teal-400 shadow-[0_0_30px_rgba(16,185,129,0.4)] transition-all active:scale-95"
              >
                Open App / Sign In <ArrowRight size={16} />
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('showcase-how-it-works', 'how-it-works')}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl font-semibold text-sm text-slate-200 border border-white/15 bg-white/5 hover:bg-white/10 hover:border-cyan-400/50 transition-all"
              >
                Explore Pipeline <ArrowDown size={15} className="text-cyan-400 animate-bounce" />
              </button>
            </div>
          </motion.div>

          {/* Interactive Preview Floating Glass Panel */}
          <motion.div
            initial={{ opacity: 0, y: 28, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.6, delay: 0.12, ease: 'easeOut' }}
            whileHover={{ y: -4 }}
            className="lg:col-span-5"
          >
            <div className="relative rounded-3xl p-5 sm:p-6 bg-[#0d1c17]/80 backdrop-blur-2xl border border-cyan-400/35 shadow-[0_0_50px_rgba(16,185,129,0.18)] space-y-4">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                  Live Auto-Sync Stream
                </span>
                <span className="text-[11px] font-mono text-slate-400">v1.2.9 · Ready</span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-2xl bg-white/[0.04] border border-white/10">
                  <p className="text-[11px] text-slate-400">bKash + Rocket</p>
                  <p className="text-lg font-bold text-emerald-300 mt-0.5">৳15,740.00</p>
                </div>
                <div className="p-3.5 rounded-2xl bg-white/[0.04] border border-white/10">
                  <p className="text-[11px] text-slate-400 flex items-center gap-1">
                    <TrendingUp size={11} className="text-amber-400" /> AI Risk Guard
                  </p>
                  <p className="text-lg font-bold text-amber-300 mt-0.5">Low · 88%</p>
                </div>
              </div>

              <motion.div
                key={feedIdx}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35 }}
                className="p-3.5 rounded-2xl bg-[#07110e]/90 border border-white/10 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">{currentFeed.label}</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">Auto-category: {currentFeed.cat}</p>
                </div>
                <span className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold border whitespace-nowrap ${currentFeed.badge}`}>
                  {currentFeed.amount}
                </span>
              </motion.div>
            </div>
          </motion.div>
        </div>
      </section>

      {/* ── SECTION 2: HOW IT WORKS (SCROLL-LINKED GLOWING CURVED PATH) ────── */}
      <section
        id="showcase-how-it-works"
        ref={timelineRef}
        className="relative max-w-6xl mx-auto px-4 sm:px-6 lg:pl-24 py-16 md:py-24"
      >
        <div className="text-center max-w-2xl mx-auto mb-14 md:mb-20 space-y-3">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-400/30 text-cyan-300 text-xs font-semibold">
            <GitBranch size={12} /> Interactive Money Pipeline
          </span>
          <h2 className="text-2xl sm:text-4xl font-extrabold text-white">
            How Money Manager AI Works
          </h2>
          <p className="text-xs sm:text-sm text-slate-400">
            Scroll through the 4-stage pipeline — watch your transactions flow from mobile SMS straight into verified AI insights &amp; protected cloud storage.
          </p>
        </div>

        {/* Timeline Canvas */}
        <div className="relative">
          {/* Desktop Curved Glowing SVG Laser Path */}
          <svg
            aria-hidden="true"
            viewBox="0 0 1000 1040"
            preserveAspectRatio="none"
            className="hidden md:block pointer-events-none absolute inset-0 w-full h-full z-0"
          >
            <defs>
              <linearGradient id="mmNeonPathGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#10b981" />
                <stop offset="35%" stopColor="#22d3ee" />
                <stop offset="68%" stopColor="#a855f7" />
                <stop offset="100%" stopColor="#f59e0b" />
              </linearGradient>
              <filter id="mmLaserGlow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="6" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Subtle background dashed guide */}
            <path
              d="M 280 95 C 280 230, 720 210, 720 355 C 720 500, 280 480, 280 625 C 280 770, 720 755, 720 910"
              fill="none"
              stroke="rgba(148, 163, 184, 0.18)"
              strokeWidth="2.5"
              strokeDasharray="7 9"
            />

            {/* Ultra-wide ambient neon outer bloom */}
            <motion.path
              d="M 280 95 C 280 230, 720 210, 720 355 C 720 500, 280 480, 280 625 C 280 770, 720 755, 720 910"
              fill="none"
              stroke="url(#mmNeonPathGrad)"
              strokeWidth="16"
              strokeLinecap="round"
              filter="url(#mmLaserGlow)"
              opacity={0.38}
              style={{ pathLength: smoothProgress }}
            />

            {/* Bright inner neon glow drawn on scroll */}
            <motion.path
              d="M 280 95 C 280 230, 720 210, 720 355 C 720 500, 280 480, 280 625 C 280 770, 720 755, 720 910"
              fill="none"
              stroke="url(#mmNeonPathGrad)"
              strokeWidth="7.5"
              strokeLinecap="round"
              filter="url(#mmLaserGlow)"
              style={{ pathLength: smoothProgress, opacity: glowOpacity }}
            />

            {/* Crisp luminous white-cyan laser core */}
            <motion.path
              d="M 280 95 C 280 230, 720 210, 720 355 C 720 500, 280 480, 280 625 C 280 770, 720 755, 720 910"
              fill="none"
              stroke="#ecfeff"
              strokeWidth="2.2"
              strokeLinecap="round"
              opacity={0.92}
              style={{ pathLength: smoothProgress }}
            />
          </svg>

          {/* Alternating Glassmorphic Step Cards */}
          <div className="relative z-10 space-y-12 md:space-y-20">
            {STEPS.map((step, idx) => {
              const Icon = step.icon;
              const isLeft = step.side === 'left';
              const isSelected = activeStep === step.id;

              return (
                <motion.div
                  key={step.id}
                  initial={{ opacity: 0, y: 28 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: false, amount: 0.4 }}
                  transition={{ duration: 0.45, delay: 0.05 }}
                  onViewportEnter={() => setActiveStep(step.id)}
                  className={`flex flex-col md:flex-row items-center gap-5 md:gap-8 ${
                    isLeft ? 'md:justify-start' : 'md:justify-end'
                  }`}
                >
                  {/* Step Card Container */}
                  <motion.div
                    whileHover={{ y: -4, scale: 1.01 }}
                    onMouseEnter={() => setActiveStep(step.id)}
                    onClick={() => setActiveStep(step.id)}
                    className={`cursor-pointer w-full md:w-[54%] rounded-3xl p-5 sm:p-6 bg-[#101c1c]/85 backdrop-blur-xl border transition-all duration-300 ${
                      isSelected ? step.borderActive : step.borderIdle
                    } ${!isLeft ? 'md:order-2' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold border ${step.pillBg}`}>
                        <Icon size={12} />
                        {step.badge}
                      </span>
                      <span className="text-[11px] text-slate-400 font-medium">{step.meta}</span>
                    </div>

                    <h3 className={`text-lg sm:text-xl font-bold mb-2 ${step.titleColor}`}>
                      {step.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300/90 leading-relaxed mb-4">
                      {step.description}
                    </p>

                    <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 text-slate-300">
                        <CheckCircle2 size={14} className="text-emerald-400 flex-shrink-0" />
                        {step.checkText}
                      </span>
                      <span className="px-2.5 py-1 rounded-lg bg-[#08100f] border border-white/10 font-mono text-[10px] text-slate-300">
                        <span className="text-slate-500">{step.stateLabel} </span>
                        {step.stateValue}
                      </span>
                    </div>
                  </motion.div>

                  {/* Floating Circular Step Number Badge */}
                  <motion.div
                    animate={{
                      scale: isSelected ? 1.12 : 1,
                      boxShadow: isSelected
                        ? `0 0 28px ${step.accentColor}66`
                        : '0 8px 24px rgba(0,0,0,0.45)',
                    }}
                    transition={{ type: 'spring', stiffness: 280, damping: 20 }}
                    className={`w-16 h-16 rounded-full bg-[#0b1514]/95 border flex flex-col items-center justify-center flex-shrink-0 ${
                      isSelected ? 'border-white/50 text-white' : 'border-white/15 text-slate-300'
                    } ${!isLeft ? 'md:order-1' : ''}`}
                    style={isSelected ? { borderColor: step.accentColor } : undefined}
                  >
                    <span className="text-base font-extrabold leading-none">{step.id}</span>
                    <span className="text-[9px] tracking-widest uppercase text-slate-400 mt-1">
                      Step
                    </span>
                  </motion.div>
                </motion.div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ── SECTION 3: AUTH / SIGN IN PORTAL ────────────────────────────────── */}
      <section
        id="showcase-auth"
        className="relative max-w-6xl mx-auto px-4 sm:px-6 lg:pl-24 pt-8 pb-24"
      >
        <div className="text-center max-w-lg mx-auto mb-8 space-y-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-400/35 text-emerald-300 text-xs font-semibold">
            <UserCheck size={12} /> Ready to Start
          </span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white">
            Sign In or Create Your Account
          </h2>
          <p className="text-xs sm:text-sm text-slate-400">
            Your wallets, bills, loans &amp; history sync automatically across sessions.
          </p>
        </div>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: 0.45 }}
          className="flex justify-center"
        >
          {children}
        </motion.div>
      </section>
    </div>
  );
}
