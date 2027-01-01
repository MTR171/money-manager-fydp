import React from 'react';
import { motion } from 'framer-motion';
import { ShieldCheck } from 'lucide-react';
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

const SIDEBAR_ICON_MAP = {
  dashboard: DashboardIcon,
  transactions: TransactionsIcon,
  wallets: WalletsIcon,
  loans: LoansIcon,
  budgets: BudgetsIcon,
  goals: GoalsIcon,
  bills: BillsIcon,
  reports: ReportsIcon,
  insights: InsightsIcon,
  'ai-assistant': AiAssistantIcon,
  settings: SettingsIcon,
};

export const NAV_ITEMS = [
  { id: 'dashboard',    label: 'Dashboard',    i18nKey: 'dashboard',    icon: 'layout-dashboard', route: '/dashboard',    iconColor: 'text-emerald-500 dark:text-emerald-400' },
  { id: 'transactions', label: 'Transactions', i18nKey: 'transactions', icon: 'list',             route: '/transactions', iconColor: 'text-cyan-500 dark:text-cyan-400' },
  { id: 'wallets',      label: 'Wallets',      i18nKey: 'wallets',      icon: 'wallet',           route: '/wallets',      iconColor: 'text-amber-500 dark:text-amber-400' },
  { id: 'loans',        label: 'পাওনা-দেনা',   i18nKey: 'loans',        icon: 'hand-coins',       route: '/loans',        iconColor: 'text-orange-500 dark:text-orange-400' },
  { id: 'budgets',      label: 'Budgets',      i18nKey: 'budgets',      icon: 'piggy-bank',       route: '/budgets',      iconColor: 'text-violet-500 dark:text-violet-400' },
  { id: 'goals',        label: 'Goals',        i18nKey: 'goals',        icon: 'target',           route: '/goals',        iconColor: 'text-pink-500 dark:text-rose-400' },
  { id: 'bills',        label: 'Bills',        i18nKey: 'bills',        icon: 'receipt',          route: '/bills',        iconColor: 'text-red-400' },
  { id: 'reports',      label: 'Reports',      i18nKey: 'reports',      icon: 'bar-chart-3',      route: '/reports',      iconColor: 'text-sky-500 dark:text-cyan-400' },
  { id: 'insights',     label: 'Insights',     i18nKey: 'insights',     icon: 'sparkles',         route: '/insights',     iconColor: 'text-[#10B981] dark:text-[#34D399]' },
  { id: 'ai-assistant', label: 'AI Assistant', i18nKey: 'ai_assistant', icon: 'sparkles',         route: '/ai-assistant', iconColor: 'text-[#10B981] dark:text-[#34D399]' },
  { id: 'settings',     label: 'Settings',     i18nKey: 'settings',     icon: 'settings',         route: '/settings',     iconColor: 'text-teal-500 dark:text-emerald-300/80' },
];

