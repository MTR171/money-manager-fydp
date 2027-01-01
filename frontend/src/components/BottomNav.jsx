import { useState } from 'react';
import { motion } from 'framer-motion';
import { Drawer } from 'vaul';
import { LogOut, ShieldCheck } from 'lucide-react';
import AppIcon from './AppIcon';
import {
  DashboardIcon,
  TransactionsIcon,
  WalletsIcon,
  LoansIcon,
  BudgetsIcon,
  GoalsIcon,
  BillsIcon,
  ReportsIcon,
  InsightsIcon,
  AiAssistantIcon,
  SettingsIcon,
  NavIconTile,
} from './icons/MoneyManagerIcons';
import { useI18n } from '../i18n/I18nContext';

const BOTTOM_NAV_ICONS = {
  dashboard: DashboardIcon,
  transactions: TransactionsIcon,
  wallets: WalletsIcon,
  loans: LoansIcon,
  'ai-assistant': AiAssistantIcon,
  budgets: BudgetsIcon,
  goals: GoalsIcon,
  bills: BillsIcon,
  reports: ReportsIcon,
  insights: InsightsIcon,
  settings: SettingsIcon,
};

const PRIMARY_ITEMS = [
  { key: 'dashboard',    i18nKey: 'dashboard',    icon: 'layout-dashboard' },
  { key: 'transactions', i18nKey: 'transactions', icon: 'arrow-up-down' },
  { key: 'budgets',      i18nKey: 'budgets',      icon: 'piggy-bank' },
  { key: 'loans',        i18nKey: 'loans',        icon: 'hand-coins' },
];

const MORE_ITEMS = [
  { key: 'ai-assistant', i18nKey: 'ai_assistant', icon: 'sparkles',    color: 'text-[#10B981] dark:text-[#34D399]' },
  { key: 'wallets',      i18nKey: 'wallets',      icon: 'wallet',      color: 'text-violet-500 dark:text-violet-400' },
  { key: 'goals',        i18nKey: 'goals',        icon: 'target',      color: 'text-pink-500 dark:text-rose-400' },
  { key: 'bills',        i18nKey: 'bills',        icon: 'receipt',     color: 'text-orange-500 dark:text-orange-400' },
  { key: 'reports',      i18nKey: 'reports',      icon: 'bar-chart-3', color: 'text-sky-500 dark:text-cyan-400' },
  { key: 'settings',     i18nKey: 'settings',     icon: 'settings',    color: 'text-teal-500 dark:text-emerald-400' },
];

