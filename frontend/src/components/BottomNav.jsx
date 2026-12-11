import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import AppIcon from './AppIcon';
import { useI18n } from '../i18n/I18nContext';

const PRIMARY_ITEMS = [
  { key: 'dashboard',    i18nKey: 'dashboard',    icon: 'layout-dashboard' },
  { key: 'transactions', i18nKey: 'transactions', icon: 'arrow-up-down' },
  { key: 'wallets',      i18nKey: 'wallets',      icon: 'wallet' },
  { key: 'loans',        i18nKey: 'loans',        icon: 'hand-coins' },
];

const MORE_ITEMS = [
  { key: 'ai-assistant', i18nKey: 'ai_assistant', icon: 'sparkles',    color: 'text-amber-500 dark:text-amber-300' },
  { key: 'budgets',      i18nKey: 'budgets',      icon: 'piggy-bank',  color: 'text-violet-500 dark:text-violet-400' },
  { key: 'goals',        i18nKey: 'goals',        icon: 'target',      color: 'text-pink-500 dark:text-rose-400' },
  { key: 'bills',        i18nKey: 'bills',        icon: 'receipt',     color: 'text-orange-500 dark:text-orange-400' },
  { key: 'reports',      i18nKey: 'reports',      icon: 'bar-chart-3', color: 'text-sky-500 dark:text-cyan-400' },
  { key: 'settings',     i18nKey: 'settings',     icon: 'settings',    color: 'text-teal-500 dark:text-emerald-400' },
];

export default function BottomNav({ activeView, onNavigate }) {
  const { t } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const isMoreActive = MORE_ITEMS.some((m) => m.key === activeView);

  return (
    <>
      <AnimatePresence>
      {moreOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[45] md:hidden bg-black/55 backdrop-blur-sm"
          onClick={() => setMoreOpen(false)}
        >
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 18, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 360, damping: 28 }}
            className="mm-neon-card fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom))] left-3 right-3 max-h-[70dvh] overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-2xl p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">More Tools</p>
              <button onClick={() => setMoreOpen(false)} className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <AppIcon name="x" size={16} />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {MORE_ITEMS.map(({ key, i18nKey, icon, color }) => {
                const active = activeView === key;
                return (
                  <button
                    key={key}
                    onClick={() => { onNavigate(key); setMoreOpen(false); }}
                    className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border text-xs font-semibold transition-all ${
                      active
                        ? 'bg-emerald-50 dark:bg-emerald-500/20 border-emerald-400/70 text-emerald-700 dark:text-emerald-200 shadow-[0_0_18px_rgba(16,185,129,0.34)]'
                        : 'bg-slate-50 dark:bg-slate-800/70 border-slate-100 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <AppIcon name={icon} size={20} className={active ? 'text-emerald-400 drop-shadow-[0_0_8px_rgba(52,211,153,0.45)]' : color} />
                    <span>{t(i18nKey)}</span>
                  </button>
                );
              })}
            </div>
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>

      <nav className="mm-glossy-shell fixed bottom-0 left-0 right-0 z-50 md:hidden bg-[#fcf8ef]/90 dark:bg-[#0b1813]/92 border-t border-[#e4dac6] dark:border-emerald-500/30 shadow-[0_-8px_30px_rgba(0,0,0,0.2)] pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center justify-around px-1 py-1">
          {PRIMARY_ITEMS.map(({ key, i18nKey, icon }) => {
            const isActive = activeView === key;
            return (
              <button
                key={key}
                onClick={() => { onNavigate(key); setMoreOpen(false); }}
                className={`relative flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-xl transition-all min-w-0 flex-1 ${
                  isActive
                    ? 'text-emerald-500 dark:text-emerald-300'
                    : 'text-gray-400 dark:text-slate-500 hover:text-gray-600 dark:hover:text-slate-300'
                }`}
              >
                <div className="relative p-1.5 rounded-xl">
                  {isActive && (
                    <motion.span
                      layoutId="bottomnav-neon-pill"
                      transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                      className="absolute inset-0 rounded-xl bg-gradient-to-b from-emerald-500/20 to-cyan-500/10 border border-emerald-400/50 shadow-[0_0_18px_rgba(16,185,129,0.42)]"
                    />
                  )}
                  <AppIcon name={icon} size={20} className={`relative z-10 transition-all ${isActive ? 'scale-110' : ''}`} />
                </div>
                <span className={`text-[10px] font-medium truncate leading-none ${isActive ? 'text-emerald-500 dark:text-emerald-300 font-semibold' : ''}`}>
                  {t(i18nKey)}
                </span>
              </button>
            );
          })}

          <button
            onClick={() => setMoreOpen((o) => !o)}
            className={`flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-xl transition-all min-w-0 flex-1 ${
              isMoreActive || moreOpen
                ? 'text-emerald-500 dark:text-emerald-300'
                : 'text-gray-400 dark:text-slate-500 hover:text-gray-600 dark:hover:text-slate-300'
            }`}
          >
            <div className={`p-1.5 rounded-xl transition-all ${isMoreActive || moreOpen ? 'bg-emerald-50 dark:bg-emerald-500/20 border border-emerald-400/40 shadow-[0_0_16px_rgba(16,185,129,0.3)]' : ''}`}>
              <AppIcon name="more-horizontal" size={20} />
            </div>
            <span className="text-[10px] font-medium truncate leading-none">More</span>
          </button>
        </div>
      </nav>
    </>
  );
}
