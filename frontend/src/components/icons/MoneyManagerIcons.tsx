import React from 'react';

export interface MoneyIconProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
  primaryColor?: string;
  accentColor?: string;
}

export const ICON_TOKENS = {
  bgCanvas: '#0B0F0E',
  bgTile: '#121A17',
  divider: '#18221E',
  borderTile: '#1F2D27',
  primary: '#DCE7E2',
  emerald: '#10B981',
  teal: '#14B8A6',
  coral: '#F97316',
  rose: '#F43F5E',
} as const;

export type KpiVariant = 'balance' | 'income' | 'expenses' | 'savings';

const KPI_BADGE_STYLES: Record<KpiVariant, string> = {
  balance: 'bg-[#14B8A6]/10 border-[#14B8A6]/35',
  income: 'bg-[#10B981]/10 border-[#10B981]/35',
  expenses: 'bg-[#F97316]/10 border-[#F97316]/35',
  savings: 'bg-[#F43F5E]/10 border-[#F43F5E]/35',
};

export function NavIconTile({
  children,
  active = false,
  className = '',
}: {
  children: React.ReactNode;
  active?: boolean;
  className?: string;
}) {
  return (
    <span
      className={[
        'inline-flex h-10 w-10 items-center justify-center rounded-xl border transition-colors',
        active
          ? 'bg-[#10B981]/[0.12] border-[#10B981]/40'
          : 'bg-[#121A17] border-[#1F2D27]',
        className,
      ].join(' ')}
    >
      {children}
    </span>
  );
}

export function KpiIconBadge({
  variant,
  children,
  className = '',
}: {
  variant: KpiVariant;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={[
        'inline-flex h-11 w-11 items-center justify-center rounded-xl border',
        KPI_BADGE_STYLES[variant],
        className,
      ].join(' ')}
    >
      {children}
    </span>
  );
}

/* ---------------- Navigation & Tools (10) ---------------- */

export function DashboardIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.75" stroke={accentColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.18" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.75" stroke={primaryColor} strokeWidth={strokeWidth} />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.75" stroke={primaryColor} strokeWidth={strokeWidth} />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.75" stroke={primaryColor} strokeWidth={strokeWidth} />
    </svg>
  );
}

export function TransactionsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M5 8.5H19" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M15.25 4.75L19 8.5L15.25 12.25" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M19 15.5H5" stroke={accentColor} strokeWidth={strokeWidth} />
      <path d="M8.75 11.75L5 15.5L8.75 19.25" stroke={accentColor} strokeWidth={strokeWidth} />
    </svg>
  );
}

export function WalletsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M4 8V6.75C4 5.51 5.01 4.5 6.25 4.5H16.5C17.33 4.5 18 5.17 18 6V7.5" stroke={primaryColor} strokeWidth={strokeWidth} />
      <rect x="3.5" y="7.5" width="16.75" height="12" rx="2.5" stroke={primaryColor} strokeWidth={strokeWidth} fill={primaryColor} fillOpacity="0.05" />
      <path d="M15 11.25H20.75V15.75H15C13.76 15.75 12.75 14.74 12.75 13.5C12.75 12.26 13.76 11.25 15 11.25Z" stroke={primaryColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.16" />
      <circle cx="15.35" cy="13.5" r="1.05" fill={accentColor} />
    </svg>
  );
}

export function LoansIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M5.5 8.5C6.8 5.55 9.65 3.5 12.9 3.5C15.65 3.5 18.08 4.92 19.45 7.05" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M19.85 4L19.65 7.4L16.3 6.95" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M18.5 15.5C17.2 18.45 14.35 20.5 11.1 20.5C8.35 20.5 5.92 19.08 4.55 16.95" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M4.15 20L4.35 16.6L7.7 17.05" stroke={primaryColor} strokeWidth={strokeWidth} />
      <circle cx="12" cy="12" r="3.4" stroke={accentColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.16" />
    </svg>
  );
}

