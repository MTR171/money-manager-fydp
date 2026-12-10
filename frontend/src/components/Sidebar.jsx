import React from 'react';
import { motion } from 'framer-motion';
import {
  LayoutDashboard,
  List,
  Wallet,
  Target,
  Receipt,
  BarChart3,
  Settings,
  LogOut,
  Sun,
  Moon,
  Monitor,
  HandCoins,
  PiggyBank,
  Sparkles
} from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

export const NAV_ITEMS = [
  { id: 'dashboard',    label: 'Dashboard',    i18nKey: 'dashboard',    icon: LayoutDashboard, route: '/dashboard',    iconColor: 'text-emerald-500' },
  { id: 'transactions', label: 'Transactions', i18nKey: 'transactions', icon: List,            route: '/transactions', iconColor: 'text-cyan-500' },
  { id: 'wallets',      label: 'Wallets',      i18nKey: 'wallets',      icon: Wallet,          route: '/wallets',      iconColor: 'text-amber-500' },
  { id: 'loans',        label: 'পাওনা-দেনা',   i18nKey: 'loans',        icon: HandCoins,       route: '/loans',        iconColor: 'text-orange-500' },
  { id: 'budgets',      label: 'Budgets',      i18nKey: 'budgets',      icon: PiggyBank,       route: '/budgets',      iconColor: 'text-violet-500' },
  { id: 'goals',        label: 'Goals',        i18nKey: 'goals',        icon: Target,          route: '/goals',        iconColor: 'text-pink-500' },
  { id: 'bills',        label: 'Bills',        i18nKey: 'bills',        icon: Receipt,         route: '/bills',        iconColor: 'text-red-400' },
  { id: 'reports',      label: 'Reports',      i18nKey: 'reports',      icon: BarChart3,       route: '/reports',      iconColor: 'text-sky-500' },
  { id: 'ai-assistant', label: 'AI Assistant', i18nKey: 'ai_assistant', icon: Sparkles,        route: '/ai-assistant', iconColor: 'text-amber-400' },
  { id: 'settings',     label: 'Settings',     i18nKey: 'settings',     icon: Settings,        route: '/settings',     iconColor: 'text-teal-500' },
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
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-white dark:bg-slate-900 border-r border-gray-100 dark:border-slate-800 transform transition-all duration-300 flex flex-col ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        } lg:translate-x-0 lg:static`}
      >
        {/* ── Brand Logo Header ────────────────────────────────────────── */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-100 dark:border-slate-800 relative">
          <img
            src="/logo.png"
            alt="Money Manager AI"
            className="w-11 h-11 rounded-xl object-cover shadow-[0_0_20px_rgba(16,185,129,0.3)] ring-1 ring-emerald-400/50 dark:ring-amber-400/40 flex-shrink-0"
          />
          <div className="min-w-0">
            <h1 className="font-bold text-gray-800 dark:text-slate-100 text-sm leading-tight tracking-tight flex items-center gap-1">
              <span>Money Manager</span>
              <span className="text-[11px] font-extrabold text-emerald-600 dark:text-emerald-400">AI</span>
            </h1>
            <p className="text-[11px] text-amber-600 dark:text-amber-400/90 font-medium mt-0.5 truncate">Smart FinTech Tracker</p>
          </div>
        </div>

        {/* ── Core Navigation Links (Items 1 - 6) ───────────────────────── */}
        <nav className="flex-1 px-3 pt-4 pb-2 space-y-0.5 overflow-y-auto">
          {mainNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveView(item.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors duration-150 group relative ${
                  active
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-gray-500 dark:text-slate-400 hover:bg-gray-50 dark:hover:bg-slate-800/70 hover:text-gray-800 dark:hover:text-slate-100'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bg"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    className="absolute inset-0 rounded-xl bg-gradient-to-r from-emerald-500/15 via-cyan-500/10 to-transparent dark:from-emerald-500/20 dark:via-cyan-500/10 dark:to-transparent border border-emerald-400/45 shadow-[0_0_22px_rgba(16,185,129,0.24)]"
                  />
                )}
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bar"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-gradient-to-b from-emerald-400 via-cyan-400 to-amber-400 rounded-r-full shadow-[0_0_10px_#34d399] z-10"
                  />
                )}
                {active && (
                  <motion.span
                    layoutId="sidebar-active-dot"
                    transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_10px_#34d399] z-10"
                  />
                )}
                <Icon
                  size={17}
                  className={`relative z-10 ${
                    active
                      ? `${item.iconColor} dark:text-emerald-400`
                      : `${item.iconColor} opacity-75 group-hover:opacity-100 transition-opacity`
                  }`}
                />
                <span className="relative z-10">{t(item.i18nKey) || item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* ── Bottom Section: Mobile Theme Switcher, Settings, Logout & User Profile ─ */}
        <div className="px-3 pb-4 pt-2 border-t border-gray-100 dark:border-slate-800 space-y-0.5">
          {/* Mobile Drawer Theme Toggle (hidden on md+ where it lives in top header) */}
          {setTheme && (
            <div className="md:hidden px-2 py-2 mb-1">
              <p className="text-[11px] font-semibold text-gray-400 dark:text-slate-500 uppercase tracking-wider mb-1.5 px-1">
                Appearance
              </p>
              <div className="grid grid-cols-3 gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
                {[
                  { id: 'light',  icon: Sun,     label: 'Light'  },
                  { id: 'dark',   icon: Moon,    label: 'Dark'   },
                  { id: 'system', icon: Monitor, label: 'System' },
                ].map(({ id, icon: Icon, label }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTheme(id)}
                    className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-xs font-medium transition-all duration-150 ${
                      theme === id
                        ? 'bg-white dark:bg-[#1a3428] text-emerald-600 dark:text-emerald-300 shadow-xs ring-1 ring-emerald-500/20'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    <Icon size={13} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Settings Nav Item */}
          {(() => {
            const Icon = settingsItem.icon;
            const active = activeView === settingsItem.id;
            return (
              <button
                key={settingsItem.id}
                onClick={() => {
                  setActiveView(settingsItem.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors duration-150 group relative ${
                  active
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-gray-500 dark:text-slate-400 hover:bg-gray-50 dark:hover:bg-slate-800/70 hover:text-gray-800 dark:hover:text-slate-100'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bg"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    className="absolute inset-0 rounded-xl bg-gradient-to-r from-emerald-500/15 via-cyan-500/10 to-transparent dark:from-emerald-500/20 dark:via-cyan-500/10 dark:to-transparent border border-emerald-400/45 shadow-[0_0_22px_rgba(16,185,129,0.24)]"
                  />
                )}
                {active && (
                  <motion.span
                    layoutId="sidebar-active-bar"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-gradient-to-b from-emerald-400 via-cyan-400 to-amber-400 rounded-r-full shadow-[0_0_10px_#34d399] z-10"
                  />
                )}
                {active && (
                  <motion.span
                    layoutId="sidebar-active-dot"
                    transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_10px_#34d399] z-10"
                  />
                )}
                <Icon
                  size={17}
                  className={`relative z-10 ${
                    active
                      ? `${settingsItem.iconColor} dark:text-emerald-400`
                      : `${settingsItem.iconColor} opacity-75 group-hover:opacity-100 transition-opacity`
                  }`}
                />
                <span className="relative z-10">{t(settingsItem.i18nKey) || settingsItem.label}</span>
              </button>
            );
          })()}

          {/* Logout Button */}
          <button
            onClick={onLogout}
            className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-red-500 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
          >
            <LogOut size={17} />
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
