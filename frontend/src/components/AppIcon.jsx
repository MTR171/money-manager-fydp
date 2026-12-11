import React from 'react';
import { Icon } from '@iconify/react';
import { SOLAR_ALIAS_MAP, ensureSolarIconsRegistered } from '../icons/solarIcons';

ensureSolarIconsRegistered();

/**
 * Renders a crisp offline-bundled Solar Bold Duotone icon.
 * Accepts either semantic aliases (e.g. 'wallet', 'layout-dashboard') or full 'solar:...' IDs.
 */
export function AppIcon({
  name,
  size = 18,
  className = '',
  style,
  ...rest
}) {
  if (!name) return null;
  const resolved = name.startsWith('solar:')
    ? name
    : `solar:${SOLAR_ALIAS_MAP[name] || name}`;

  return (
    <Icon
      icon={resolved}
      width={size}
      height={size}
      className={`inline-block shrink-0 align-middle ${className}`}
      style={style}
      {...rest}
    />
  );
}

const BADGE_TONES = {
  emerald: {
    wrap: 'bg-gradient-to-br from-emerald-500/20 to-teal-500/10 dark:from-emerald-400/20 dark:to-teal-500/15 border-emerald-400/35 text-emerald-600 dark:text-emerald-300 shadow-[0_0_18px_-4px_rgba(16,185,129,0.45)]',
  },
  cyan: {
    wrap: 'bg-gradient-to-br from-cyan-500/20 to-emerald-500/10 dark:from-cyan-400/20 dark:to-emerald-500/15 border-cyan-400/40 text-cyan-600 dark:text-cyan-300 shadow-[0_0_18px_-4px_rgba(34,211,238,0.45)]',
  },
  amber: {
    wrap: 'bg-gradient-to-br from-amber-500/20 to-orange-500/10 dark:from-amber-400/20 dark:to-orange-500/15 border-amber-400/40 text-amber-600 dark:text-amber-300 shadow-[0_0_18px_-4px_rgba(245,190,65,0.48)]',
  },
  violet: {
    wrap: 'bg-gradient-to-br from-violet-500/20 to-purple-500/10 dark:from-violet-400/20 dark:to-purple-500/15 border-violet-400/40 text-violet-600 dark:text-violet-300 shadow-[0_0_18px_-4px_rgba(167,139,250,0.45)]',
  },
  rose: {
    wrap: 'bg-gradient-to-br from-rose-500/20 to-pink-500/10 dark:from-rose-400/20 dark:to-pink-500/15 border-rose-400/40 text-rose-600 dark:text-rose-300 shadow-[0_0_18px_-4px_rgba(244,63,94,0.45)]',
  },
};

const BADGE_SIZES = {
  sm: { box: 'w-8 h-8 rounded-lg', icon: 17 },
  md: { box: 'w-10 h-10 rounded-xl', icon: 21 },
  lg: { box: 'w-12 h-12 rounded-2xl', icon: 24 },
};

export function NeonIconBadge({
  name,
  tone = 'emerald',
  size = 'md',
  className = '',
  iconClassName = '',
  style,
}) {
  const t = BADGE_TONES[tone] || BADGE_TONES.emerald;
  const s = BADGE_SIZES[size] || BADGE_SIZES.md;

  return (
    <div
      className={`inline-flex items-center justify-center shrink-0 border backdrop-blur-sm transition-transform duration-200 ${s.box} ${t.wrap} ${className}`}
      style={style}
    >
      <AppIcon name={name} size={s.icon} className={iconClassName} />
    </div>
  );
}

/**
 * Resolves crisp Solar Bold Duotone icons for FinTech wallet types.
 */
export function resolveWalletIcon(type = '') {
  const key = String(type || '').toLowerCase();
  if (key.includes('bkash') || key.includes('nagad') || key.includes('rocket') || key.includes('upay')) {
    return 'smartphone';
  }
  if (key.includes('bank') || key.includes('card')) {
    return 'bank';
  }
  if (key.includes('cash')) {
    return 'wad-of-money';
  }
  return 'wallet';
}

/**
 * Resolves crisp Solar Bold Duotone icons for financial goals (no generic emoji fallback).
 */
export function resolveGoalIcon(title = '', rawIcon = '') {
  const text = `${title} ${rawIcon}`.toLowerCase();
  if (text.includes('emergency') || text.includes('fund') || text.includes('shield') || rawIcon === '🏥' || rawIcon === '🏦') {
    return 'shield-check';
  }
  if (text.includes('mac') || text.includes('laptop') || text.includes('pc') || text.includes('phone') || rawIcon === '💻' || rawIcon === '📱') {
    return 'monitor';
  }
  if (text.includes('eid') || text.includes('trip') || text.includes('travel') || text.includes('vacation') || rawIcon === '✈️' || rawIcon === '🏡') {
    return 'crown';
  }
  if (text.includes('car') || text.includes('edu') || rawIcon === '🎓') {
    return 'sparkles';
  }
  return 'target';
}

export default AppIcon;