export function BudgetsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M13.5 3.65A8.5 8.5 0 0 1 20.35 10.5H16.6A4.75 4.75 0 0 0 13.5 7.4V3.65Z" stroke={accentColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.22" />
      <path d="M20.35 13.5A8.5 8.5 0 0 1 13.5 20.35V16.6A4.75 4.75 0 0 0 16.6 13.5H20.35Z" stroke={accentColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.14" />
      <path d="M10.5 20.35A8.5 8.5 0 0 1 10.5 3.65V7.4A4.75 4.75 0 0 0 10.5 16.6V20.35Z" stroke={primaryColor} strokeWidth={strokeWidth} fill={primaryColor} fillOpacity="0.06" />
    </svg>
  );
}

export function GoalsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M19.85 10.25A8.25 8.25 0 1 1 13.75 4.15" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M16.45 10.95A4.75 4.75 0 1 1 13.05 7.55" stroke={primaryColor} strokeWidth={strokeWidth} />
      <circle cx="12" cy="12" r="1.5" stroke={accentColor} strokeWidth={1.6} fill={accentColor} fillOpacity="0.28" />
      <path d="M12.75 11.25L20 4" stroke={accentColor} strokeWidth={strokeWidth} />
      <path d="M17.25 4.25L17.45 6.55L19.75 6.75" stroke={accentColor} strokeWidth={1.6} />
    </svg>
  );
}

export function BillsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M5.5 4.75C5.5 4.06 6.06 3.5 6.75 3.5H17.25C17.94 3.5 18.5 4.06 18.5 4.75V20L15.9 18.25L13.3 20L10.7 18.25L8.1 20L5.5 18.25V4.75Z" stroke={primaryColor} strokeWidth={strokeWidth} fill={primaryColor} fillOpacity="0.05" />
      <path d="M8.75 8.25H15.25" stroke={accentColor} strokeWidth={strokeWidth} />
      <path d="M8.75 11.75H15.25" stroke={accentColor} strokeWidth={strokeWidth} />
      <path d="M8.75 15.25H12.5" stroke={primaryColor} strokeWidth={strokeWidth} />
    </svg>
  );
}

export function ReportsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="4" y="13" width="3.8" height="7.25" rx="1.15" stroke={primaryColor} strokeWidth={strokeWidth} fill={primaryColor} fillOpacity="0.06" />
      <rect x="10.1" y="9" width="3.8" height="11.25" rx="1.15" stroke={primaryColor} strokeWidth={strokeWidth} fill={primaryColor} fillOpacity="0.06" />
      <rect x="16.2" y="4.25" width="3.8" height="16" rx="1.15" stroke={accentColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.22" />
    </svg>
  );
}

export function AiAssistantIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M10.5 4.25L12.15 9.1L17 10.75L12.15 12.4L10.5 17.25L8.85 12.4L4 10.75L8.85 9.1L10.5 4.25Z" stroke={primaryColor} strokeWidth={strokeWidth} fill={primaryColor} fillOpacity="0.08" />
      <path d="M17.8 14.5L18.55 16.7L20.75 17.45L18.55 18.2L17.8 20.4L17.05 18.2L14.85 17.45L17.05 16.7L17.8 14.5Z" stroke={accentColor} strokeWidth={1.6} fill={accentColor} fillOpacity="0.25" />
    </svg>
  );
}