export default function BottomNav({ activeView, onNavigate, onLogout, isAdmin = false }) {
  const { t } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const isMoreActive =
    activeView === 'insights' ||
    (isAdmin && activeView === 'admin-panel') ||
    MORE_ITEMS.some((m) => m.key === activeView);

  return (
    <>
      <Drawer.Root open={moreOpen} onOpenChange={setMoreOpen} shouldScaleBackground={false}>
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-50 md:hidden bg-black/60 backdrop-blur-sm" />
          <Drawer.Content
            aria-describedby={undefined}
            className="mm-neon-card fixed bottom-0 left-0 right-0 z-50 md:hidden flex flex-col max-h-[90dvh] bg-white dark:bg-[#102119] rounded-t-3xl border-t border-slate-100 dark:border-emerald-500/30 shadow-2xl overflow-hidden outline-none"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))' }}
          >
            {/* Centered drag handle inside a ~48px hit target */}
            <div className="h-12 w-full flex items-center justify-center flex-shrink-0 cursor-grab active:cursor-grabbing">
              <Drawer.Handle className="!w-10 !h-1.5 !rounded-full !bg-slate-300 dark:!bg-emerald-700/70 !opacity-100 !m-0" />
            </div>

            <div className="flex items-center justify-between px-4 pb-3 flex-shrink-0">
              <Drawer.Title className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                More Tools
              </Drawer.Title>
              <Drawer.Close asChild>
                <button
                  type="button"
                  aria-label="Close More Tools"
                  className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <AppIcon name="x" size={16} />
                </button>
              </Drawer.Close>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 pb-2 space-y-2">
              {/* Featured full-width row for Insights (leaves clean 3x2 grid below with zero orphan hole) */}
              <button
                type="button"
                onClick={() => { onNavigate('insights'); setMoreOpen(false); }}
                className={`w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl border text-left transition-all ${
                  activeView === 'insights'
                    ? 'bg-[#10B981]/[0.12] border-[#10B981]/45 text-emerald-700 dark:text-[#DCE7E2]'
                    : 'bg-slate-50 dark:bg-[#121A17] border-slate-100 dark:border-[#1F2D27] text-slate-700 dark:text-[#DCE7E2]'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <NavIconTile
                    active={activeView === 'insights'}
                    className={activeView === 'insights' ? '' : 'bg-white border-slate-200 dark:bg-[#0B0F0E] dark:border-[#1F2D27]'}
                  >
                    <InsightsIcon size={20} strokeWidth={1.75} primaryColor="currentColor" accentColor="#10B981" />
                  </NavIconTile>
                  <div className="min-w-0">
                    <span className="block text-sm font-bold leading-tight">{t('insights') || 'Insights'}</span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {t('insights_subtitle') || 'Smart Analytics & Forecast'}
                    </span>
                  </div>
                </div>
                <AppIcon name="chevron-right" size={16} className="text-[#10B981] shrink-0" />
              </button>

              <div className="grid grid-cols-3 gap-2">
                {MORE_ITEMS.map(({ key, i18nKey }) => {
                  const active = activeView === key;
                  const IconComp = BOTTOM_NAV_ICONS[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => { onNavigate(key); setMoreOpen(false); }}
                      className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border text-xs font-semibold transition-all ${
                        active
                          ? 'bg-[#10B981]/[0.12] border-[#10B981]/40 text-emerald-700 dark:text-[#DCE7E2]'
                          : 'bg-slate-50 dark:bg-[#121A17] border-slate-100 dark:border-[#1F2D27] text-slate-600 dark:text-[#DCE7E2]'
                      }`}
                    >
                      <NavIconTile
                        active={active}
                        className={active ? '' : 'bg-white border-slate-200 dark:bg-[#0B0F0E] dark:border-[#1F2D27]'}
                      >
                        {IconComp && (
                          <IconComp
                            size={20}
                            strokeWidth={1.75}
                            primaryColor="currentColor"
                            accentColor="#10B981"
                          />
                        )}
                      </NavIconTile>
                      <span>{t(i18nKey)}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {isAdmin === true && (
              <div className="px-4 pt-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => { onNavigate('admin-panel'); setMoreOpen(false); }}
                  className={`w-full min-h-[44px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-sm font-semibold transition-all ${
                    activeView === 'admin-panel'
                      ? 'bg-[#10B981]/[0.14] border-[#10B981]/45 text-[#10B981]'
                      : 'bg-[#121A17] border-[#1F2D27] text-[#DCE7E2] hover:border-[#10B981]/35'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <ShieldCheck size={18} strokeWidth={1.75} className="text-[#10B981] shrink-0" />
                    <span className="truncate">{t('admin_panel') || 'Admin Panel'}</span>
                  </span>
                  <AppIcon name="chevron-right" size={16} className="text-[#10B981] shrink-0" />
                </button>
              </div>
            )}

            {onLogout && (
              <div className="px-4 pt-3 mt-1 border-t border-slate-200 dark:border-[#18221E] flex-shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onLogout();
                  }}
                  className="w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-[#F43F5E]/25 bg-[#F43F5E]/[0.08] hover:bg-[#F43F5E]/[0.16] active:scale-[0.99] text-[#F43F5E] text-sm font-semibold transition-all"
                >
                  <LogOut size={18} strokeWidth={1.75} />
                  <span>{t('sign_out') || 'Sign Out'}</span>
                </button>
              </div>
            )}
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>

      <nav
        className="mm-glossy-shell fixed bottom-0 left-0 right-0 z-40 md:hidden bg-[#fcf8ef]/90 dark:bg-[#0b1813]/92 border-t border-[#e4dac6] dark:border-emerald-500/30 shadow-[0_-8px_30px_rgba(0,0,0,0.2)]"
        style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}
      >
        <div className="flex items-center justify-around px-1 pt-1 min-h-[var(--bottom-nav-h,64px)]">
          {PRIMARY_ITEMS.map(({ key, i18nKey }) => {
            const isActive = activeView === key;
            const IconComp = BOTTOM_NAV_ICONS[key];
            return (
              <button
                key={key}
                type="button"
                onClick={() => { onNavigate(key); setMoreOpen(false); }}
                className={`relative flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-xl transition-all min-w-0 flex-1 ${
                  isActive
                    ? 'text-emerald-700 dark:text-[#10B981]'
                    : 'text-slate-500 dark:text-[#DCE7E2]/70 hover:text-slate-800 dark:hover:text-[#DCE7E2]'
                }`}
              >
                <div className="relative p-1.5 rounded-xl">
                  {isActive && (
                    <motion.span
                      layoutId="bottomnav-neon-pill"
                      transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                      className="absolute inset-0 rounded-xl bg-[#10B981]/[0.12] border border-[#10B981]/40"
                    />
                  )}
                  {IconComp && (
                    <IconComp
                      size={20}
                      strokeWidth={1.75}
                      primaryColor="currentColor"
                      accentColor="#10B981"
                      className="relative z-10"
                    />
                  )}
                </div>
                <span className={`text-[10px] font-medium truncate leading-none ${isActive ? 'text-emerald-600 dark:text-[#10B981] font-semibold' : ''}`}>
                  {t(i18nKey)}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            aria-expanded={moreOpen}
            aria-haspopup="dialog"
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