export default function Sidebar({
  activeView,
  setActiveView,
  sidebarOpen,
  setSidebarOpen,
  user,
  onLogout,
  theme,
  setTheme
}) {
  const { t } = useI18n();
  const mainNavItems = NAV_ITEMS.slice(0, NAV_ITEMS.length - 1);
  const settingsItem = NAV_ITEMS[NAV_ITEMS.length - 1];
  const userInitial = (user && user.full_name && user.full_name[0]) ? user.full_name[0].toUpperCase() : 'U';
  const userName = (user && user.full_name) ? user.full_name : 'User';
  const userEmail = (user && user.email) ? user.email : '';

  return (
    <>
      {/* Sidebar overlay for mobile drawer */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/40 z-30 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Main Sidebar Aside */}
      <aside
        className={`mm-glossy-shell fixed inset-y-0 left-0 z-40 w-64 bg-[#fcf8ef]/90 dark:bg-[#0b1813]/92 border-r border-[#e4dac6] dark:border-emerald-500/20 transform transition-all duration-300 flex flex-col ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        } lg:translate-x-0 lg:static`}
      >
        {/* ── Brand Logo Header ────────────────────────────────────────── */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-[#e4dac6] dark:border-emerald-500/20 relative">
          <img
            src="/logo.png"
            alt="Money Manager AI"
            className="w-11 h-11 rounded-xl object-cover shadow-[0_0_22px_rgba(16,185,129,0.35)] ring-1 ring-emerald-400/50 dark:ring-amber-400/40 flex-shrink-0"
          />
          <div className="min-w-0">
            <h1 className="font-bold text-gray-800 dark:text-slate-100 text-sm leading-tight tracking-tight flex items-center gap-1">
              <span>Money Manager</span>
              <span className="text-[11px] font-extrabold text-emerald-600 dark:text-emerald-400">AI</span>
            </h1>
            <p className="text-[11px] text-amber-600 dark:text-amber-400/90 font-medium mt-0.5 truncate">Smart FinTech Tracker</p>
          </div>
        </div>

        {/* ── Core Navigation Links ────────────────────────────────────── */}
        <nav className="flex-1 px-3 pt-4 pb-2 space-y-1 overflow-y-auto">
          {mainNavItems.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveView(item.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 group relative outline-none focus:outline-none ${
                  active
                    ? 'text-emerald-800 dark:text-emerald-200 font-semibold'
                    : 'text-[#4e6057] dark:text-emerald-100/70 hover:bg-[#efe8d8]/75 dark:hover:bg-emerald-950/45 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bg"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    className="absolute inset-0 rounded-xl bg-gradient-to-r from-emerald-500/18 via-teal-400/10 to-white/70 dark:from-emerald-500/24 dark:via-cyan-500/12 dark:to-emerald-950/20 border border-emerald-500/40 dark:border-emerald-400/45 shadow-[0_6px_18px_-4px_rgba(16,185,129,0.28),inset_0_1px_0_rgba(255,255,255,0.8)] dark:shadow-[0_0_24px_-4px_rgba(16,185,129,0.34),inset_0_1px_0_rgba(255,255,255,0.16)]"
                  />
                )}
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bar"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="absolute left-1.5 top-2 bottom-2 w-1 bg-gradient-to-b from-emerald-400 via-teal-400 to-cyan-400 rounded-full shadow-[0_0_10px_rgba(52,211,153,0.9)] z-10"
                  />
                )}
                {active && (
                  <motion.span
                    layoutId="sidebar-active-dot"
                    transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-300 shadow-[0_0_10px_#34d399] z-10"
                  />
                )}
                {(() => {
                  const IconComp = SIDEBAR_ICON_MAP[item.id];
                  if (!IconComp) {
                    return <AppIcon name={item.icon} size={19} className="relative z-10" />;
                  }
                  return (
                    <NavIconTile
                      active={active}
                      className={`relative z-10 !h-8 !w-8 !rounded-lg shrink-0 ${
                        active
                          ? '!bg-[#10B981]/[0.12] !border-[#10B981]/40 text-emerald-700 dark:text-[#DCE7E2]'
                          : 'bg-[#f4eee0]/80 border-[#e0d4be] dark:bg-[#121A17] dark:border-[#1F2D27] text-slate-600 dark:text-[#DCE7E2]'
                      }`}
                    >
                      <IconComp
                        size={18}
                        strokeWidth={1.75}
                        primaryColor="currentColor"
                        accentColor="#10B981"
                      />
                    </NavIconTile>
                  );
                })()}
                <span className="relative z-10 truncate">{t(item.i18nKey) || item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* ── Bottom Section: Mobile Theme Switcher, Settings, Logout & User Profile ─ */}
        <div className="px-3 pb-4 pt-2 border-t border-[#e4dac6] dark:border-emerald-500/20 space-y-0.5">
          {/* Mobile Drawer Theme Toggle (hidden on md+ where it lives in top header) */}
          {setTheme && (
            <div className="md:hidden px-2 py-2 mb-1">
              <p className="text-[11px] font-semibold text-gray-400 dark:text-slate-500 uppercase tracking-wider mb-1.5 px-1">
                Appearance
              </p>
              <div className="grid grid-cols-3 gap-1 bg-[#efe8d8] dark:bg-[#0d1c15] p-1 rounded-xl border border-[#e0d4be] dark:border-emerald-800/45 shadow-inner">
                {[
                  { id: 'light',  icon: 'sun',     label: 'Light'  },
                  { id: 'dark',   icon: 'moon',    label: 'Dark'   },
                  { id: 'system', icon: 'monitor', label: 'System' },
                ].map(({ id, icon, label }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTheme(id)}
                    className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-xs font-medium transition-all duration-150 outline-none focus:outline-none ${
                      theme === id
                        ? 'bg-gradient-to-b from-white to-[#faf4e7] dark:from-[#1d3e2f] dark:to-[#13281e] text-emerald-700 dark:text-emerald-300 shadow-[0_2px_8px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.9)] dark:shadow-[0_0_12px_-2px_rgba(16,185,129,0.4),inset_0_1px_0_rgba(255,255,255,0.16)] border border-[#e3d7c0] dark:border-emerald-400/35'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    <AppIcon name={icon} size={14} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Hidden Admin Panel Link (strictly rendered only when user.is_admin === true) */}
          {user?.is_admin === true && (() => {
            const active = activeView === 'admin-panel';
            return (
              <button
                type="button"
                onClick={() => {
                  setActiveView('admin-panel');
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 group relative outline-none focus:outline-none ${
                  active
                    ? 'text-emerald-800 dark:text-emerald-200 font-semibold'
                    : 'text-[#4e6057] dark:text-emerald-100/70 hover:bg-[#efe8d8]/75 dark:hover:bg-emerald-950/45 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bg"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    className="absolute inset-0 rounded-xl bg-gradient-to-r from-emerald-500/18 via-teal-400/10 to-white/70 dark:from-emerald-500/24 dark:via-cyan-500/12 dark:to-emerald-950/20 border border-emerald-500/40 dark:border-emerald-400/45"
                  />
                )}
                <NavIconTile
                  active={active}
                  className={`relative z-10 !h-8 !w-8 !rounded-lg shrink-0 ${
                    active
                      ? '!bg-[#10B981]/12 !border-[#10B981]/40 text-emerald-700 dark:text-[#10B981]'
                      : 'bg-[#f4eee0]/80 border-[#e0d4be] dark:bg-[#121A17] dark:border-[#1F2D27] text-emerald-600 dark:text-[#10B981]'
                  }`}
                >
                  <ShieldCheck size={18} strokeWidth={1.75} />
                </NavIconTile>
                <span className="relative z-10 truncate">{t('admin_panel') || 'Admin Panel'}</span>
              </button>
            );
          })()}

          {/* Settings Nav Item */}
          {(() => {
            const active = activeView === settingsItem.id;
            return (
              <button
                key={settingsItem.id}
                onClick={() => {
                  setActiveView(settingsItem.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 group relative outline-none focus:outline-none ${
                  active
                    ? 'text-emerald-800 dark:text-emerald-200 font-semibold'
                    : 'text-[#4e6057] dark:text-emerald-100/70 hover:bg-[#efe8d8]/75 dark:hover:bg-emerald-950/45 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bg"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    className="absolute inset-0 rounded-xl bg-gradient-to-r from-emerald-500/18 via-teal-400/10 to-white/70 dark:from-emerald-500/24 dark:via-cyan-500/12 dark:to-emerald-950/20 border border-emerald-500/40 dark:border-emerald-400/45 shadow-[0_6px_18px_-4px_rgba(16,185,129,0.28),inset_0_1px_0_rgba(255,255,255,0.8)] dark:shadow-[0_0_24px_-4px_rgba(16,185,129,0.34),inset_0_1px_0_rgba(255,255,255,0.16)]"
                  />
                )}
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bar"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="absolute left-1.5 top-2 bottom-2 w-1 bg-gradient-to-b from-emerald-400 via-teal-400 to-cyan-400 rounded-full shadow-[0_0_10px_rgba(52,211,153,0.9)] z-10"
                  />
                )}
                {active && (
                  <motion.span
                    layoutId="sidebar-active-dot"
                    transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-300 shadow-[0_0_10px_#34d399] z-10"
                  />
                )}
                <NavIconTile
                  active={active}
                  className={`relative z-10 !h-8 !w-8 !rounded-lg shrink-0 ${
                    active
                      ? '!bg-[#10B981]/12 !border-[#10B981]/40 text-emerald-700 dark:text-[#DCE7E2]'
                      : 'bg-[#f4eee0]/80 border-[#e0d4be] dark:bg-[#121A17] dark:border-[#1F2D27] text-slate-600 dark:text-[#DCE7E2]'
                  }`}
                >
                  <SettingsIcon
                    size={18}
                    strokeWidth={1.75}
                    primaryColor="currentColor"
                    accentColor="#10B981"
                  />
                </NavIconTile>
                <span className="relative z-10">{t(settingsItem.i18nKey) || settingsItem.label}</span>
              </button>
            );
          })()}

          {/* Logout Button */}
          <button
            onClick={onLogout}
            className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-red-500 dark:text-rose-400 hover:bg-red-50 dark:hover:bg-rose-950/40 transition-colors"
          >
            <AppIcon name="log-out" size={18} />
            <span>{t('logout')}</span>
          </button>

          {/* User Profile Card */}
          <div className="flex items-center gap-3 px-3 pt-2 mt-1 border-t border-gray-100 dark:border-slate-800">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-emerald-600 via-teal-500 to-amber-400 flex items-center justify-center flex-shrink-0 shadow-xs">
              <span className="text-white text-xs font-bold">
                {userInitial}
              </span>
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-gray-800 dark:text-slate-200 truncate">
                {userName}
              </p>
              <p className="text-[11px] text-gray-400 dark:text-slate-500 truncate">{userEmail}</p>
            </div>
          </div>

          {/* Dynamic Version & Live Status Badge */}
          <div className="mt-2 pt-2 border-t border-gray-100 dark:border-slate-800 px-3 flex items-center justify-between text-xs text-gray-400 dark:text-slate-500 font-mono">
            <div className="flex items-center gap-1.5">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
              </span>
              <span>v1.2.9</span>
              <span className="text-gray-300 dark:text-slate-600">•</span>
              <span className="text-emerald-600 dark:text-emerald-400 font-medium font-sans">Stable</span>
            </div>
            {typeof __BUILD_DATE__ !== 'undefined' && (
              <span className="text-[10px] text-gray-400 dark:text-slate-500">{__BUILD_DATE__}</span>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}