export function SettingsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M12.22 2.75H11.78C10.97 2.75 10.31 3.36 10.22 4.16L10.1 5.15C9.55 5.34 9.03 5.62 8.55 5.96L7.63 5.56C6.9 5.25 6.04 5.51 5.63 6.2L5.41 6.58C5 7.28 5.18 8.18 5.81 8.69L6.59 9.3C6.53 9.61 6.5 9.93 6.5 10.25V13.75C6.5 14.07 6.53 14.39 6.59 14.7L5.81 15.31C5.18 15.82 5 16.72 5.41 17.42L5.63 17.8C6.04 18.49 6.9 18.75 7.63 18.44L8.55 18.04C9.03 18.38 9.55 18.66 10.1 18.85L10.22 19.84C10.31 20.64 10.97 21.25 11.78 21.25H12.22C13.03 21.25 13.69 20.64 13.78 19.84L13.9 18.85C14.45 18.66 14.97 18.38 15.45 18.04L16.37 18.44C17.1 18.75 17.96 18.49 18.37 17.8L18.59 17.42C19 16.72 18.82 15.82 18.19 15.31L17.41 14.7C17.47 14.39 17.5 14.07 17.5 13.75V10.25C17.5 9.93 17.47 9.61 17.41 9.3L18.19 8.69C18.82 8.18 19 7.28 18.59 6.58L18.37 6.2C17.96 5.51 17.1 5.25 16.37 5.56L15.45 5.96C14.97 5.62 14.45 5.34 13.9 5.15L13.78 4.16C13.69 3.36 13.03 2.75 12.22 2.75Z" stroke={primaryColor} strokeWidth={strokeWidth} fill={primaryColor} fillOpacity="0.05" />
      <circle cx="12" cy="12" r="3" stroke={accentColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.18" />
    </svg>
  );
}

/* ---------------- KPI Metrics (4) ---------------- */

export function KpiNetBalanceIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.teal,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M4.25 8V6.75C4.25 5.51 5.26 4.5 6.5 4.5H16.5C17.33 4.5 18 5.17 18 6V7.5" stroke={primaryColor} strokeWidth={strokeWidth} />
      <rect x="3.5" y="7.5" width="16.75" height="12" rx="2.5" stroke={primaryColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.14" />
      <path d="M15 11.25H20.75V15.75H15C13.76 15.75 12.75 14.74 12.75 13.5C12.75 12.26 13.76 11.25 15 11.25Z" stroke={accentColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.24" />
      <circle cx="15.35" cy="13.5" r="1" fill={primaryColor} />
    </svg>
  );
}

export function KpiIncomeIcon({
  size = 20,
  className = '',
  strokeWidth = 1.9,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M3.5 16.75L9.25 11L13 14.75L20 7.75" stroke={accentColor} strokeWidth={strokeWidth} />
      <path d="M14.75 7.75H20V13" stroke={accentColor} strokeWidth={strokeWidth} />
    </svg>
  );
}

export function KpiExpensesIcon({
  size = 20,
  className = '',
  strokeWidth = 1.9,
  accentColor = ICON_TOKENS.coral,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M3.5 7.75L9.25 13.5L13 9.75L20 16.75" stroke={accentColor} strokeWidth={strokeWidth} />
      <path d="M14.75 16.75H20V11.5" stroke={accentColor} strokeWidth={strokeWidth} />
    </svg>
  );
}

export function KpiSavingsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.rose,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="3.5" y="4" width="17" height="15" rx="2.5" stroke={primaryColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.14" />
      <rect x="6.25" y="6.75" width="11.5" height="9.5" rx="1.25" stroke={primaryColor} strokeWidth={1.4} strokeOpacity="0.8" />
      <circle cx="11.75" cy="11.5" r="2.25" stroke={accentColor} strokeWidth={1.65} fill={accentColor} fillOpacity="0.22" />
      <path d="M11.75 9.25V8.5M11.75 14.5V13.75M9.5 11.5H8.75M14.75 11.5H14" stroke={primaryColor} strokeWidth={1.35} />
      <path d="M6.75 19V20.5M17.25 19V20.5" stroke={primaryColor} strokeWidth={strokeWidth} />
    </svg>
  );
}

/* ---------------- Loans & Analytics (5) ---------------- */

export function LoanLentIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M10.5 5H6.5C5.12 5 4 6.12 4 7.5V17.5C4 18.88 5.12 20 6.5 20H16.5C17.88 20 19 18.88 19 17.5V13.5" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M11.25 12.75L20 4" stroke={accentColor} strokeWidth={1.85} />
      <path d="M14.25 4H20V9.75" stroke={accentColor} strokeWidth={1.85} />
    </svg>
  );
}

export function LoanBorrowedIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.rose,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M10.5 5H6.5C5.12 5 4 6.12 4 7.5V17.5C4 18.88 5.12 20 6.5 20H16.5C17.88 20 19 18.88 19 17.5V13.5" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M20 4L10.75 13.25" stroke={accentColor} strokeWidth={1.85} />
      <path d="M10.75 7.5V13.25H16.5" stroke={accentColor} strokeWidth={1.85} />
    </svg>
  );
}

export function NetPositionIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M12 4V19.75" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M7.5 19.75H16.5" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M5 7.5H19" stroke={accentColor} strokeWidth={strokeWidth} />
      <path d="M6.25 7.5L3.75 13.5H8.75L6.25 7.5Z" stroke={primaryColor} strokeWidth={1.6} fill={primaryColor} fillOpacity="0.06" />
      <path d="M17.75 7.5L15.25 13.5H20.25L17.75 7.5Z" stroke={primaryColor} strokeWidth={1.6} fill={primaryColor} fillOpacity="0.06" />
      <circle cx="12" cy="7.5" r="1.5" fill={accentColor} />
    </svg>
  );
}

export function BreakdownIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M10.75 5.25V13.25H18.75A8 8 0 1 1 10.75 5.25Z" stroke={primaryColor} strokeWidth={strokeWidth} fill={primaryColor} fillOpacity="0.05" />
      <path d="M13.5 3.25A7.5 7.5 0 0 1 20.75 10.5H13.5V3.25Z" stroke={accentColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.22" />
    </svg>
  );
}

export function WeeklyTrendIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M3.75 4.25V19.5H20.25" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M7.5 19.5V15.75M11.25 19.5V13.5M15 19.5V14.75M18.75 19.5V10.75" stroke={primaryColor} strokeWidth={strokeWidth} />
      <path d="M6.75 12.75L10.75 9.25L14.5 11.25L19.25 5.75" stroke={accentColor} strokeWidth={1.85} />
      <circle cx="19.25" cy="5.75" r="1.15" fill={accentColor} />
    </svg>
  );
}

export function InsightsIcon({
  size = 20,
  className = '',
  strokeWidth = 1.75,
  primaryColor = ICON_TOKENS.primary,
  accentColor = ICON_TOKENS.emerald,
}: MoneyIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M12 3.5C8.13 3.5 5 6.63 5 10.5C5 13.06 6.38 15.3 8.43 16.52V18.75C8.43 19.44 8.99 20 9.68 20H14.32C15.01 20 15.57 19.44 15.57 18.75V16.52C17.62 15.3 19 13.06 19 10.5C19 6.63 15.87 3.5 12 3.5Z" stroke={primaryColor} strokeWidth={strokeWidth} fill={accentColor} fillOpacity="0.1" />
      <path d="M9.25 12.25L11.25 10.25L13 11.75L15 8.75" stroke={accentColor} strokeWidth={strokeWidth} />
      <path d="M9.5 22H14.5" stroke={primaryColor} strokeWidth={strokeWidth} />
    </svg>
  );
}

export const ICON_REGISTRY = {
  dashboard: DashboardIcon,
  transactions: TransactionsIcon,
  wallets: WalletsIcon,
  loans: LoansIcon,
  budgets: BudgetsIcon,
  goals: GoalsIcon,
  bills: BillsIcon,
  reports: ReportsIcon,
  insights: InsightsIcon,
  aiAssistant: AiAssistantIcon,
  settings: SettingsIcon,
  kpiNetBalance: KpiNetBalanceIcon,
  kpiIncome: KpiIncomeIcon,
  kpiExpenses: KpiExpensesIcon,
  kpiSavings: KpiSavingsIcon,
  loanLent: LoanLentIcon,
  loanBorrowed: LoanBorrowedIcon,
  netPosition: NetPositionIcon,
  breakdown: BreakdownIcon,
  weeklyTrend: WeeklyTrendIcon,
} as const;
