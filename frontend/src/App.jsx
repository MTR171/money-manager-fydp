import React, { useState, useEffect, useCallback, Suspense, lazy } from 'react';
import { createPortal } from 'react-dom';
import { motion, MotionConfig } from 'framer-motion';
import { Drawer } from 'vaul';
import { Plus, Sparkles, X, Calendar, ChevronLeft, ChevronRight, SlidersHorizontal, ShieldCheck, Mail, KeyRound, CheckCircle2, AlertCircle, RotateCcw } from 'lucide-react';
import AppIcon from './components/AppIcon';
import {
  authAPI, adminAPI, transactionsAPI, analyticsAPI, insightsAPI, billsAPI, loansAPI, walletsAPI, goalsAPI, budgetsAPI, categoriesAPI, syncAPI,
  checkBackendHealth, updateCachedTransactions, updateCachedDashboard, clearUserHttpCaches, readCachedResponse, getCurrentUserEmail
} from './api/client';
import DashboardCards from './components/DashboardCards';
import ExpenseCharts from './components/ExpenseCharts';
import TransactionModal from './components/TransactionModal';
import ImportTransactionsModal from './components/ImportTransactionsModal';
import InstallBanner from './components/InstallBanner';
import GlobalAnnouncementBanner from './components/GlobalAnnouncementBanner';
import OfflineBar from './components/OfflineBar';
import Sidebar, { NAV_ITEMS } from './components/Sidebar';
import BottomNav from './components/BottomNav';
import { enqueue, getQueue, removeFromQueue, isEffectivelyOffline, isHardOffline, isManualOffline, setManualOffline } from './services/offlineSyncService';
import { reconcileWithServerVault, scheduleVaultSnapshot, patchLocalVault, purgeTransactionFromLocalVault, markVaultReset, readVaultSync, _isNonSeedTransactionList, _countNonSeedTxs } from './services/vaultService';
import { NotificationProvider, NotificationBell, ToastContainer } from './context/NotificationContext';
import VerifyEmailView from './components/VerifyEmailView';
import InteractiveShowcaseLanding from './components/InteractiveShowcaseLanding';
import { useI18n } from './i18n/I18nContext';

// ── Lazy-loaded heavy views (Code Splitting) ─────────────────────────────────
const GoalsView    = lazy(() => import('./components/GoalsView'));
const BudgetsView  = lazy(() => import('./components/BudgetsView'));
const BillsView    = lazy(() => import('./components/BillsView'));
const ReportsView  = lazy(() => import('./components/ReportsView'));
const InsightsView = lazy(() => import('./components/InsightsView'));
const SettingsView = lazy(() => import('./components/SettingsView'));
const WalletsView  = lazy(() => import('./components/WalletsView'));
const LoansView    = lazy(() => import('./components/LoansView'));
const AdminPanelView = lazy(() => import('./components/AdminPanelView'));
const AIChat       = lazy(() => import('./components/AIChat'));
const AIAssistantView = lazy(() =>
  import('./components/AIChat').then((mod) => ({ default: mod.AIAssistantView }))
);

const ViewFallback = () => (
  <div className="flex items-center justify-center h-64">
    <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
  </div>
);

// ── Password Validation Utilities ──────────────────────────────────────────────
export const PASSWORD_CRITERIA = [
  { id: 'length',  label: 'At least 8 characters',                    test: (pw) => (pw || '').length >= 8 },
  { id: 'upper',   label: 'At least 1 uppercase letter (A-Z)',        test: (pw) => /[A-Z]/.test(pw || '') },
  { id: 'lower',   label: 'At least 1 lowercase letter (a-z)',        test: (pw) => /[a-z]/.test(pw || '') },
  { id: 'number',  label: 'At least 1 number (0-9)',                 test: (pw) => /[0-9]/.test(pw || '') },
  { id: 'special', label: 'At least 1 special character (@$!%*?&#)', test: (pw) => /[@$!%*?&#]/.test(pw || '') },
];

export const checkPasswordValid = (pw) => {
  return PASSWORD_CRITERIA.every(criterion => criterion.test(pw || ''));
};

const PasswordCriteriaList = ({ password, label = 'Password Requirements' }) => {
  const metCount = PASSWORD_CRITERIA.filter(c => c.test(password || '')).length;
  const isAllValid = metCount === PASSWORD_CRITERIA.length;

  return (
    <div className="mt-2.5 p-3 bg-[#0B0F0E] border border-[#1F2D27] rounded-xl space-y-1.5 text-xs">
      <div className="flex items-center justify-between font-semibold text-[#DCE7E2] mb-1">
        <span>{label}:</span>
        <span className={`text-[11px] tabular-nums ${isAllValid ? 'text-[#10B981] font-bold' : 'text-[#8EA39A]'}`}>
          {metCount} / 5
        </span>
      </div>
      {PASSWORD_CRITERIA.map((criterion) => {
        const met = criterion.test(password || '');
        return (
          <div key={criterion.id} className="flex items-center gap-2">
            <span
              className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold transition-colors ${
                met ? 'bg-[#10B981] text-[#052016]' : 'bg-[#18221E] text-[#8EA39A]'
              }`}
            >
              {met ? '✓' : '•'}
            </span>
            <span className={`transition-colors ${met ? 'text-[#10B981] font-medium' : 'text-[#8EA39A]'}`}>
              {criterion.label}
            </span>
          </div>
        );
      })}
    </div>
  );
};

function normalizeBdPhoneInput(raw) {
  const bnMap = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };
  let cleaned = String(raw || '').replace(/[০-৯]/g, d => bnMap[d] || d).trim().replace(/[\s\-().]+/g, '');
  if (cleaned.startsWith('+880')) cleaned = '0' + cleaned.slice(4);
  else if (cleaned.startsWith('880') && cleaned.length === 13) cleaned = '0' + cleaned.slice(3);
  return cleaned;
}

function formatCountdown(seconds) {
  const s = Math.max(0, seconds);
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

// ── Forgot / Reset Password Modal (2-Step Email OTP) ──────────────────────────
const ForgotPasswordModal = ({ onClose }) => {
  const { t } = useI18n();
  const [step, setStep] = useState('request'); // 'request' | 'reset' | 'success'
  const [identifier, setIdentifier] = useState('');
  const [targetEmail, setTargetEmail] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [expiryLeft, setExpiryLeft] = useState(0);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  useEffect(() => {
    if (step !== 'reset' && cooldown <= 0 && expiryLeft <= 0) return undefined;
    const id = setInterval(() => {
      setCooldown((c) => (c > 0 ? c - 1 : 0));
      setExpiryLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [step, cooldown > 0, expiryLeft > 0]);

  const isPasswordValid = checkPasswordValid(newPassword);
  const passwordsMatch = confirm === newPassword;

  const handleRequestCode = async (e) => {
    e.preventDefault();
    setError('');
    setInfoMsg('');
    const clean = identifier.trim();
    if (!clean) {
      setError('Enter your registered email or BD phone number.');
      return;
    }
    setLoading(true);
    try {
      const res = await authAPI.forgotPassword({ identifier: clean });
      setTargetEmail(res.data?.email || clean);
      setMaskedEmail(res.data?.masked_email || res.data?.email || clean);
      setInfoMsg(res.data?.message || '');
      setCooldown(res.data?.cooldown_seconds || 60);
      setExpiryLeft(300);
      setStep('reset');
    } catch (err) {
      setError(err.response?.data?.detail || 'Could not send reset code. Please check your details.');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (!targetEmail || cooldown > 0) return;
    setResending(true);
    setError('');
    try {
      const res = await authAPI.resendOtp({ email: targetEmail, purpose: 'reset_password' });
      setInfoMsg(res.data?.message || 'A new code was sent.');
      setCooldown(res.data?.cooldown_seconds || 60);
      setExpiryLeft(300);
    } catch (err) {
      setError(err.response?.data?.detail || 'Could not resend code.');
    } finally {
      setResending(false);
    }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    setError('');
    if (otp.length !== 6) {
      setError('Enter the 6-digit verification code.');
      return;
    }
    if (!isPasswordValid) {
      setError('Password must meet all 5 security criteria.');
      return;
    }
    if (!passwordsMatch) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      await authAPI.resetPassword({
        email: targetEmail,
        otp,
        new_password: newPassword,
      });
      setStep('success');
    } catch (err) {
      setError(err.response?.data?.detail || 'Reset failed. Check the code and try again.');
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-sm rounded-2xl border border-[#1F2D27] bg-[#121A17] text-[#DCE7E2] shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#18221E] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl border border-[#10B981]/30 bg-[#10B981]/12 text-[#10B981] flex items-center justify-center shrink-0">
              <KeyRound size={17} strokeWidth={1.75} />
            </span>
            <div className="min-w-0">
              <p className="font-bold text-sm sm:text-base text-[#DCE7E2] truncate">
                {t('auth_reset_title') || 'Reset Password'}
              </p>
              <p className="text-[11px] text-[#8EA39A] leading-tight">
                {step === 'request'
                  ? (t('auth_reset_step1_sub') || 'Enter your email or BD phone to get a 6-digit reset code')
                  : step === 'reset'
                  ? (t('auth_reset_step2_sub') || 'Enter the 6-digit code and choose a new password')
                  : (t('auth_reset_done_title') || 'All done!')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-2 rounded-lg text-[#8EA39A] hover:text-[#DCE7E2] hover:bg-[#18221E] transition-colors shrink-0"
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>

        <div className="p-5 overflow-y-auto">
          {step === 'success' ? (
            <div className="text-center py-3 space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-[#10B981]/15 border border-[#10B981]/30 text-[#10B981] flex items-center justify-center mx-auto">
                <CheckCircle2 size={28} strokeWidth={1.75} />
              </div>
              <div>
                <h3 className="text-[#DCE7E2] font-bold text-lg">
                  {t('auth_reset_done_title') || 'Password Updated!'}
                </h3>
                <p className="text-[#8EA39A] text-sm mt-1">
                  {t('auth_reset_done_sub') || 'Your password has been reset. You can now sign in with your new password.'}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[44px] bg-[#10B981] hover:bg-[#34D399] text-[#052016] rounded-xl font-bold text-sm transition-colors"
              >
                {t('auth_back_to_signin') || 'Back to Sign In'}
              </button>
            </div>
          ) : step === 'request' ? (
            <form onSubmit={handleRequestCode} className="space-y-4">
              {error && (
                <div className="flex items-start gap-2 p-3 bg-[#F43F5E]/10 border border-[#F43F5E]/30 rounded-xl text-[#F43F5E] text-xs">
                  <AlertCircle size={15} strokeWidth={1.75} className="shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-[#8EA39A] mb-1.5">
                  {t('auth_email_or_phone') || 'Email or Phone Number'}
                </label>
                <input
                  type="text"
                  value={identifier}
                  onChange={(e) => { setIdentifier(e.target.value); setError(''); }}
                  placeholder={t('auth_email_or_phone_ph') || 'you@example.com or 017XXXXXXXX'}
                  required
                  autoComplete="username"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-[16px] text-[#DCE7E2] placeholder-[#8EA39A]/50 focus:outline-none focus:border-[#10B981]"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[44px] rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] font-bold text-sm transition-colors disabled:opacity-60"
              >
                {loading ? 'Sending…' : (t('auth_send_code') || 'Send Reset Code')}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="w-full py-2 text-xs font-semibold text-[#8EA39A] hover:text-[#DCE7E2]"
              >
                {t('cancel') || 'Cancel'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleReset} className="space-y-3.5">
              {infoMsg && (
                <div className="p-2.5 bg-[#10B981]/10 border border-[#10B981]/25 rounded-xl text-[#10B981] text-xs">
                  {infoMsg}
                </div>
              )}
              {error && (
                <div className="flex items-start gap-2 p-2.5 bg-[#F43F5E]/10 border border-[#F43F5E]/30 rounded-xl text-[#F43F5E] text-xs">
                  <AlertCircle size={15} strokeWidth={1.75} className="shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}
              <div className="text-xs text-[#8EA39A] flex items-center justify-between gap-2">
                <span className="truncate">{maskedEmail}</span>
                <span className={`tabular-nums font-semibold shrink-0 ${expiryLeft > 0 ? 'text-[#14B8A6]' : 'text-[#F43F5E]'}`}>
                  {expiryLeft > 0 ? formatCountdown(expiryLeft) : 'Expired'}
                </span>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#8EA39A] mb-1">6-Digit OTP</label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => { setOtp(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
                  placeholder={t('auth_otp_ph') || '000000'}
                  className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-center text-[20px] font-mono font-bold tracking-[0.35em] text-[#10B981] placeholder-[#8EA39A]/40 focus:outline-none focus:border-[#10B981]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#8EA39A] mb-1">
                  {t('auth_new_password') || 'New Password'}
                </label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => { setNewPassword(e.target.value); setError(''); }}
                  placeholder="••••••••"
                  required
                  autoComplete="new-password"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-[16px] text-[#DCE7E2] placeholder-[#8EA39A]/50 focus:outline-none focus:border-[#10B981]"
                />
                <PasswordCriteriaList password={newPassword} label={t('auth_pw_rules') || 'Password Requirements'} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#8EA39A] mb-1">
                  {t('auth_confirm_password') || 'Confirm New Password'}
                </label>
                <input
                  type="password"
                  value={confirm}
                  onChange={(e) => { setConfirm(e.target.value); setError(''); }}
                  placeholder="••••••••"
                  required
                  autoComplete="new-password"
                  className={`w-full min-h-[44px] px-3.5 rounded-xl border bg-[#0B0F0E] text-[16px] text-[#DCE7E2] placeholder-[#8EA39A]/50 focus:outline-none ${
                    confirm && !passwordsMatch ? 'border-[#F43F5E]' : 'border-[#1F2D27] focus:border-[#10B981]'
                  }`}
                />
              </div>
              <button
                type="submit"
                disabled={loading || otp.length !== 6 || !isPasswordValid || !passwordsMatch}
                className="w-full min-h-[44px] rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] font-bold text-sm transition-colors disabled:opacity-45"
              >
                {loading ? 'Resetting…' : (t('auth_reset_btn') || 'Reset Password')}
              </button>
              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  disabled={resending || cooldown > 0}
                  onClick={handleResend}
                  className="inline-flex items-center gap-1 font-semibold text-[#10B981] disabled:text-[#8EA39A]"
                >
                  <RotateCcw size={13} strokeWidth={1.75} />
                  {cooldown > 0
                    ? `${t('auth_resend_in') || 'Resend in'} ${cooldown}s`
                    : (t('auth_resend_code') || 'Resend Code')}
                </button>
                <button
                  type="button"
                  onClick={() => { setStep('request'); setError(''); }}
                  className="text-[#8EA39A] hover:text-[#DCE7E2]"
                >
                  {t('cancel') || 'Back'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

// ── Auth Page (Email + BD Phone + 6-Digit Email OTP) ──────────────────────────
const AuthPage = ({ onLogin, embedded = false }) => {
  const { t } = useI18n();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ identifier: '', email: '', phone: '', password: '', full_name: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showForgot, setShowForgot] = useState(false);

  // OTP Verification state (entered after signup OR unverified 403 login)
  const [otpStep, setOtpStep] = useState(null); // { email, message, emailSent, emailError }
  const [otpValue, setOtpValue] = useState('');
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpError, setOtpError] = useState('');
  const [resending, setResending] = useState(false);
  const [resendStatus, setResendStatus] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [expiryLeft, setExpiryLeft] = useState(0);

  useEffect(() => {
    if (!otpStep && cooldown <= 0 && expiryLeft <= 0) return undefined;
    const id = setInterval(() => {
      setCooldown((c) => (c > 0 ? c - 1 : 0));
      setExpiryLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [otpStep, cooldown > 0, expiryLeft > 0]);

  const handleChange = (e) => {
    setForm((prev) => ({ ...prev, [e.target.name]: e.target.value }));
    setError('');
  };

  const isPasswordValid = checkPasswordValid(form.password);

  const openOtpStep = (email, message, emailSent = true, emailError = null) => {
    setOtpStep({ email, message, emailSent, emailError });
    setOtpValue('');
    setOtpError('');
    setResendStatus('');
    setCooldown(60);
    setExpiryLeft(300);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (mode === 'register') {
      const normalizedPhone = normalizeBdPhoneInput(form.phone);
      if (!/^01[3-9]\d{8}$/.test(normalizedPhone)) {
        setError('Enter a valid Bangladeshi phone number (e.g. 017XXXXXXXX).');
        return;
      }
      if (!isPasswordValid) {
        setError('Password must meet all 5 requirements before creating an account.');
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await authAPI.login({
          identifier: form.identifier.trim(),
          email: form.identifier.trim(),
          password: form.password,
        });
        const { access_token, user } = res.data;
        localStorage.setItem('access_token', access_token);
        localStorage.setItem('user', JSON.stringify(user));
        onLogin(user);
      } else {
        const res = await authAPI.register({
          name: form.full_name.trim(),
          full_name: form.full_name.trim(),
          email: form.email.trim(),
          phone: normalizeBdPhoneInput(form.phone),
          password: form.password,
        });

        openOtpStep(
          res.data?.email || form.email.trim(),
          res.data?.message || 'Enter the 6-digit verification code sent to your email.',
          Boolean(res.data?.email_sent),
          res.data?.email_error || null
        );
      }
    } catch (err) {
      const status = err.response?.status;
      const data = err.response?.data;
      const detail = data?.detail;

      if (status === 403 && data?.requires_verification && data?.email) {
        openOtpStep(
          data.email,
          'Please verify your email to finish signing in. Enter your 6-digit code or tap Resend Code.',
          true,
          null
        );
        return;
      }
      setError(typeof detail === 'string' ? detail : `${mode === 'login' ? 'Login' : 'Registration'} failed. Please try again.`);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e?.preventDefault();
    if (!otpStep?.email || otpValue.length !== 6) return;
    setOtpLoading(true);
    setOtpError('');
    try {
      const res = await authAPI.verifyOtp({ email: otpStep.email, otp: otpValue });
      const { access_token, user } = res.data;
      localStorage.setItem('access_token', access_token);
      localStorage.setItem('user', JSON.stringify(user));
      onLogin(user);
    } catch (err) {
      const detail = err.response?.data?.detail;
      setOtpError(typeof detail === 'string' ? detail : 'Invalid or expired OTP. Please try again.');
    } finally {
      setOtpLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (!otpStep?.email || cooldown > 0) return;
    setResending(true);
    setOtpError('');
    setResendStatus('');
    try {
      const res = await authAPI.resendOtp({ email: otpStep.email, purpose: 'signup' });
      setResendStatus(res.data?.message || 'A new 6-digit code has been sent.');
      setCooldown(res.data?.cooldown_seconds || 60);
      setExpiryLeft(300);
    } catch (err) {
      const detail = err.response?.data?.detail;
      setOtpError(typeof detail === 'string' ? detail : 'Could not resend verification code.');
    } finally {
      setResending(false);
    }
  };

  const cardBlock = (
    <>
      <div className="w-full max-w-md">
        {!embedded && (
          <div className="text-center mb-8">
            <img
              src="/logo.png"
              alt="Money Manager AI"
              className="w-24 h-24 rounded-2xl object-cover mx-auto mb-3 shadow-2xl ring-2 ring-amber-400/45"
            />
            <h1 className="text-3xl font-bold text-[#DCE7E2]">Money Manager <span className="text-[#10B981]">AI</span></h1>
            <p className="text-[#8EA39A] mt-1 text-sm">Smart FinTech Tracker</p>
          </div>
        )}

        <div className="bg-[#121A17] border border-[#1F2D27] rounded-2xl shadow-2xl p-6 sm:p-7 text-[#DCE7E2]">
          {otpStep ? (
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div className="text-center space-y-2">
                <div className="w-14 h-14 bg-[#10B981]/15 border border-[#10B981]/35 text-[#10B981] rounded-2xl flex items-center justify-center mx-auto">
                  <Mail size={26} strokeWidth={1.75} />
                </div>
                <h2 className="text-xl font-bold text-[#DCE7E2]">
                  {t('auth_verify_title') || 'Verify Your Email'}
                </h2>
                <p className="text-xs sm:text-sm text-[#8EA39A] leading-relaxed">
                  {t('auth_verify_sub') || 'Enter the 6-digit code sent to'}{' '}
                  <span className="font-semibold text-[#DCE7E2] break-all">{otpStep.email}</span>
                </p>
                {otpStep.message && (
                  <p className={`text-[11px] px-3 py-2 rounded-lg border ${
                    otpStep.emailSent === false
                      ? 'bg-[#F97316]/10 border-[#F97316]/30 text-[#F97316]'
                      : 'bg-[#0B0F0E] border-[#18221E] text-[#8EA39A]'
                  }`}>
                    {otpStep.message}
                  </p>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-[#8EA39A]">
                    {expiryLeft > 0
                      ? (t('auth_code_expires') || 'Code expires in')
                      : (t('auth_code_expired') || 'Code expired — request a new one.')}
                  </span>
                  {expiryLeft > 0 && (
                    <span className="font-mono font-semibold tabular-nums text-[#14B8A6]">
                      {formatCountdown(expiryLeft)}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder={t('auth_otp_ph') || '000000'}
                  value={otpValue}
                  onChange={(e) => { setOtpValue(e.target.value.replace(/\D/g, '').slice(0, 6)); setOtpError(''); }}
                  className="w-full min-h-[52px] px-4 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-center text-[22px] font-mono font-bold tracking-[0.4em] text-[#10B981] placeholder-[#8EA39A]/40 focus:outline-none focus:border-[#10B981]"
                />
              </div>

              {otpError && (
                <div className="flex items-start gap-2 p-3 bg-[#F43F5E]/10 border border-[#F43F5E]/30 rounded-xl text-[#F43F5E] text-xs">
                  <AlertCircle size={15} strokeWidth={1.75} className="shrink-0 mt-0.5" />
                  <span>{otpError}</span>
                </div>
              )}

              {resendStatus && (
                <div className="p-3 bg-[#10B981]/10 border border-[#10B981]/30 rounded-xl text-[#10B981] text-xs text-center">
                  {resendStatus}
                </div>
              )}

              <button
                type="submit"
                disabled={otpLoading || otpValue.length !== 6}
                className="w-full min-h-[46px] rounded-xl font-bold text-sm bg-[#10B981] hover:bg-[#34D399] text-[#052016] transition-colors disabled:opacity-45"
              >
                {otpLoading ? (t('auth_verifying') || 'Verifying…') : (t('auth_verify_btn') || 'Verify & Continue')}
              </button>

              <div className="flex items-center justify-between pt-1 text-xs">
                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={resending || cooldown > 0}
                  className="inline-flex items-center gap-1.5 font-semibold text-[#10B981] disabled:text-[#8EA39A]"
                >
                  <RotateCcw size={13} strokeWidth={1.75} />
                  {resending
                    ? 'Sending…'
                    : cooldown > 0
                    ? `${t('auth_resend_in') || 'Resend in'} ${cooldown}s`
                    : (t('auth_resend_code') || 'Resend Code')}
                </button>
                <button
                  type="button"
                  onClick={() => { setOtpStep(null); setOtpValue(''); setOtpError(''); setMode('login'); setError(''); }}
                  className="text-[#8EA39A] hover:text-[#DCE7E2]"
                >
                  {t('auth_back_to_signin') || 'Back to Sign In'}
                </button>
              </div>
            </form>
          ) : (
            <>
              {/* Tab Toggle */}
              <div className="grid grid-cols-2 gap-1 bg-[#0B0F0E] border border-[#18221E] rounded-xl p-1 mb-5">
                {['login', 'register'].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setMode(m);
                      setError('');
                      setForm((prev) => ({ ...prev, password: '' }));
                    }}
                    className={`min-h-[40px] rounded-lg text-sm font-semibold transition-all ${
                      mode === m
                        ? 'bg-[#121A17] border border-[#1F2D27] text-[#10B981]'
                        : 'border border-transparent text-[#8EA39A] hover:text-[#DCE7E2]'
                    }`}
                  >
                    {m === 'login' ? (t('auth_sign_in') || 'Sign In') : (t('auth_sign_up') || 'Sign Up')}
                  </button>
                ))}
              </div>

              <form onSubmit={handleSubmit} className="space-y-3.5">
                {error && (
                  <div className="flex items-start gap-2 p-3 bg-[#F43F5E]/10 border border-[#F43F5E]/30 rounded-xl text-[#F43F5E] text-xs sm:text-sm">
                    <AlertCircle size={16} strokeWidth={1.75} className="shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                {mode === 'register' && (
                  <div>
                    <label className="block text-xs font-semibold text-[#8EA39A] mb-1.5">
                      {t('auth_full_name') || 'Full Name'}
                    </label>
                    <input
                      type="text"
                      name="full_name"
                      value={form.full_name}
                      onChange={handleChange}
                      placeholder="Tohidul Islam"
                      required
                      autoComplete="name"
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-[16px] text-[#DCE7E2] placeholder-[#8EA39A]/50 focus:outline-none focus:border-[#10B981]"
                    />
                  </div>
                )}

                {mode === 'login' ? (
                  <div>
                    <label className="block text-xs font-semibold text-[#8EA39A] mb-1.5">
                      {t('auth_email_or_phone') || 'Email or Phone Number'}
                    </label>
                    <input
                      type="text"
                      name="identifier"
                      value={form.identifier}
                      onChange={handleChange}
                      placeholder={t('auth_email_or_phone_ph') || 'you@example.com or 017XXXXXXXX'}
                      required
                      autoComplete="username"
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-[16px] text-[#DCE7E2] placeholder-[#8EA39A]/50 focus:outline-none focus:border-[#10B981]"
                    />
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-[#8EA39A] mb-1.5">
                        {t('auth_email') || 'Email'}
                      </label>
                      <input
                        type="email"
                        name="email"
                        value={form.email}
                        onChange={handleChange}
                        placeholder="you@example.com"
                        required
                        autoComplete="email"
                        className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-[16px] text-[#DCE7E2] placeholder-[#8EA39A]/50 focus:outline-none focus:border-[#10B981]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#8EA39A] mb-1.5">
                        {t('auth_bd_phone') || 'Phone Number (BD)'}
                      </label>
                      <input
                        type="tel"
                        inputMode="tel"
                        name="phone"
                        value={form.phone}
                        onChange={handleChange}
                        placeholder={t('auth_bd_phone_ph') || '017XXXXXXXX'}
                        required
                        autoComplete="tel"
                        className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-[16px] text-[#DCE7E2] placeholder-[#8EA39A]/50 focus:outline-none focus:border-[#10B981]"
                      />
                      <p className="text-[11px] text-[#8EA39A] mt-1">
                        {t('auth_bd_phone_hint') || 'Accepts 01XXXXXXXXX or +8801XXXXXXXXX'}
                      </p>
                    </div>
                  </>
                )}

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-[#8EA39A]">
                      {t('auth_password') || 'Password'}
                    </label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        onClick={() => setShowForgot(true)}
                        className="text-xs text-[#10B981] hover:text-[#34D399] font-semibold transition-colors"
                      >
                        {t('auth_forgot_password') || 'Forgot Password?'}
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    name="password"
                    value={form.password}
                    onChange={handleChange}
                    placeholder="••••••••"
                    required
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-[16px] text-[#DCE7E2] placeholder-[#8EA39A]/50 focus:outline-none focus:border-[#10B981]"
                  />

                  {mode === 'register' && (
                    <PasswordCriteriaList password={form.password} label={t('auth_pw_rules') || 'Password Requirements'} />
                  )}
                </div>

                <button
                  type="submit"
                  disabled={loading || (mode === 'register' && !isPasswordValid)}
                  className="w-full min-h-[46px] rounded-xl font-bold text-sm bg-[#10B981] hover:bg-[#34D399] text-[#052016] transition-colors disabled:opacity-45"
                >
                  {loading
                    ? 'Please wait…'
                    : mode === 'login'
                    ? (t('auth_sign_in') || 'Sign In')
                    : (t('auth_create_account') || 'Create Account')}
                </button>
              </form>
            </>
          )}
        </div>
      </div>

      {showForgot && <ForgotPasswordModal onClose={() => setShowForgot(false)} />}
    </>
  );

  if (embedded) return cardBlock;
  return (
    <div className="min-h-screen bg-[#0B0F0E] flex items-center justify-center p-4">
      {cardBlock}
    </div>
  );
};


// --- Profile Modal ---
const ProfileModal = ({ isOpen, onClose, user, onUpdate }) => {
  const [form, setForm] = useState({
    full_name: user?.full_name || '',
    monthly_income: user?.monthly_income || '',
    target_savings_goal: user?.target_savings_goal || '',
    currency: user?.currency || 'USD',
  });
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (user) setForm({ full_name: user.full_name || '', monthly_income: user.monthly_income || '', target_savings_goal: user.target_savings_goal || '', currency: user.currency || 'USD' });
  }, [user]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await authAPI.updateMe({
        full_name: form.full_name,
        monthly_income: parseFloat(form.monthly_income) || 0,
        target_savings_goal: parseFloat(form.target_savings_goal) || 0,
        currency: form.currency,
      });
      onUpdate(res.data);
      localStorage.setItem('user', JSON.stringify(res.data));
      setSaved(true);
      setTimeout(() => { setSaved(false); onClose(); }, 1200);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="mm-neon-card mm-neon-cyan bg-white dark:bg-[#102119] rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-md border border-slate-100 dark:border-emerald-500/30 overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="h-[3px] w-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 shadow-[0_0_12px_rgba(34,211,238,0.6)]" />
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-emerald-900/50">
          <h2 className="text-xl font-bold text-gray-800 dark:text-emerald-50">Profile & Settings</h2>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 dark:hover:bg-emerald-950/60 rounded-lg text-gray-500 dark:text-emerald-300">
            <AppIcon name="x" size={20} />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Full Name</label>
            <input type="text" value={form.full_name} onChange={e => setForm(p => ({ ...p, full_name: e.target.value }))} className="w-full px-4 py-2.5 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Monthly Income</label>
            <input type="number" value={form.monthly_income} onChange={e => setForm(p => ({ ...p, monthly_income: e.target.value }))} placeholder="e.g. 3000" className="w-full px-4 py-2.5 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Savings Goal</label>
            <input type="number" value={form.target_savings_goal} onChange={e => setForm(p => ({ ...p, target_savings_goal: e.target.value }))} placeholder="e.g. 600" className="w-full px-4 py-2.5 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Currency</label>
            <select value={form.currency} onChange={e => setForm(p => ({ ...p, currency: e.target.value }))} className="w-full px-4 py-2.5 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white">
              {['USD', 'EUR', 'GBP', 'BDT', 'PKR'].map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <button type="submit" disabled={loading} className={`w-full py-3 rounded-xl font-bold text-white transition-all ${
            saved ? 'bg-green-500' : loading ? 'bg-gray-400 cursor-not-allowed' : 'bg-emerald-600 hover:bg-emerald-700'
          }`}>
            {saved ? '✓ Saved!' : loading ? 'Saving...' : 'Save Settings'}
          </button>
        </form>
      </div>
    </div>
  );
};

// --- Edit Transaction Modal ---
const DEFAULT_CAT_NAMES = ['Food/Dining', 'Tea/Snacks', 'Housing/Rent', 'Transport', 'Entertainment', 'Utilities', 'Healthcare', 'Shopping', 'Education', 'Other'];

const getMergedCategories = () => {
  const cached = readCachedResponse({ url: '/api/categories' });
  const vault = readVaultSync(getCurrentUserEmail());
  const extra = [
    ...((cached?.categories || []).map(c => c.name)),
    ...((vault?.custom_categories || []).map(c => c.name)),
  ];
  return Array.from(new Set([...DEFAULT_CAT_NAMES, ...extra].filter(Boolean)));
};

let __mmModalLockCount = 0;
let __mmSavedBodyOverflow = '';

const useViewportModalLock = (isOpen, onEscape) => {
  useEffect(() => {
    if (!isOpen) return undefined;
    if (__mmModalLockCount === 0) {
      __mmSavedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    __mmModalLockCount += 1;

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && onEscape) onEscape();
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      __mmModalLockCount = Math.max(0, __mmModalLockCount - 1);
      if (__mmModalLockCount === 0) {
        document.body.style.overflow = __mmSavedBodyOverflow;
      }
    };
  }, [isOpen, onEscape]);
};

const EditTransactionModal = ({ isOpen, transaction, onClose, onSave, currency }) => {
  const [form, setForm] = useState({ amount: '', type: 'expense', category: 'Food/Dining', date: '', note: '' });
  const [categories, setCategories] = useState(DEFAULT_CAT_NAMES);
  const currencySymbol = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[currency] || '$';
  const active = Boolean(isOpen && transaction);

  useViewportModalLock(active, onClose);

  useEffect(() => {
    if (transaction) {
      setCategories(getMergedCategories());
      setForm({
        amount: transaction.amount,
        type: transaction.type,
        category: transaction.category,
        date: transaction.date ? transaction.date.slice(0, 10) : '',
        note: transaction.note || '',
      });
    }
  }, [transaction]);

  if (!active) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave(transaction.id, {
      amount: parseFloat(form.amount),
      type: form.type,
      category: form.category,
      date: new Date(form.date).toISOString(),
      note: form.note,
    });
  };

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 pointer-events-none"
        role="dialog"
        aria-modal="true"
        aria-label="Edit Transaction"
      >
        <div
          className="pointer-events-auto bg-white dark:bg-[#121A17] rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-md border border-slate-100 dark:border-[#1F2D27] overflow-hidden max-h-[90dvh] flex flex-col"
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 dark:border-[#1F2D27] flex-shrink-0">
            <h2 className="text-lg font-bold text-gray-800 dark:text-[#DCE7E2]">Edit Transaction</h2>
            <button type="button" onClick={onClose} aria-label="Close edit dialog" className="p-1.5 hover:bg-gray-100 dark:hover:bg-white/10 rounded-lg">
              <AppIcon name="x" size={18} className="text-gray-500 dark:text-[#DCE7E2]" />
            </button>
          </div>
          <form
            onSubmit={handleSubmit}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 pb-[calc(env(safe-area-inset-bottom,0px)+16px)] sm:pb-5 space-y-4"
          >
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
              <div className="min-w-0">
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5">Amount ({currencySymbol})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  inputMode="decimal"
                  required
                  value={form.amount}
                  onChange={e => setForm(p => ({ ...p, amount: e.target.value }))}
                  className="w-full min-w-0 h-[44px] px-3 py-2 border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-[#DCE7E2] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#10B981] text-[16px] sm:text-sm mm-tabular"
                />
              </div>
              <div className="min-w-0">
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5">Type</label>
                <select
                  value={form.type}
                  onChange={e => setForm(p => ({ ...p, type: e.target.value }))}
                  className="w-full min-w-0 h-[44px] px-3 py-2 border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-[#DCE7E2] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#10B981] text-[16px] sm:text-sm"
                >
                  <option value="expense">Expense</option>
                  <option value="income">Income</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
              <div className="min-w-0">
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5">Category</label>
                <select
                  value={form.category}
                  onChange={e => setForm(p => ({ ...p, category: e.target.value }))}
                  className="w-full min-w-0 h-[44px] px-3 py-2 border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-[#DCE7E2] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#10B981] text-[16px] sm:text-sm"
                >
                  {categories.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div className="min-w-0">
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5">Date</label>
                <input
                  type="date"
                  required
                  value={form.date}
                  onChange={e => setForm(p => ({ ...p, date: e.target.value }))}
                  className="w-full min-w-0 max-w-full h-[44px] px-3 py-2 border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-[#DCE7E2] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#10B981] text-[16px] sm:text-sm appearance-none"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1.5">Note (Optional)</label>
              <input
                type="text"
                value={form.note}
                onChange={e => setForm(p => ({ ...p, note: e.target.value }))}
                placeholder="Add a note..."
                className="w-full h-[44px] px-3 py-2 border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#18221E] text-gray-900 dark:text-[#DCE7E2] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#10B981] text-[16px] sm:text-sm"
              />
            </div>
            <div className="flex gap-3 pt-2">
              <button type="button" onClick={onClose} className="flex-1 py-2.5 border border-gray-200 dark:border-[#1F2D27] rounded-xl text-sm font-medium text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-white/5">
                Cancel
              </button>
              <button type="submit" className="flex-1 py-2.5 bg-[#10B981] hover:bg-[#34D399] text-[#052016] rounded-xl text-sm font-semibold transition-colors">
                Save Changes
              </button>
            </div>
          </form>
        </div>
      </div>
    </>,
    document.body
  );
};

// --- Transaction History ---
const TransactionHistory = ({ transactions, loading, onDelete, onEdit, onClassify, onImport, onClearAll, currency, initialFilter = null }) => {
  const [search, setSearch] = useState('');
  const [filterCat, setFilterCat] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterDateRange, setFilterDateRange] = useState('all');
  const [filterReviewOnly, setFilterReviewOnly] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() => (
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false
  ));
  const [mobilePageSize, setMobilePageSize] = useState(8);
  const [desktopPageSize, setDesktopPageSize] = useState(20);
  const [currentPage, setCurrentPage] = useState(1);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [showMobileActions, setShowMobileActions] = useState(false);
  const [clearLoading, setClearLoading] = useState(false);
  const currencySymbol = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[currency] || '$';

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const itemsPerPage = isMobileViewport ? mobilePageSize : desktopPageSize;

  useEffect(() => {
    setCurrentPage(1);
  }, [search, filterCat, filterType, filterDateRange, filterReviewOnly, itemsPerPage]);

  useEffect(() => {
    if (!initialFilter) return;
    if (initialFilter.category !== undefined) setFilterCat(initialFilter.category || '');
    if (initialFilter.type !== undefined) setFilterType(initialFilter.type || '');
    if (initialFilter.review_only !== undefined) setFilterReviewOnly(Boolean(initialFilter.review_only));
    setCurrentPage(1);
  }, [initialFilter]);

  const needsReviewCount = transactions.filter(t => t.review_status === 'needs_review').length;
  const activeFilterCount =
    (filterCat ? 1 : 0) +
    (filterType ? 1 : 0) +
    (filterDateRange !== 'all' ? 1 : 0) +
    (filterReviewOnly ? 1 : 0);

  const now = new Date();
  const filtered = transactions.filter(t => {
    const noteText = (t.note || '').toLowerCase();
    const catText = (t.category || '').toLowerCase();
    const q = search.toLowerCase();
    const matchSearch = !search || noteText.includes(q) || catText.includes(q);
    const matchCat    = !filterCat  || t.category === filterCat;
    const matchType   = !filterType || t.type === filterType;
    const matchReview = !filterReviewOnly || t.review_status === 'needs_review';
    let   matchDate   = true;
    if (filterDateRange === 'this_month') {
      const d = new Date(t.date);
      matchDate = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    } else if (filterDateRange === 'last_30') {
      matchDate = (now - new Date(t.date)) <= 30 * 24 * 60 * 60 * 1000;
    }
    return matchSearch && matchCat && matchType && matchReview && matchDate;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / itemsPerPage));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * itemsPerPage;
  const endIndex = Math.min(startIndex + itemsPerPage, filtered.length);
  const paginatedTransactions = filtered.slice(startIndex, endIndex);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const handleExportCSV = () => {
    const escapeCsv = (val) => {
      const s = String(val ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const headers = ['Date', 'Category', 'Type', 'Amount', 'Note'];
    const rows = filtered.map(t => {
      const isoDate = t.date ? String(t.date).slice(0, 10) : '';
      return [isoDate, t.category || 'Other', t.type, Number(t.amount || 0).toFixed(2), t.note || ''].map(escapeCsv);
    });
    const csv = [headers, ...rows].map(r => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `transactions_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const [editingTransaction, setEditingTransaction] = useState(null);
  const [detailTransaction, setDetailTransaction] = useState(null);
  const [deletingTransaction, setDeletingTransaction] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const closeDeleteModal = useCallback(() => {
    if (!deleteLoading) setDeletingTransaction(null);
  }, [deleteLoading]);
  const closeClearModal = useCallback(() => {
    if (!clearLoading) setShowClearConfirm(false);
  }, [clearLoading]);
  const closeMobileFilters = useCallback(() => setShowMobileFilters(false), []);
  const closeMobileActions = useCallback(() => setShowMobileActions(false), []);

  useViewportModalLock(Boolean(deletingTransaction), closeDeleteModal);
  useViewportModalLock(showClearConfirm, closeClearModal);
  useViewportModalLock(showMobileFilters, closeMobileFilters);
  useViewportModalLock(showMobileActions, closeMobileActions);

  const CATEGORY_COLORS = {
    'Food/Dining':               { bg: 'bg-amber-50 dark:bg-amber-950/50',     text: 'text-amber-700 dark:text-amber-300',     border: 'border-amber-200 dark:border-amber-800/60'     },
    'Tea/Snacks':                { bg: 'bg-yellow-50 dark:bg-yellow-950/50',   text: 'text-yellow-700 dark:text-yellow-300',   border: 'border-yellow-200 dark:border-yellow-800/60'   },
    'Housing/Rent':              { bg: 'bg-sky-50 dark:bg-sky-950/50',         text: 'text-sky-700 dark:text-sky-300',         border: 'border-sky-200 dark:border-sky-800/60'         },
    'Transport':                 { bg: 'bg-emerald-50 dark:bg-emerald-950/50', text: 'text-emerald-700 dark:text-emerald-300', border: 'border-emerald-200 dark:border-emerald-800/60' },
    'Entertainment':             { bg: 'bg-violet-50 dark:bg-violet-950/50',   text: 'text-violet-700 dark:text-violet-300',   border: 'border-violet-200 dark:border-violet-800/60'   },
    'Utilities':                 { bg: 'bg-cyan-50 dark:bg-cyan-950/50',       text: 'text-cyan-700 dark:text-cyan-300',       border: 'border-cyan-200 dark:border-cyan-800/60'       },
    'Healthcare':                { bg: 'bg-red-50 dark:bg-red-950/50',         text: 'text-red-700 dark:text-red-300',         border: 'border-red-200 dark:border-red-800/60'         },
    'Shopping':                  { bg: 'bg-orange-50 dark:bg-orange-950/50',   text: 'text-orange-700 dark:text-orange-300',   border: 'border-orange-200 dark:border-orange-800/60'   },
    'Education':                 { bg: 'bg-teal-50 dark:bg-teal-950/50',       text: 'text-teal-700 dark:text-teal-300',       border: 'border-teal-200 dark:border-teal-800/60'       },
    'Other':                     { bg: 'bg-lime-50 dark:bg-lime-950/50',       text: 'text-lime-700 dark:text-lime-300',       border: 'border-lime-200 dark:border-lime-800/60'       },
    'Savings/Goal Contribution': { bg: 'bg-emerald-50 dark:bg-emerald-950/50', text: 'text-emerald-700 dark:text-emerald-300', border: 'border-amber-300/70 dark:border-amber-700/50'   },
  };

  const CATEGORY_ICONS = {
    'Food/Dining':               'flame',
    'Tea/Snacks':                'flame',
    'Housing/Rent':              'bank',
    'Transport':                 'arrow-right-left',
    'Entertainment':             'sparkles',
    'Utilities':                 'zap',
    'Healthcare':                'shield-check',
    'Education':                 'file-text',
    'Shopping':                  'tag',
    'Savings/Goal Contribution': 'piggy-bank',
  };

  const getCategoryIcon = (tx) =>
    CATEGORY_ICONS[tx.category] || (tx.type === 'income' ? 'trending-up' : 'receipt');

  const getWalletNameMap = () => {
    const map = {};
    const cachedWallets = readCachedResponse({ url: '/api/wallets' })?.wallets;
    const vaultWallets = readVaultSync(getCurrentUserEmail())?.wallets;
    const list = Array.isArray(cachedWallets) && cachedWallets.length > 0
      ? cachedWallets
      : (Array.isArray(vaultWallets) ? vaultWallets : []);
    list.forEach((w) => {
      if (w && w.id != null && w.name) map[Number(w.id)] = w.name;
    });
    return map;
  };

  const walletNameMap = getWalletNameMap();

  const getLocalDateKey = (dateStr) => {
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return 'unknown';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const formatDateHeader = (dateStr) => {
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return 'Unknown Date';
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };

  const groupedMobileTransactions = paginatedTransactions.reduce((groups, tx) => {
    const key = getLocalDateKey(tx.date);
    let group = groups.find((g) => g.key === key);
    if (!group) {
      group = { key, label: formatDateHeader(tx.date), items: [] };
      groups.push(group);
    }
    group.items.push(tx);
    return groups;
  }, []);

  return (
    <div
      className="mm-neon-card flex flex-col flex-1 min-h-0 md:flex-none bg-white dark:bg-[#121A17] rounded-2xl shadow-sm border border-slate-100 dark:border-[#1F2D27] overflow-hidden"
    >
      {/* Mobile (<768px): Ultra-compact single-row toolbar */}
      <div className="md:hidden flex items-center gap-2 px-3 py-2.5 border-b border-slate-100 dark:border-[#1F2D27] flex-shrink-0">
        <div className="relative flex-1 min-w-0">
          <AppIcon name="search" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-emerald-400/60" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search transactions..."
            className="w-full h-10 pl-9 pr-8 border border-gray-200 dark:border-[#1F2D27] rounded-xl text-[16px] bg-white dark:bg-[#0B0F0E] text-gray-800 dark:text-[#DCE7E2] focus:outline-none focus:ring-2 focus:ring-[#10B981]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600 dark:hover:text-[#DCE7E2]"
            >
              <AppIcon name="x" size={14} />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowMobileFilters(true)}
          aria-label="Filters"
          className={`relative h-10 w-10 shrink-0 flex items-center justify-center rounded-xl border transition-colors ${
            activeFilterCount > 0
              ? 'bg-[#10B981]/15 border-[#10B981]/50 text-[#10B981]'
              : 'bg-white dark:bg-[#0B0F0E] border-gray-200 dark:border-[#1F2D27] text-gray-600 dark:text-[#DCE7E2]'
          }`}
        >
          <SlidersHorizontal size={17} strokeWidth={1.75} className="text-current" />
          {(activeFilterCount > 0 || needsReviewCount > 0) && (
            <span className={`absolute -top-1 -right-1 w-4 h-4 rounded-full text-[9px] font-bold flex items-center justify-center ${
              needsReviewCount > 0 ? 'bg-amber-500 text-slate-950' : 'bg-[#10B981] text-[#052016]'
            }`}>
              {needsReviewCount > 0 ? needsReviewCount : activeFilterCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setShowMobileActions(true)}
          aria-label="Transaction actions"
          className="h-10 w-10 shrink-0 flex items-center justify-center rounded-xl border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-gray-600 dark:text-[#DCE7E2]"
        >
          <AppIcon name="more-horizontal" size={18} />
        </button>
      </div>

      {/* Desktop (>=768px): Existing full toolbar */}
      <div className="hidden md:block p-5 border-b border-slate-100 dark:border-slate-800 flex-shrink-0">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
          <h3 className="text-lg font-bold text-gray-800 dark:text-slate-100">Transaction History</h3>
          <div className="flex items-center gap-2 flex-wrap">
            {needsReviewCount > 0 && (
              <button
                type="button"
                onClick={() => setFilterReviewOnly((v) => !v)}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                  filterReviewOnly
                    ? 'bg-amber-500 text-slate-950 border-amber-500'
                    : 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/70 hover:bg-amber-100 dark:hover:bg-amber-950/70'
                }`}
              >
                <AppIcon name="alert-triangle" size={13} /> Review ({needsReviewCount})
              </button>
            )}
            <button
              onClick={() => setShowImportModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-950/80 border border-teal-200 dark:border-teal-800 rounded-lg transition-colors"
            >
              <AppIcon name="upload" size={14} /> Import Transactions
            </button>
            <button
              onClick={handleExportCSV}
              disabled={filtered.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-950/80 border border-emerald-200 dark:border-emerald-800 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <AppIcon name="download" size={14} /> Export CSV
            </button>
            <button
              onClick={() => setShowClearConfirm(true)}
              disabled={transactions.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-950/80 border border-red-200 dark:border-red-800 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              title="Delete all transactions permanently"
            >
              <AppIcon name="trash-2" size={14} /> Clear All
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <div className="relative flex-1 min-w-[180px]">
            <AppIcon name="search" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-emerald-400/60" />
            <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search transactions..." className="w-full pl-9 pr-4 py-2 border border-gray-200 dark:border-emerald-900/60 rounded-xl text-sm bg-white dark:bg-[#0d1c15] text-gray-800 dark:text-emerald-50 focus:outline-none focus:ring-2 focus:ring-emerald-500" />
          </div>
          <select value={filterDateRange} onChange={e => setFilterDateRange(e.target.value)} className="px-3 py-2 border border-gray-200 dark:border-emerald-900/60 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-[#0d1c15] text-gray-700 dark:text-emerald-100">
            <option value="all">All Time</option>
            <option value="this_month">This Month</option>
            <option value="last_30">Last 30 Days</option>
          </select>
          <select value={filterCat} onChange={e => setFilterCat(e.target.value)} className="px-3 py-2 border border-gray-200 dark:border-emerald-900/60 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-[#0d1c15] text-gray-700 dark:text-emerald-100">
            <option value="">All Categories</option>
            {getMergedCategories().map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <select value={filterType} onChange={e => setFilterType(e.target.value)} className="px-3 py-2 border border-gray-200 dark:border-emerald-900/60 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white dark:bg-[#0d1c15] text-gray-700 dark:text-emerald-100">
            <option value="">All Types</option>
            <option value="income">Income</option>
            <option value="expense">Expense</option>
          </select>
          {(search || filterCat || filterType || filterDateRange !== 'all' || filterReviewOnly) && (
            <button onClick={() => { setSearch(''); setFilterCat(''); setFilterType(''); setFilterDateRange('all'); setFilterReviewOnly(false); }} className="px-3 py-2 text-sm text-gray-500 dark:text-emerald-300 hover:bg-gray-100 dark:hover:bg-emerald-950/60 rounded-xl transition-colors flex items-center gap-1">
              <AppIcon name="x" size={14} /> Clear
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain pb-16 md:pb-0 md:overflow-visible">
        {loading ? (
          <div className="p-8 text-center text-gray-400">Loading transactions...</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-gray-400">
            <AppIcon name="list" size={40} className="mx-auto mb-2 opacity-30" />
            <p>No transactions found</p>
          </div>
        ) : (
          <>
            {/* Mobile (<768px): Compact date-grouped stacked flex rows */}
            <div className="md:hidden divide-y divide-gray-100 dark:divide-white/[0.06]">
              {groupedMobileTransactions.map((group) => (
                <section key={group.key} aria-label={group.label}>
                  <div className="px-3.5 py-1 bg-gray-50/95 dark:bg-[#0B0F0E]/90 border-b border-gray-100 dark:border-[#1F2D27]">
                    <h4 className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-emerald-300/75">
                      {group.label}
                    </h4>
                  </div>
                  <div className="divide-y divide-gray-50 dark:divide-white/[0.05]">
                    {group.items.map((t) => {
                      const catColor = CATEGORY_COLORS[t.category] || { bg: 'bg-slate-100 dark:bg-slate-800', text: 'text-slate-700 dark:text-slate-300', border: 'border-slate-200 dark:border-slate-700' };
                      const walletName = t.wallet_name || (t.wallet && t.wallet.name) || (t.wallet_id != null ? walletNameMap[Number(t.wallet_id)] : null);
                      const noteText = (t.note || t.description || '').trim();
                      const catText = (t.category || 'Other').trim();
                      const hasDistinctNote = Boolean(noteText) && noteText.toLowerCase() !== catText.toLowerCase();
                      const primaryText = hasDistinctNote ? noteText : catText;
                      const typeLabel = t.type === 'income' ? 'Income' : 'Expense';
                      const subtitleText = hasDistinctNote
                        ? (walletName ? `${walletName} · ${catText}` : catText)
                        : (walletName || typeLabel);
                      return (
                        <div
                          key={t.id}
                          onClick={() => setDetailTransaction(t)}
                          className="flex items-center gap-2.5 px-3.5 py-1.5 cursor-pointer hover:bg-gray-50 dark:hover:bg-white/[0.03] active:bg-gray-100/70 dark:active:bg-white/[0.05] transition-colors"
                        >
                          <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${catColor.bg} ${catColor.text} ${catColor.border}`}>
                            <AppIcon name={getCategoryIcon(t)} size={19} />
                          </div>

                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold text-gray-900 dark:text-emerald-50 truncate">
                              {primaryText}
                            </p>
                            <p className="text-xs text-gray-500 dark:text-slate-400 truncate mt-0.5 flex items-center gap-1.5">
                              <span className="truncate">{subtitleText}</span>
                              {t.review_status === 'needs_review' && (
                                <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-700/60">
                                  Review
                                </span>
                              )}
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <p
                              className={`whitespace-nowrap text-sm font-bold text-right ${
                                t.type === 'income' ? 'text-green-600 dark:text-emerald-400' : 'text-red-600 dark:text-rose-400'
                              }`}
                              style={{ fontVariantNumeric: 'tabular-nums lining-nums' }}
                            >
                              {t.type === 'income' ? '+' : '-'}{currencySymbol}{Number(t.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </p>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDetailTransaction(t);
                              }}
                              className="w-11 h-11 -mr-2 flex items-center justify-center rounded-xl text-gray-400 hover:text-gray-600 dark:hover:text-emerald-200 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors"
                              aria-label={`Details for ${primaryText}`}
                              title="Transaction details"
                            >
                              <AppIcon name="more-horizontal" size={18} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>

            {/* Desktop (>=768px): Existing HTML table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 dark:bg-slate-900/60">
                  <tr>
                    {['Date', 'Category', 'Type', 'Amount', 'Note', 'Actions'].map(h => (
                      <th key={h} className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                  {paginatedTransactions.map(t => {
                    const catColor = CATEGORY_COLORS[t.category] || { bg: 'bg-slate-100 dark:bg-slate-800', text: 'text-slate-700 dark:text-slate-300', border: 'border-slate-200 dark:border-slate-700' };
                    return (
                    <tr key={t.id} className="hover:bg-gray-50 dark:hover:bg-emerald-950/35 transition-colors">
                      <td className="px-4 py-3 text-sm text-gray-600 dark:text-slate-300 mm-tabular">{new Date(t.date).toLocaleDateString()}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${catColor.bg} ${catColor.text} ${catColor.border}`}>{t.category}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${
                          t.type === 'income' ? 'bg-green-100 dark:bg-green-950/50 text-green-700 dark:text-green-400' : 'bg-red-100 dark:bg-red-950/50 text-red-700 dark:text-red-400'
                        }`}>{t.type}</span>
                      </td>
                      <td className={`px-4 py-3 text-sm font-bold mm-tabular ${t.type === 'income' ? 'text-green-600 dark:text-emerald-400' : 'text-red-600 dark:text-rose-400'}`}>
                        {t.type === 'income' ? '+' : '-'}{currencySymbol}{Number(t.amount).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-500 dark:text-slate-400 max-w-[200px] truncate">{t.note || '-'}</td>
                      <td className="px-4 py-3 flex items-center gap-1">
                        <button onClick={() => setEditingTransaction(t)} className="p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 rounded-lg transition-colors group" title="Edit">
                          <AppIcon name="pencil" size={15} className="text-gray-400 group-hover:text-emerald-500" />
                        </button>
                        <button onClick={() => onDelete(t.id)} className="p-1.5 hover:bg-red-100 dark:hover:bg-red-950/50 rounded-lg transition-colors group" title="Delete">
                          <AppIcon name="x" size={15} className="text-gray-400 group-hover:text-red-500" />
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      {/* Fixed footer pagination bar (sits cleanly inside flex layout directly above BottomNav) */}
      {filtered.length > 0 && (
        <div className="flex-shrink-0 px-2.5 sm:px-5 py-2 sm:py-3 border-t border-gray-100 dark:border-[#1F2D27] bg-white/95 dark:bg-[#121A17] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <p className="text-[11px] sm:text-xs text-gray-500 dark:text-slate-400 font-medium whitespace-nowrap mm-tabular">
              <span className="font-semibold text-gray-700 dark:text-[#DCE7E2]">{startIndex + 1}–{endIndex}</span> of <span className="font-semibold text-gray-700 dark:text-[#DCE7E2]">{filtered.length}</span>
            </p>
            <select
              aria-label="Rows per page"
              value={itemsPerPage}
              onChange={(e) => {
                const val = Number(e.target.value);
                if (isMobileViewport) setMobilePageSize(val);
                else setDesktopPageSize(val);
              }}
              className="h-7 px-1.5 rounded-lg border border-gray-200 dark:border-[#1F2D27] bg-gray-50 dark:bg-[#0B0F0E] text-[11px] font-semibold text-gray-700 dark:text-[#DCE7E2] focus:outline-none focus:ring-1 focus:ring-[#10B981]"
            >
              {isMobileViewport
                ? [8, 12, 15, 20].map(n => <option key={n} value={n}>{n}/pg</option>)
                : [15, 20, 50].map(n => <option key={n} value={n}>{n}/pg</option>)}
            </select>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={safePage <= 1}
              aria-label="Previous page"
              className="px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-gray-700 dark:text-[#DCE7E2] bg-white dark:bg-[#0B0F0E] border border-gray-200 dark:border-[#1F2D27] rounded-lg hover:bg-gray-50 dark:hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              ← <span className="hidden min-[380px]:inline">Prev</span>
            </button>
            <span className="px-1.5 sm:px-2 text-[11px] sm:text-xs font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap mm-tabular">
              <span className="hidden sm:inline">Page </span>{safePage} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={safePage >= totalPages}
              aria-label="Next page"
              className="px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-gray-700 dark:text-[#DCE7E2] bg-white dark:bg-[#0B0F0E] border border-gray-200 dark:border-[#1F2D27] rounded-lg hover:bg-gray-50 dark:hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <span className="hidden min-[380px]:inline">Next</span> →
            </button>
          </div>
        </div>
      )}
      <EditTransactionModal
        isOpen={!!editingTransaction}
        transaction={editingTransaction}
        onClose={() => setEditingTransaction(null)}
        onSave={(id, data) => { onEdit(id, data); setEditingTransaction(null); }}
        currency={currency}
      />

      {/* ── Mobile Transaction Detail Vaul Drawer ── */}
      <Drawer.Root
        open={!!detailTransaction}
        onOpenChange={(open) => { if (!open) setDetailTransaction(null); }}
        shouldScaleBackground={false}
      >
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm" />
          <Drawer.Content
            aria-describedby={undefined}
            className="fixed bottom-0 left-0 right-0 z-[80] mx-auto w-full max-w-md flex flex-col max-h-[90dvh] bg-white dark:bg-[#121A17] rounded-t-3xl border-t border-slate-100 dark:border-[#1F2D27] shadow-2xl overflow-hidden outline-none"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 16px)' }}
          >
            <div className="h-12 w-full flex items-center justify-center flex-shrink-0 cursor-grab active:cursor-grabbing">
              <Drawer.Handle className="!w-10 !h-1.5 !rounded-full !bg-slate-300 dark:!bg-white/20 !opacity-100 !m-0" />
            </div>
            {detailTransaction && (() => {
              const tx = detailTransaction;
              const catColor = CATEGORY_COLORS[tx.category] || { bg: 'bg-slate-100 dark:bg-slate-800', text: 'text-slate-700 dark:text-slate-300', border: 'border-slate-200 dark:border-slate-700' };
              const walletName = tx.wallet_name || (tx.wallet && tx.wallet.name) || (tx.wallet_id != null ? walletNameMap[Number(tx.wallet_id)] : null);
              const noteText = (tx.note || tx.description || '').trim();
              const catText = (tx.category || 'Other').trim();
              const titleText = noteText || catText;
              return (
                <>
                  <div className="flex items-start justify-between gap-3 px-5 pb-4 border-b border-slate-100 dark:border-white/10 flex-shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 ${catColor.bg} ${catColor.text} ${catColor.border}`}>
                        <AppIcon name={getCategoryIcon(tx)} size={21} />
                      </div>
                      <div className="min-w-0">
                        <Drawer.Title className="text-base font-bold text-gray-900 dark:text-emerald-50 truncate">
                          {titleText}
                        </Drawer.Title>
                        <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                          {formatDateHeader(tx.date)}
                        </p>
                      </div>
                    </div>
                    <Drawer.Close asChild>
                      <button
                        type="button"
                        aria-label="Close transaction details"
                        className="p-2 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-emerald-200 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors shrink-0"
                      >
                        <AppIcon name="x" size={18} />
                      </button>
                    </Drawer.Close>
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-4">
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#0B0F0E] border border-slate-100 dark:border-white/10 text-center">
                      <p className="text-xs uppercase tracking-wider text-gray-400 dark:text-slate-400 mb-1">
                        {tx.type === 'income' ? 'Income Amount' : 'Expense Amount'}
                      </p>
                      <p
                        className={`text-2xl font-bold ${
                          tx.type === 'income' ? 'text-green-600 dark:text-emerald-400' : 'text-red-600 dark:text-rose-400'
                        }`}
                        style={{ fontVariantNumeric: 'tabular-nums lining-nums' }}
                      >
                        {tx.type === 'income' ? '+' : '-'}{currencySymbol}{Number(tx.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </p>
                    </div>

                    <div className="space-y-2.5 text-sm">
                      <div className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-white/10">
                        <span className="text-gray-500 dark:text-slate-400">Category</span>
                        <span className="font-semibold text-gray-900 dark:text-emerald-50">{catText}</span>
                      </div>
                      <div className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-white/10">
                        <span className="text-gray-500 dark:text-slate-400">Type</span>
                        <span className="font-semibold capitalize text-gray-900 dark:text-emerald-50">{tx.type}</span>
                      </div>
                      <div className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-white/10">
                        <span className="text-gray-500 dark:text-slate-400">Wallet</span>
                        <span className="font-semibold text-gray-900 dark:text-emerald-50">{walletName || 'Not linked'}</span>
                      </div>
                      {noteText && (
                        <div className="py-2">
                          <span className="block text-gray-500 dark:text-slate-400 mb-1">Note</span>
                          <p className="text-gray-800 dark:text-emerald-50 break-words">{noteText}</p>
                        </div>
                      )}
                      {onClassify && (
                        <div className="pt-2 border-t border-slate-100 dark:border-white/10">
                          <span className="block text-xs text-gray-500 dark:text-slate-400 mb-2">
                            Quick Classify {tx.review_status === 'needs_review' ? '· Needs Review' : ''}
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => { onClassify(tx.id, { flow_class: 'base_recurring', review_status: 'ok' }); setDetailTransaction(null); }}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 dark:bg-[#18221E] text-emerald-700 dark:text-[#10B981] border border-emerald-200 dark:border-[#1F2D27]"
                            >
                              Regular / OK
                            </button>
                            <button
                              type="button"
                              onClick={() => { onClassify(tx.id, { flow_class: 'earmarked_pass_through', review_status: 'ok' }); setDetailTransaction(null); }}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60"
                            >
                              Edu / Separate
                            </button>
                            <button
                              type="button"
                              onClick={() => { onClassify(tx.id, { flow_class: 'debt_or_transfer', review_status: 'ok' }); setDetailTransaction(null); }}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-white/5 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-white/10"
                            >
                              Loan / Transfer
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex gap-3 px-5 pt-3 border-t border-slate-100 dark:border-white/10 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTransaction(tx);
                        setDetailTransaction(null);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors"
                    >
                      <AppIcon name="pencil" size={16} /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeletingTransaction(tx);
                        setDetailTransaction(null);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-950/70 text-red-600 dark:text-rose-400 border border-red-200 dark:border-red-900/60 text-sm font-semibold transition-colors"
                    >
                      <AppIcon name="trash-2" size={16} /> Delete
                    </button>
                  </div>
                </>
              );
            })()}
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>

      {/* ── Mobile Filters Bottom Sheet (Portaled to document.body) ── */}
      {showMobileFilters && createPortal(
        <>
          <div className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm" onClick={closeMobileFilters} aria-hidden="true" />
          <div
            className="fixed bottom-0 left-0 right-0 z-[80] mx-auto w-full max-w-md bg-white dark:bg-[#121A17] rounded-t-3xl border-t border-slate-100 dark:border-[#1F2D27] shadow-2xl p-5 space-y-4"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 16px)' }}
            role="dialog"
            aria-modal="true"
            aria-label="Filter transactions"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-gray-900 dark:text-[#DCE7E2]">Filter Transactions</h3>
              <button type="button" onClick={closeMobileFilters} aria-label="Close filters" className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-white/10">
                <AppIcon name="x" size={18} />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-slate-400 mb-1">Date Range</label>
                <select value={filterDateRange} onChange={e => setFilterDateRange(e.target.value)} className="w-full h-11 px-3 rounded-xl border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-[16px] text-gray-800 dark:text-[#DCE7E2]">
                  <option value="all">All Time</option>
                  <option value="this_month">This Month</option>
                  <option value="last_30">Last 30 Days</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-slate-400 mb-1">Category</label>
                <select value={filterCat} onChange={e => setFilterCat(e.target.value)} className="w-full h-11 px-3 rounded-xl border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-[16px] text-gray-800 dark:text-[#DCE7E2]">
                  <option value="">All Categories</option>
                  {getMergedCategories().map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-slate-400 mb-1">Type</label>
                <select value={filterType} onChange={e => setFilterType(e.target.value)} className="w-full h-11 px-3 rounded-xl border border-gray-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-[16px] text-gray-800 dark:text-[#DCE7E2]">
                  <option value="">All Types</option>
                  <option value="income">Income</option>
                  <option value="expense">Expense</option>
                </select>
              </div>
              {needsReviewCount > 0 && (
                <button
                  type="button"
                  onClick={() => setFilterReviewOnly((v) => !v)}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-sm font-semibold ${
                    filterReviewOnly
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70'
                  }`}
                >
                  <span>Needs Review Only</span>
                  <span>{needsReviewCount}</span>
                </button>
              )}
            </div>
            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => { setFilterCat(''); setFilterType(''); setFilterDateRange('all'); setFilterReviewOnly(false); }}
                className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-[#1F2D27] text-sm font-semibold text-gray-600 dark:text-slate-300"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={closeMobileFilters}
                className="flex-1 py-2.5 rounded-xl bg-[#10B981] text-[#052016] text-sm font-semibold"
              >
                Apply
              </button>
            </div>
          </div>
        </>,
        document.body
      )}

      {/* ── Mobile Actions Bottom Sheet (Import / Export / Clear All, portaled) ── */}
      {showMobileActions && createPortal(
        <>
          <div className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm" onClick={closeMobileActions} aria-hidden="true" />
          <div
            className="fixed bottom-0 left-0 right-0 z-[80] mx-auto w-full max-w-md bg-white dark:bg-[#121A17] rounded-t-3xl border-t border-slate-100 dark:border-[#1F2D27] shadow-2xl p-5 space-y-2.5"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 16px)' }}
            role="dialog"
            aria-modal="true"
            aria-label="Transaction actions"
          >
            <div className="flex items-center justify-between pb-1">
              <h3 className="text-base font-bold text-gray-900 dark:text-[#DCE7E2]">Transaction Actions</h3>
              <button type="button" onClick={closeMobileActions} aria-label="Close actions" className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-white/10">
                <AppIcon name="x" size={18} />
              </button>
            </div>
            <button
              type="button"
              onClick={() => { closeMobileActions(); setShowImportModal(true); }}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-teal-50 dark:bg-[#0B0F0E] border border-teal-200 dark:border-[#1F2D27] text-teal-700 dark:text-[#10B981] text-sm font-semibold"
            >
              <AppIcon name="upload" size={17} /> Import Transactions
            </button>
            <button
              type="button"
              disabled={filtered.length === 0}
              onClick={() => { closeMobileActions(); handleExportCSV(); }}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-emerald-50 dark:bg-[#0B0F0E] border border-emerald-200 dark:border-[#1F2D27] text-emerald-700 dark:text-[#DCE7E2] text-sm font-semibold disabled:opacity-40"
            >
              <AppIcon name="download" size={17} /> Export CSV ({filtered.length})
            </button>
            <button
              type="button"
              disabled={transactions.length === 0}
              onClick={() => { closeMobileActions(); setShowClearConfirm(true); }}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-red-50 dark:bg-rose-950/30 border border-red-200 dark:border-rose-500/35 text-red-600 dark:text-[#F43F5E] text-sm font-semibold disabled:opacity-40"
            >
              <AppIcon name="trash-2" size={17} /> Clear All Transactions
            </button>
          </div>
        </>,
        document.body
      )}

      {/* ── Delete Single Transaction Confirmation Modal (Portaled to document.body) ── */}
      {deletingTransaction && createPortal(
        <>
          <div
            className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm"
            onClick={closeDeleteModal}
            aria-hidden="true"
          />
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center p-4 pointer-events-none"
            role="dialog"
            aria-modal="true"
            aria-label="Confirm delete transaction"
          >
            <div
              className="pointer-events-auto bg-white dark:bg-[#121A17] rounded-2xl shadow-2xl w-full max-w-sm border border-red-100 dark:border-[#1F2D27]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-6 text-center space-y-4">
                <div className="w-14 h-14 bg-red-100 dark:bg-rose-500/15 rounded-full flex items-center justify-center mx-auto">
                  <AppIcon name="trash-2" size={24} className="text-red-600 dark:text-[#F43F5E]" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900 dark:text-[#DCE7E2]">Delete Transaction?</h3>
                  <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">
                    Delete{' '}
                    <strong className="text-gray-800 dark:text-[#DCE7E2]">
                      {(deletingTransaction.note || deletingTransaction.description || deletingTransaction.category || 'this entry').trim()}
                    </strong>{' '}
                    ({deletingTransaction.type === 'income' ? '+' : '-'}{currencySymbol}{Number(deletingTransaction.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})?
                  </p>
                </div>
                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={closeDeleteModal}
                    disabled={deleteLoading}
                    className="flex-1 py-2.5 border border-gray-200 dark:border-[#1F2D27] rounded-xl text-sm font-medium text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={deleteLoading}
                    onClick={async () => {
                      setDeleteLoading(true);
                      try {
                        await onDelete(deletingTransaction.id, { skipConfirm: true });
                        setDeletingTransaction(null);
                      } finally {
                        setDeleteLoading(false);
                      }
                    }}
                    className="flex-1 py-2.5 bg-[#F43F5E] hover:bg-rose-600 text-white rounded-xl text-sm font-bold transition-colors disabled:opacity-60"
                  >
                    {deleteLoading ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>,
        document.body
      )}
      <ImportTransactionsModal
        isOpen={showImportModal}
        onClose={() => setShowImportModal(false)}
        onCommit={onImport}
        currency={currency}
      />

      {/* ── Clear All Transactions Confirmation Modal (Portaled to document.body) ── */}
      {showClearConfirm && createPortal(
        <>
          <div
            className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm"
            onClick={closeClearModal}
            aria-hidden="true"
          />
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center p-4 pointer-events-none"
            role="dialog"
            aria-modal="true"
            aria-label="Confirm clear all transactions"
          >
            <div
              className="pointer-events-auto bg-white dark:bg-[#121A17] rounded-2xl shadow-2xl w-full max-w-sm border border-red-100 dark:border-rose-500/35"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-6 text-center space-y-4">
                <div className="w-16 h-16 bg-red-100 dark:bg-rose-500/15 rounded-full flex items-center justify-center mx-auto ring-1 ring-rose-400/30">
                  <AppIcon name="trash-2" size={28} className="text-red-600 dark:text-[#F43F5E]" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900 dark:text-[#DCE7E2]">Clear All Transactions?</h3>
                  <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">
                    This will permanently delete <strong className="text-red-600 dark:text-[#F43F5E]">{transactions.length} transaction{transactions.length !== 1 ? 's' : ''}</strong> from your account. This cannot be undone.
                  </p>
                </div>
                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={closeClearModal}
                    disabled={clearLoading}
                    className="flex-1 py-2.5 border border-gray-200 dark:border-[#1F2D27] rounded-xl text-sm font-medium text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={clearLoading}
                    onClick={async () => {
                      setClearLoading(true);
                      try {
                        await onClearAll();
                        setShowClearConfirm(false);
                      } finally {
                        setClearLoading(false);
                      }
                    }}
                    className="flex-1 py-2.5 bg-[#F43F5E] hover:bg-rose-600 text-white rounded-xl text-sm font-bold transition-colors disabled:opacity-60"
                  >
                    {clearLoading ? 'Deleting...' : 'Yes, Delete All'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>,
        document.body
      )}
    </div>
  );
};


// --- MAIN APP ---
export default function App() {
  const { t, lang, switchLang } = useI18n();
  const [user, setUser] = useState(() => {
    try { return JSON.parse(localStorage.getItem('user')); } catch { return null; }
  });
  const [isVerifying, setIsVerifying] = useState(() => {
    return (
      window.location.pathname === '/verify-email' ||
      window.location.search.includes('token=')
    );
  });
  const [activeView, setActiveView] = useState('dashboard');
  const [pendingAdminInvite, setPendingAdminInvite] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = (params.get('admin_invite') || '').trim();
      if (fromUrl) {
        sessionStorage.setItem('mm_pending_admin_invite', fromUrl);
        return fromUrl;
      }
      return (sessionStorage.getItem('mm_pending_admin_invite') || '').trim();
    } catch {
      return '';
    }
  });
  const [acceptingAdminInvite, setAcceptingAdminInvite] = useState(false);
  const [adminInviteError, setAdminInviteError] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showTransactionModal, setShowTransactionModal] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [dashboardData, setDashboardData] = useState(null);
  const [recommendations, setRecommendations] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [loadingDashboard, setLoadingDashboard] = useState(false);
  const [loadingTransactions, setLoadingTransactions] = useState(false);
  const [loadingRecs, setLoadingRecs] = useState(false);
  const [notification, setNotification] = useState(null);
  const [isOnline, setIsOnline] = useState(() => !isEffectivelyOffline());
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'light');
  const [dashFilterActive, setDashFilterActive] = useState(false);
  const [dashScope, setDashScope] = useState('month'); // 'month' | 'all'
  const [dashMonth, setDashMonth] = useState(new Date().getMonth() + 1);
  const [dashYear, setDashYear] = useState(new Date().getFullYear());
  const [autoFallbackMonth, setAutoFallbackMonth] = useState(false);
  const [fabHiddenByScroll, setFabHiddenByScroll] = useState(false);
  const [hasOpenOverlay, setHasOpenOverlay] = useState(false);
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [undoToast, setUndoToast] = useState(null);
  const undoTimerRef = React.useRef(null);
  const [undoing, setUndoing] = useState(false);
  const [largeInflowBanner, setLargeInflowBanner] = useState(null);
  const [txNavFilter, setTxNavFilter] = useState(null);
  const [insightsSummary, setInsightsSummary] = useState(null);
  const [adaptivePlanSummary, setAdaptivePlanSummary] = useState(null);
  const [dashFlowScope, setDashFlowScope] = useState('core'); // 'core' | 'all'
  const [showDashMonthPicker, setShowDashMonthPicker] = useState(false);
  const [dismissedWarnings, setDismissedWarnings] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('mm_dismissed_periodic_warnings') || '{}');
    } catch {
      return {};
    }
  });
  const [aiTipDismissed, setAiTipDismissed] = useState(() => {
    try {
      return localStorage.getItem('mm_ai_fab_tip_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const dismissAiTip = useCallback(() => {
    setAiTipDismissed(true);
    try {
      localStorage.setItem('mm_ai_fab_tip_dismissed', '1');
    } catch {
      // Ignore storage quota/privacy mode errors
    }
  }, []);
  const mainRef = React.useRef(null);
  const userPickedPeriodRef = React.useRef(false);
  const bootSyncDoneForEmailRef = React.useRef(null);

  // Lock pinch-to-zoom on mobile Safari/PWA while keeping single-finger scrolling, taps, and Vaul drags responsive
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    const preventGesture = (event) => {
      if (event.cancelable !== false) {
        event.preventDefault();
      }
    };

    const preventPinchTouchMove = (event) => {
      if (event.touches && event.touches.length > 1 && event.cancelable !== false) {
        event.preventDefault();
      }
    };

    document.addEventListener('gesturestart', preventGesture, { passive: false });
    document.addEventListener('gesturechange', preventGesture, { passive: false });
    document.addEventListener('touchmove', preventPinchTouchMove, { passive: false });

    return () => {
      document.removeEventListener('gesturestart', preventGesture);
      document.removeEventListener('gesturechange', preventGesture);
      document.removeEventListener('touchmove', preventPinchTouchMove);
    };
  }, []);

  // Auto-hide floating action pair smoothly when scrolling down (delta > 12 past 80px),
  // restore on scroll-up or after 1.2s scroll idle, and hide whenever any modal/drawer is open.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;

    let lastMainY = mainRef.current ? mainRef.current.scrollTop : 0;
    let lastWinY = window.scrollY || 0;
    let idleTimer = null;

    const scheduleIdleRestore = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        setFabHiddenByScroll(false);
      }, 1200);
    };

    const handleScroll = (e) => {
      const target = e?.target;
      const isMain = Boolean(target && target === mainRef.current);
      const curY = isMain ? target.scrollTop : (window.scrollY || 0);
      const lastY = isMain ? lastMainY : lastWinY;
      const delta = curY - lastY;

      if (curY <= 80) {
        if (idleTimer) clearTimeout(idleTimer);
        setFabHiddenByScroll(false);
        if (isMain) lastMainY = curY;
        else lastWinY = curY;
      } else if (delta > 12) {
        setFabHiddenByScroll(true);
        scheduleIdleRestore();
        if (isMain) lastMainY = curY;
        else lastWinY = curY;
      } else if (delta < -6) {
        if (idleTimer) clearTimeout(idleTimer);
        setFabHiddenByScroll(false);
        if (isMain) lastMainY = curY;
        else lastWinY = curY;
      } else {
        scheduleIdleRestore();
      }
    };

    const mainEl = mainRef.current;
    if (mainEl) mainEl.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('scroll', handleScroll, { passive: true });

    const checkOverlays = () => {
      const openDrawer = document.body.querySelector('[data-vaul-drawer][data-state="open"]');
      const openDialog = document.body.querySelector('[role="dialog"], .fixed.inset-0.z-50, .fixed.inset-0.z-\\[60\\], .fixed.inset-0.z-\\[70\\], .fixed.inset-0.z-\\[80\\]');
      setHasOpenOverlay(Boolean(openDrawer || openDialog));
    };
    checkOverlays();

    const observer = new MutationObserver(checkOverlays);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'role'],
    });

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (mainEl) mainEl.removeEventListener('scroll', handleScroll);
      window.removeEventListener('scroll', handleScroll);
      observer.disconnect();
    };
  }, [user, activeView]);

  useEffect(() => {
    const root = document.documentElement;
    const appRoot = document.getElementById('root');
    const applyTheme = (mode) => {
      const isDark =
        mode === 'dark' ||
        (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      if (isDark) {
        root.classList.add('dark');
        if (appRoot) appRoot.classList.add('dark');
      } else {
        root.classList.remove('dark');
        if (appRoot) appRoot.classList.remove('dark');
      }
      const themeMeta = document.querySelector('meta[name="theme-color"]:not([media])');
      if (themeMeta) {
        themeMeta.setAttribute('content', isDark ? '#102119' : '#059669');
      }
    };
    applyTheme(theme);
    localStorage.setItem('theme', theme);

    if (theme === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const listener = () => applyTheme('system');
      mq.addEventListener('change', listener);
      return () => mq.removeEventListener('change', listener);
    }
  }, [theme]);

  const showNotification = (message, type = 'success') => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 3000);
  };

  const fetchDashboard = useCallback(async (overrideParams) => {
    if (!user) return;
    setLoadingDashboard(true);
    try {
      const params = overrideParams !== undefined
        ? overrideParams
        : (dashScope === 'all'
            ? { scope: 'all' }
            : (dashFilterActive ? { month: dashMonth, year: dashYear } : undefined));
      const res = await analyticsAPI.getDashboard(params);
      const data = res.data;

      // On initial automatic load, if the new calendar month has 0 entries yet (e.g. 1st of month),
      // auto-display the user's latest active month so historical dashboard stats appear immediately.
      const cm = data && data.current_month;
      if (
        overrideParams === undefined &&
        !userPickedPeriodRef.current &&
        dashScope === 'month' &&
        !dashFilterActive &&
        cm &&
        cm.total_income === 0 &&
        cm.total_expense === 0 &&
        cm.latest_active_month &&
        (cm.latest_active_month.month !== cm.month || cm.latest_active_month.year !== cm.year)
      ) {
        const lm = cm.latest_active_month;
        setDashMonth(lm.month);
        setDashYear(lm.year);
        setDashFilterActive(true);
        setAutoFallbackMonth(true);
        const fallbackRes = await analyticsAPI.getDashboard({ month: lm.month, year: lm.year });
        setDashboardData(fallbackRes.data);
      } else {
        setDashboardData(data);
      }
    } catch (err) {
      console.error('Dashboard fetch error:', err);
    } finally {
      setLoadingDashboard(false);
    }
  }, [user, dashScope, dashFilterActive, dashMonth, dashYear]);

  const saveAuthoritativeLedger = useCallback((list, markAuthoritative = true, forceOverwrite = false) => {
    try {
      const cleanItems = (list || []).map(t => ({
        amount: Number(t.amount),
        type: t.type,
        category: t.category,
        date: t.date,
        note: t.note || null,
        wallet_id: t.wallet_id || null,
      }));
      patchLocalVault(v => {
        if (
          !forceOverwrite &&
          !v.user_reset_intentional &&
          _countNonSeedTxs(v.transactions) > _countNonSeedTxs(cleanItems)
        ) {
          return v;
        }
        return {
          ...v,
          transactions: cleanItems,
          transactions_authoritative: markAuthoritative ? true : Boolean(v.transactions_authoritative),
        };
      });
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const fetchRecommendations = useCallback(async () => {
    if (!user) return;
    setLoadingRecs(true);
    try {
      const [recRes, insRes, adaptRes] = await Promise.all([
        analyticsAPI.getRecommendations().catch(() => ({ data: null })),
        insightsAPI.getInsights({ scope: 'core' }).catch(() => ({ data: null })),
        budgetsAPI.getAdaptivePlan().catch(() => ({ data: null })),
      ]);
      if (recRes?.data) setRecommendations(recRes.data);
      if (insRes?.data) setInsightsSummary(insRes.data);
      if (adaptRes?.data) setAdaptivePlanSummary(adaptRes.data);
    } catch {
      // keep prior state on transient error
    } finally {
      setLoadingRecs(false);
    }
  }, [user]);

  const fetchTransactions = useCallback(async (markAuthoritative = false) => {
    if (!user) return;
    setLoadingTransactions(true);
    try {
      const res = await transactionsAPI.list({ limit: 5000 });
      const serverList = Array.isArray(res.data) ? res.data : [];

      if (!res._fromOfflineCache && (markAuthoritative || _isNonSeedTransactionList(serverList))) {
        saveAuthoritativeLedger(serverList, true);
        if (markAuthoritative) {
          scheduleVaultSnapshot({ markTransactionsAuthoritative: true });
        }
      }
      setTransactions(serverList);
    } catch (err) {
      console.error('Transactions fetch error:', err);
      const fallback = readVaultSync(user.email)?.transactions;
      if (Array.isArray(fallback) && fallback.length > 0) {
        setTransactions(fallback);
      }
    } finally {
      setLoadingTransactions(false);
    }
  }, [user, saveAuthoritativeLedger]);

  // Keep dashboard reactive to period filter changes once boot reconciliation completes
  useEffect(() => {
    if (user && bootSyncDoneForEmailRef.current === (user.email || '').toLowerCase()) {
      fetchDashboard();
    }
  }, [user, fetchDashboard]);

  // Listen for background vault restores (without racing initial mount GETs against mm_http_cache)
  useEffect(() => {
    if (!user) return;
    const onSynced = (evt) => {
      if (evt?.detail?.restored) {
        const nowD = new Date();
        userPickedPeriodRef.current = false;
        setAutoFallbackMonth(false);
        setDashScope('month');
        setDashFilterActive(false);
        setDashMonth(nowD.getMonth() + 1);
        setDashYear(nowD.getFullYear());
        fetchDashboard(null);
      } else {
        fetchDashboard();
      }
      fetchTransactions();
      fetchRecommendations();
    };
    window.addEventListener('mm-data-synced', onSynced);
    return () => window.removeEventListener('mm-data-synced', onSynced);
  }, [user, fetchDashboard, fetchTransactions, fetchRecommendations]);

  // ── Online / offline status + auto-sync queue + cloud vault reconciliation ──
  const [syncStatus, setSyncStatus] = useState(null); // null | 'syncing' | 'synced'

  const syncPendingQueue = useCallback(async () => {
    const queue = getQueue();
    if (!queue.length) return true;
    setSyncStatus('syncing');
    let anyFailed = false;
    for (const entry of queue) {
      try {
        const entity = entry.entity || 'transaction';
        if (entity === 'transaction') {
          if (entry.op === 'DELETE') {
            if (!String(entry.payload.id).startsWith('local_')) {
              await transactionsAPI.delete(entry.payload.id);
            }
          } else if (entry.op === 'UPDATE') {
            if (!String(entry.payload.id).startsWith('local_')) {
              await transactionsAPI.update(entry.payload.id, entry.payload.data);
            }
          } else if (entry.op === 'CREATE') {
            await transactionsAPI.create(entry.payload);
          }
        } else if (entity === 'bill') {
          if (entry.op === 'CREATE') await billsAPI.create(entry.payload);
          else if (entry.op === 'TOGGLE_PAID' && !String(entry.payload.id).startsWith('local_')) await billsAPI.togglePaid(entry.payload.id);
          else if (entry.op === 'DELETE' && !String(entry.payload.id).startsWith('local_')) await billsAPI.delete(entry.payload.id);
          else if (entry.op === 'UPDATE' && !String(entry.payload.id).startsWith('local_')) await billsAPI.update(entry.payload.id, entry.payload.data);
        } else if (entity === 'loan') {
          if (entry.op === 'CREATE') await loansAPI.create(entry.payload);
          else if (entry.op === 'SETTLE' && !String(entry.payload.id).startsWith('local_')) await loansAPI.settle(entry.payload.id);
          else if (entry.op === 'DELETE' && !String(entry.payload.id).startsWith('local_')) await loansAPI.delete(entry.payload.id);
          else if (entry.op === 'UPDATE' && !String(entry.payload.id).startsWith('local_')) await loansAPI.update(entry.payload.id, entry.payload.data);
        } else if (entity === 'wallet') {
          if (entry.op === 'CREATE') await walletsAPI.create(entry.payload);
          else if (entry.op === 'UPDATE' && !String(entry.payload.id).startsWith('local_')) await walletsAPI.update(entry.payload.id, entry.payload.data);
          else if (entry.op === 'DELETE' && !String(entry.payload.id).startsWith('local_')) await walletsAPI.delete(entry.payload.id);
        } else if (entity === 'wallet_transfer') {
          if (entry.op === 'CREATE') await walletsAPI.transfer(entry.payload);
        } else if (entity === 'goal') {
          if (entry.op === 'CREATE') await goalsAPI.create(entry.payload);
          else if (entry.op === 'UPDATE' && !String(entry.payload.id).startsWith('local_')) await goalsAPI.update(entry.payload.id, entry.payload.data);
          else if (entry.op === 'DEPOSIT' && !String(entry.payload.id).startsWith('local_')) await goalsAPI.deposit(entry.payload.id, { amount: entry.payload.amount });
          else if (entry.op === 'DELETE' && !String(entry.payload.id).startsWith('local_')) await goalsAPI.delete(entry.payload.id);
        } else if (entity === 'budget') {
          if (entry.op === 'UPSERT') await budgetsAPI.set(entry.payload);
          else if (entry.op === 'ROLLOVER') await budgetsAPI.rollover(entry.payload.month, entry.payload.year);
        } else if (entity === 'category') {
          if (entry.op === 'CREATE') await categoriesAPI.create(entry.payload);
          else if (entry.op === 'DELETE' && !String(entry.payload.id).startsWith('local_')) await categoriesAPI.delete(entry.payload.id);
        } else if (entity === 'profile') {
          if (entry.op === 'UPDATE') {
            const uRes = await authAPI.updateMe(entry.payload);
            if (uRes?.data) {
              setUser(uRes.data);
              localStorage.setItem('user', JSON.stringify(uRes.data));
            }
          }
        }
        removeFromQueue(entry.localId);
      } catch (err) {
        const st = err?.response?.status;
        if (st === 404 || st === 400 || st === 422) {
          // Drop permanently invalid/already-deleted replay item so queue never blocks forever
          removeFromQueue(entry.localId);
        } else {
          anyFailed = true;
        }
      }
    }
    if (!anyFailed) {
      setSyncStatus('synced');
      scheduleVaultSnapshot({ markTransactionsAuthoritative: true });
      window.dispatchEvent(new CustomEvent('mm-data-synced', { detail: { fromQueue: true } }));
      fetchDashboard();
      fetchTransactions();
      fetchRecommendations();
      setTimeout(() => setSyncStatus(null), 3000);
      return true;
    } else {
      setSyncStatus(null);
      return false;
    }
  }, [fetchDashboard, fetchTransactions, fetchRecommendations]);

  // Run Vault rescue/reconcile FIRST (so GET /api/transactions never overwrites cached December ledger before recovery), then queue flush & initial fetch
  useEffect(() => {
    if (!user) {
      bootSyncDoneForEmailRef.current = null;
      return;
    }
    let cancelled = false;
    const normEmail = (user.email || '').toLowerCase();
    const runBootSync = async () => {
      // Immediately show cached local Vault transactions while cloud check completes
      const cachedLocal = readVaultSync(normEmail);
      if (cachedLocal?.transactions?.length > 0) {
        setTransactions(prev => (prev.length === 0 ? cachedLocal.transactions : prev));
      }

      const rec = await reconcileWithServerVault(user);
      if (cancelled) return;
      await syncPendingQueue();
      if (cancelled) return;

      bootSyncDoneForEmailRef.current = normEmail;
      if (rec?.status === 'restored') {
        const c = rec.restoredCounts || {};
        const restoredTotal =
          (c.bills || 0) + (c.loans || 0) + (c.wallets || 0) + (c.wallet_transfers || 0) +
          (c.goals || 0) + (c.category_budgets || 0) + (c.custom_categories || 0) + (c.transactions || 0);
        if (rec.vault?.user_profile && rec.vault.user_profile.email) {
          const mergedUser = { ...user, ...rec.vault.user_profile };
          setUser(mergedUser);
          localStorage.setItem('user', JSON.stringify(mergedUser));
        }
        if (restoredTotal > 0) {
          setNotification({ message: 'Cloud update detected — restored all your Bills, Loans, Wallets & data!', type: 'success' });
          setTimeout(() => setNotification(null), 4000);
        }
        await Promise.all([fetchDashboard(null), fetchTransactions(true), fetchRecommendations()]);
      } else {
        await Promise.all([fetchDashboard(), fetchTransactions(), fetchRecommendations()]);
      }
    };
    runBootSync();
    return () => { cancelled = true; };
  }, [user?.email]);

  // Keep user role flags (is_admin / is_super_admin) authoritative from /api/auth/me
  useEffect(() => {
    if (!user?.email) return undefined;
    const token = localStorage.getItem('access_token');
    if (!token || isEffectivelyOffline()) return undefined;
    let cancelled = false;
    authAPI.getMe()
      .then((res) => {
        if (cancelled || !res?.data?.email) return;
        setUser((prev) => {
          if (!prev) return res.data;
          const merged = { ...prev, ...res.data };
          try { localStorage.setItem('user', JSON.stringify(merged)); } catch {}
          return merged;
        });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user?.email]);

  // Guard hidden Admin Panel route client-side (server also enforces 403)
  useEffect(() => {
    if (activeView === 'admin-panel' && user && user.is_admin !== true) {
      setActiveView('dashboard');
    }
  }, [activeView, user]);

  const clearPendingAdminInvite = useCallback(() => {
    try { sessionStorage.removeItem('mm_pending_admin_invite'); } catch {}
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('admin_invite')) {
        url.searchParams.delete('admin_invite');
        const nextSearch = url.searchParams.toString();
        window.history.replaceState({}, document.title, url.pathname + (nextSearch ? `?${nextSearch}` : '') + url.hash);
      }
    } catch {}
    setPendingAdminInvite('');
    setAdminInviteError('');
  }, []);

  const handleAcceptAdminInvite = useCallback(async () => {
    if (!pendingAdminInvite) return;
    setAcceptingAdminInvite(true);
    setAdminInviteError('');
    try {
      await adminAPI.acceptInvite(pendingAdminInvite);
      const meRes = await authAPI.getMe();
      if (meRes?.data?.email) {
        setUser(meRes.data);
        try { localStorage.setItem('user', JSON.stringify(meRes.data)); } catch {}
      }
      clearPendingAdminInvite();
      setActiveView('admin-panel');
      setNotification({ message: 'Admin access activated! Welcome to the Admin Panel.', type: 'success' });
      setTimeout(() => setNotification(null), 4000);
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setAdminInviteError(typeof detail === 'string' ? detail : 'Could not accept this admin invite.');
    } finally {
      setAcceptingAdminInvite(false);
    }
  }, [pendingAdminInvite, clearPendingAdminInvite]);

  useEffect(() => {
    const handleConnectivity = async () => {
      const onlineNow = !isEffectivelyOffline();
      setIsOnline(onlineNow);
      if (onlineNow && user) {
        await syncPendingQueue();
        await reconcileWithServerVault(user);
      }
    };
    const handleFocus = () => {
      if (isEffectivelyOffline() && !isHardOffline()) {
        checkBackendHealth();
      }
    };
    window.addEventListener('online', handleConnectivity);
    window.addEventListener('offline', handleConnectivity);
    window.addEventListener('mm-connectivity-change', handleConnectivity);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('online', handleConnectivity);
      window.removeEventListener('offline', handleConnectivity);
      window.removeEventListener('mm-connectivity-change', handleConnectivity);
      window.removeEventListener('focus', handleFocus);
    };
  }, [syncPendingQueue, user]);

  const handleLogin = (userData) => {
    setUser(userData);
  };

  const handleLogout = () => {
    clearUserHttpCaches();
    localStorage.removeItem('access_token');
    localStorage.removeItem('user');
    setUser(null);
    setDashboardData(null);
    setTransactions([]);
    setRecommendations(null);
  };

  const handleDeleteTransaction = async (id, { skipConfirm = false } = {}) => {
    if (!skipConfirm && !window.confirm('Delete this transaction?')) return;
    const targetTx = transactions.find(t => t.id === id);
    const updatedList = transactions.filter(t => t.id !== id);
    // Optimistic remove from UI, primary vault, rolling backup vault, IndexedDB, and HTTP cache
    setTransactions(updatedList);
    saveAuthoritativeLedger(updatedList, true, true);
    purgeTransactionFromLocalVault(id);
    updateCachedTransactions(list => list.filter(t => t.id !== id));
    if (targetTx) {
      const updatedDash = updateCachedDashboard(targetTx, -1);
      if (updatedDash) setDashboardData(updatedDash);
    }

    if (String(id).startsWith('local_')) {
      removeFromQueue(id);
      showNotification('Pending offline transaction removed');
      return;
    }

    if (isHardOffline()) {
      enqueue({ op: 'DELETE', payload: { id } });
      showNotification('Offline – Delete queued for sync');
      return;
    }
    try {
      await transactionsAPI.delete(id);
      clearUserHttpCaches();
      scheduleVaultSnapshot({ forceBackup: true, markTransactionsAuthoritative: true });
      fetchDashboard();
      fetchRecommendations();
      showNotification('Transaction deleted');
    } catch {
      enqueue({ op: 'DELETE', payload: { id } });
      showNotification('Offline – Delete queued for cloud sync');
    }
  };

  const handleClearAllTransactions = async () => {
    try {
      await transactionsAPI.deleteAll();
      setTransactions([]);
      saveAuthoritativeLedger([], true, true);
      clearUserHttpCaches();
      scheduleVaultSnapshot({ forceBackup: true, markTransactionsAuthoritative: true });
      fetchDashboard();
      fetchRecommendations();
      showNotification('All transactions cleared!');
    } catch (err) {
      showNotification('Failed to clear transactions. Try again.', 'error');
    }
  };

  const handleTransactionSuccess = (result) => {
    if (result && result.offline && result.transaction) {
      setTransactions(prev => {
        const next = [result.transaction, ...prev];
        saveAuthoritativeLedger(next);
        return next;
      });
      fetchDashboard();
      showNotification('Saved offline! Queued for cloud sync.');
      return;
    }
    if (autoFallbackMonth) {
      const nowD = new Date();
      setAutoFallbackMonth(false);
      setDashFilterActive(false);
      setDashScope('month');
      setDashMonth(nowD.getMonth() + 1);
      setDashYear(nowD.getFullYear());
      fetchDashboard(null);
    } else {
      fetchDashboard();
    }
    fetchTransactions(true);
    fetchRecommendations();
    showNotification('Transaction added successfully!');
    if (result?.transaction?.large_inflow_prompt && result?.transaction?.id) {
      setLargeInflowBanner({
        id: result.transaction.id,
        amount: result.transaction.amount,
      });
    }
  };

  const handleClassifyTransaction = useCallback(async (txId, classifyPayload) => {
    try {
      await transactionsAPI.classify(txId, classifyPayload);
      setTransactions((prev) => prev.map((t) => (t.id === txId ? { ...t, ...classifyPayload } : t)));
      setLargeInflowBanner((prev) => (prev && prev.id === txId ? null : prev));
      fetchDashboard();
      showNotification(
        classifyPayload.flow_class === 'earmarked_pass_through'
          ? 'Marked as Separate / Earmarked!'
          : classifyPayload.flow_class === 'debt_or_transfer'
          ? 'Marked as Loan / Transfer!'
          : 'Classification saved!'
      );
    } catch {
      showNotification('Could not update classification right now.', 'error');
    }
  }, [fetchDashboard]);

  const handleBatchSaved = useCallback((result, idempotencyKey) => {
    if (result?.skipped_duplicate_batch) {
      showNotification('Already saved (duplicate submit prevented).');
      return;
    }
    fetchDashboard();
    fetchTransactions(true);
    fetchRecommendations();
    window.dispatchEvent(new CustomEvent('mm-data-synced', { detail: { fromBatch: true } }));

    if (result?.created_count > 0) {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      setUndoToast({
        count: result.created_count,
        idempotency_key: idempotencyKey,
        created_ids: result.created_ids || [],
        transfer_ids: result.created_transfer_ids || [],
        loan_ids: result.created_loan_ids || [],
        created_records: result.created_records || [],
      });
      undoTimerRef.current = setTimeout(() => {
        setUndoToast(null);
        undoTimerRef.current = null;
      }, 6000);
    }
  }, [fetchDashboard, fetchTransactions, fetchRecommendations]);

  const handleUndoBatch = async () => {
    if (!undoToast || undoing) return;
    setUndoing(true);
    try {
      const res = await transactionsAPI.batchUndo({
        idempotency_key: undoToast.idempotency_key,
        created_ids: undoToast.created_ids,
        transfer_ids: undoToast.transfer_ids,
        loan_ids: undoToast.loan_ids,
        created_records: undoToast.created_records,
      });
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      setUndoToast(null);
      fetchDashboard();
      fetchTransactions(true);
      fetchRecommendations();
      window.dispatchEvent(new CustomEvent('mm-data-synced', { detail: { fromBatchUndo: true } }));
      showNotification(`Undid ${res.data?.undone_count ?? 0} entry(s).`);
    } catch (err) {
      const detail = err?.response?.data?.detail;
      showNotification(typeof detail === 'string' ? detail : 'Could not undo batch.', 'error');
    } finally {
      setUndoing(false);
    }
  };

  useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  if (isVerifying) {
    return (
      <VerifyEmailView
        onProceedToLogin={() => {
          window.history.replaceState({}, document.title, '/');
          setIsVerifying(false);
        }}
      />
    );
  }

  if (!user) {
    return (
      <MotionConfig reducedMotion="user">
        {pendingAdminInvite && (
          <div className="bg-[#121A17] border-b border-[#10B981]/35 px-4 py-2.5 text-[#DCE7E2] text-xs sm:text-sm flex flex-wrap items-center justify-center gap-3 relative z-50">
            <span className="inline-flex items-center gap-2 font-medium">
              <ShieldCheck size={16} strokeWidth={1.75} className="text-[#10B981] shrink-0" />
              <span>{t('admin_sign_in_prompt') || 'Please sign in with the invited email address to accept your Admin Panel invitation.'}</span>
            </span>
            <button
              type="button"
              onClick={clearPendingAdminInvite}
              className="px-2.5 py-1 rounded-lg border border-[#1F2D27] text-[#8EA39A] hover:text-[#DCE7E2] text-xs font-semibold"
            >
              {t('dismiss') || 'Dismiss'}
            </button>
          </div>
        )}
        <InteractiveShowcaseLanding>
          <AuthPage embedded onLogin={handleLogin} />
        </InteractiveShowcaseLanding>
      </MotionConfig>
    );
  }

  const navItems = NAV_ITEMS;

  return (
    <MotionConfig reducedMotion="user">
    <NotificationProvider
      user={user}
      dashboardData={dashboardData}
      recommendations={recommendations}
      insightsSummary={insightsSummary}
      adaptivePlan={adaptivePlanSummary}
      dashboardScope={dashFlowScope}
      earmarkedInAmount={insightsSummary?.all_flows?.excluded_in_amount || 0}
      earmarkedOutAmount={insightsSummary?.all_flows?.excluded_out_amount || 0}
      transactions={transactions}
      isOnline={isOnline}
      syncStatus={syncStatus}
      onNavigate={(view, filter) => {
        if (view === 'transactions' && filter) {
          setTxNavFilter({ ...filter, _ts: Date.now() });
        }
        setActiveView(view);
      }}
    >
    <div className={`${activeView === 'transactions' ? 'h-[100dvh] overflow-hidden md:h-auto md:min-h-screen md:overflow-visible' : 'min-h-screen'} mm-blueprint-grid bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 flex transition-colors duration-200 relative`}>
      {/* Sidebar Component */}
      <Sidebar
        activeView={activeView}
        setActiveView={setActiveView}
        sidebarOpen={sidebarOpen}
        setSidebarOpen={setSidebarOpen}
        user={user}
        onLogout={handleLogout}
        theme={theme}
        setTheme={setTheme}
      />

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header
          className="mm-glossy-shell bg-[#fcf8ef]/90 dark:bg-[#0B0F0E]/[0.92] backdrop-blur-xl border-b border-[#e4dac6] dark:border-[#1F2D27] px-2.5 sm:px-4 lg:px-6 pb-3 flex items-center justify-between sticky top-0 z-30 transition-colors duration-200 gap-2"
          style={{ paddingTop: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}
        >
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            {/* Tablet (md only): sidebar drawer button */}
            <button onClick={() => setSidebarOpen(true)} className="hidden md:inline-flex lg:hidden p-2 hover:bg-[#efe8d8] dark:hover:bg-[#121A17] rounded-xl flex-shrink-0 transition-colors outline-none focus:outline-none" aria-label="Open menu">
              <AppIcon name="menu" size={21} className="text-gray-600 dark:text-[#DCE7E2]" />
            </button>
            {/* Mobile (<md): Unmodified desktop sidebar brand header (logo badge + stacked brand text) */}
            <button
              type="button"
              onClick={() => setActiveView('dashboard')}
              aria-label="Money Manager AI Home"
              className="md:hidden flex items-center gap-2 min-w-0 text-left rounded-xl py-0.5 active:scale-[0.98] transition-transform outline-none focus-visible:ring-2 focus-visible:ring-[#10B981]"
            >
              <img
                src="/logo.png"
                alt="Money Manager AI"
                className="w-8 h-8 rounded-lg object-cover shadow-[0_0_16px_rgba(16,185,129,0.28)] ring-1 ring-emerald-400/50 dark:ring-amber-400/40 shrink-0"
              />
              <div className="min-w-0 flex flex-col justify-center">
                <span className="font-bold text-gray-800 dark:text-white text-[13px] leading-tight tracking-tight flex items-center gap-1 whitespace-nowrap">
                  <span>Money Manager</span>
                  <span className="text-[11px] font-extrabold text-emerald-600 dark:text-[#10B981]">AI</span>
                </span>
                <span className="text-[9.5px] text-amber-600 dark:text-amber-400/90 font-medium leading-tight mt-0.5 truncate">
                  Smart FinTech Tracker
                </span>
              </div>
            </button>
            <div className="hidden md:block min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-gray-800 dark:text-[#DCE7E2] truncate">
                {(() => {
                  const found = navItems.find(n => n.id === activeView);
                  return (found && (t(found.i18nKey) || found.label)) || t('dashboard');
                })()}
              </h2>
              <p className="text-xs text-gray-400 dark:text-emerald-300/65 hidden sm:block truncate">
                {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {/* ── Language Switcher Pill (EN / বাং) ── */}
            <button
              type="button"
              onClick={() => switchLang(lang === 'en' ? 'bn' : 'en')}
              title="Switch English / বাংলা"
              className="inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1.5 rounded-xl text-xs font-bold border border-[#dfd3bc] dark:border-emerald-700/50 bg-[#f4eee0]/90 dark:bg-[#152d22]/90 text-slate-700 dark:text-emerald-100 hover:border-emerald-400 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.1)] transition-all shrink-0 whitespace-nowrap outline-none focus:outline-none"
            >
              <AppIcon name="languages" size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>{lang === 'en' ? 'EN' : 'বাং'}</span>
            </button>

            {/* ── Live connectivity / sync pill (desktop) ── */}
            {syncStatus === 'syncing' ? (
              <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 transition-all duration-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Syncing pending data…
              </span>
            ) : syncStatus === 'synced' ? (
              <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 transition-all duration-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Synced to cloud
              </span>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  if (isOnline) {
                    showNotification('Syncing with cloud...');
                    await syncPendingQueue();
                    await Promise.all([fetchDashboard(), fetchTransactions(), fetchRecommendations()]);
                    showNotification('Synced to cloud!');
                  } else {
                    setManualOffline(false);
                    const ok = await checkBackendHealth();
                    if (ok) {
                      await syncPendingQueue();
                      await Promise.all([fetchDashboard(), fetchTransactions(), fetchRecommendations()]);
                      showNotification('Reconnected and synced with cloud!');
                    } else {
                      showNotification('Server still waking up or unreachable — please retry shortly.', 'error');
                    }
                  }
                }}
                title={isOnline ? 'Click to sync now' : 'Click to reconnect to cloud'}
                className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer transition-all duration-300 ${
                  isOnline
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100'
                    : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
                {isOnline ? 'Synced to cloud' : 'Offline – Local storage active'}
              </button>
            )}

            {/* ── Desktop Theme Changer (hidden on mobile, accessible via mobile sidebar drawer) ── */}
            <div className="hidden md:flex items-center gap-0.5 bg-[#efe7d6]/90 dark:bg-[#13291f]/90 p-1 rounded-xl border border-[#dfd3bc] dark:border-emerald-700/45 shadow-[inset_0_1px_2px_rgba(0,0,0,0.08)]">
              {[
                { id: 'light',  icon: 'sun',     label: 'Light Mode',   activeCls: 'text-amber-500' },
                { id: 'dark',   icon: 'moon',    label: 'Dark Mode',    activeCls: 'text-cyan-400' },
                { id: 'system', icon: 'monitor', label: 'System Theme', activeCls: 'text-emerald-500' },
              ].map(({ id, icon, label, activeCls }) => (
                <button
                  key={id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setTheme(id)}
                  title={label}
                  aria-label={label}
                  className={`p-1.5 rounded-lg transition-all duration-150 outline-none focus:outline-none ${
                    theme === id
                      ? `bg-gradient-to-b from-white to-[#faf4e7] dark:from-[#1f4232] dark:to-[#13291f] ${activeCls} border border-[#dfd2ba] dark:border-emerald-400/40 shadow-[0_2px_8px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.9)] dark:shadow-[0_0_14px_-2px_rgba(16,185,129,0.45),inset_0_1px_0_rgba(255,255,255,0.18)]`
                      : 'text-slate-500 dark:text-emerald-300/60 hover:text-slate-800 dark:hover:text-emerald-100 border border-transparent'
                  }`}
                >
                  <AppIcon name={icon} size={15} />
                </button>
              ))}
            </div>

            {/* ── AI Finance Assistant Header Trigger (shares drawer portal with floating Ask AI pill) ── */}
            <Suspense fallback={null}>
              <AIChat
                variant="header"
                open={aiChatOpen}
                onOpenChange={setAiChatOpen}
                hidden={activeView === 'ai-assistant'}
                currency={user.currency || 'BDT'}
                onTransactionCreated={(result) => {
                  handleTransactionSuccess(result);
                }}
                onBatchSaved={(result, idemKey) => {
                  setAiChatOpen(false);
                  handleBatchSaved(result, idemKey);
                }}
              />
            </Suspense>

            {/* ── Smart Notification Center (Bell Dropdown) ── */}
            <NotificationBell />

            {/* ── Refresh / Sync Icon ── */}
            <button
              onClick={() => { fetchDashboard(); fetchTransactions(); fetchRecommendations(); }}
              className="p-1.5 sm:p-2 hover:bg-[#efe8d8] dark:hover:bg-emerald-950/60 rounded-xl transition-colors shrink-0 outline-none focus:outline-none"
              title="Refresh"
            >
              <AppIcon name="refresh-cw" size={17} className={`text-gray-500 dark:text-emerald-300/80 ${loadingDashboard ? 'animate-spin' : ''}`} />
            </button>

            {/* ── Add Transaction button (hidden on mobile since bottom-right FAB is present) ── */}
            <button
              onClick={() => setShowTransactionModal(true)}
              className="mm-neon-btn hidden md:flex items-center gap-2 bg-gradient-to-b from-emerald-500 via-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white px-4 py-2 rounded-xl text-sm font-semibold transition-all flex-shrink-0 outline-none focus:outline-none"
            >
              <AppIcon name="plus" size={16} />
              <span>Add Transaction</span>
            </button>
          </div>
        </header>

        {/* Notification */}
        {notification && (
          <div className={`fixed top-4 right-4 z-50 px-4 py-3 rounded-xl shadow-lg text-white text-sm font-medium transition-all ${
            notification.type === 'error' ? 'bg-red-500' : 'bg-green-500'
          }`}>
            {notification.message}
          </div>
        )}

        {/* Content */}
        <main
          ref={mainRef}
          className={
            activeView === 'transactions'
              ? 'flex-1 min-h-0 flex flex-col overflow-hidden pb-[calc(var(--bottom-nav-h,64px)+max(0.75rem,env(safe-area-inset-bottom,0px))+2px)] md:overflow-auto md:pb-20'
              : 'flex-1 overflow-auto pb-[calc(8.5rem+env(safe-area-inset-bottom,0px))] md:pb-20'
          }
        >
          <GlobalAnnouncementBanner />
          <motion.div
            key={activeView}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
            className={
              activeView === 'transactions'
                ? 'flex-1 min-h-0 flex flex-col w-full max-w-[1550px] mx-auto px-3 pt-2 pb-1.5 md:px-6 md:py-4 md:space-y-4'
                : 'w-full max-w-[1550px] mx-auto px-3 sm:px-4 md:px-6 py-3 md:py-4 space-y-3 md:space-y-4'
            }
          >
          {largeInflowBanner && (() => {
            const sym = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[user.currency || 'BDT'] || '৳';
            return (
              <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 rounded-2xl bg-white dark:bg-[#121A17] border border-amber-300/60 dark:border-amber-500/35 text-xs">
                <span className="font-semibold text-gray-800 dark:text-emerald-50 mm-tabular">
                  {sym}{Number(largeInflowBanner.amount).toLocaleString('en-US')} received — classify for clean budgets:
                </span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleClassifyTransaction(largeInflowBanner.id, { flow_class: 'base_recurring', review_status: 'ok' })}
                    className="px-2.5 py-1 rounded-lg bg-[#10B981] text-[#052016] font-semibold"
                  >
                    Regular
                  </button>
                  <button
                    type="button"
                    onClick={() => handleClassifyTransaction(largeInflowBanner.id, { flow_class: 'earmarked_pass_through', review_status: 'ok' })}
                    className="px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-700/60 font-semibold"
                  >
                    Edu Fee / Separate
                  </button>
                  <button
                    type="button"
                    aria-label="Dismiss banner"
                    onClick={() => setLargeInflowBanner(null)}
                    className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-white"
                  >
                    <AppIcon name="x" size={14} />
                  </button>
                </div>
              </div>
            );
          })()}

          {activeView === 'dashboard' && (() => {
            const sym = { USD: '$', EUR: '€', GBP: '£', BDT: '৳', PKR: '₨' }[user.currency || 'BDT'] || '৳';
            const monthShortNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const activeMonthLabel = `${monthShortNames[(dashMonth - 1 + 12) % 12]} ${dashYear}`;

            const shiftDashMonth = (delta) => {
              const dt = new Date(dashYear, dashMonth - 1 + delta, 1);
              const nextM = dt.getMonth() + 1;
              const nextY = dt.getFullYear();
              userPickedPeriodRef.current = true;
              setAutoFallbackMonth(false);
              setDashScope('month');
              setDashMonth(nextM);
              setDashYear(nextY);
              setDashFilterActive(true);
              fetchDashboard({ month: nextM, year: nextY });
            };

            // Read-time Core classifier mirroring backend/ml/adaptive_budget.py (zero DB mutations)
            const isExcludedCoreFlow = (tx) => {
              if (!tx) return false;
              if (tx.flow_class === 'earmarked_pass_through' || tx.flow_class === 'debt_or_transfer') return true;
              if (tx.flow_class === 'base_recurring' || tx.flow_class === 'irregular_one_off') return false;
              const cat = String(tx.category || '').toLowerCase();
              const note = String(tx.note || '').toLowerCase();
              const combined = `${cat} ${note}`;
              if (cat === 'semester/exam fees' || cat === 'edu fee (separate)') return true;
              if (/(\bdhar\b|\bloan\b|bkash loan|nagad loan|payback|repay|\blend\b|\blent\b|borrow|\bowed\b|\bowe\b|transfer|ধার|লোন|পাওনা|দেনা|শোধ)/.test(note)) return true;
              if (/(\bedu\b|education|tuition\s*fee|semester|exam|registration|\breg\b|retake|admission|\bfee\b|\bfees\b|\bmeem\b|held[\s-]*for|form\s*fill|সেমিস্টার|পরীক্ষা|রেজিস্ট্রেশন|রিটেক|ভর্তি)/.test(combined)) {
                if (String(tx.type || '').toLowerCase() === 'income' && cat === 'tuition/part-time' && !note.includes('fee') && !note.includes('meem')) return false;
                return true;
              }
              if (cat === 'utilities' && Number(tx.amount || 0) >= 15000) return true;
              return false;
            };

            // Derive non-destructive Core view over active dashboardData
            let effectiveDashboard = dashboardData;
            let earmarkedInAmount = 0;
            if (dashboardData && dashFlowScope === 'core' && Array.isArray(transactions) && transactions.length > 0) {
              const targetM = dashboardData.current_month?.month || dashMonth;
              const targetY = dashboardData.current_month?.year || dashYear;
              const scopeRows = transactions.filter((tx) => {
                if (dashScope === 'all') return true;
                const d = new Date(tx.date);
                return !Number.isNaN(d.getTime()) && d.getFullYear() === targetY && (d.getMonth() + 1) === targetM;
              });
              if (scopeRows.length > 0) {
                let cInc = 0;
                let cExp = 0;
                const catMap = {};
                const weekMap = { 'W1 (1-7)': 0, 'W2 (8-14)': 0, 'W3 (15-21)': 0, 'W4 (22+)': 0 };
                scopeRows.forEach((tx) => {
                  const amt = Number(tx.amount || 0);
                  const excluded = isExcludedCoreFlow(tx);
                  if (excluded) {
                    if (tx.type === 'income') earmarkedInAmount += amt;
                    return;
                  }
                  if (tx.type === 'income') cInc += amt;
                  else {
                    cExp += amt;
                    const catName = tx.category || 'Other';
                    catMap[catName] = (catMap[catName] || 0) + amt;
                    const day = new Date(tx.date).getDate();
                    const wk = day <= 7 ? 'W1 (1-7)' : day <= 14 ? 'W2 (8-14)' : day <= 21 ? 'W3 (15-21)' : 'W4 (22+)';
                    weekMap[wk] += amt;
                  }
                });
                const cRate = cInc > 0 ? ((cInc - cExp) / cInc) * 100 : 0;
                const cBreakdown = Object.entries(catMap)
                  .sort((a, b) => b[1] - a[1])
                  .map(([category, amount]) => ({
                    category,
                    amount: Math.round(amount * 100) / 100,
                    percentage: cExp > 0 ? Math.round((amount / cExp) * 1000) / 10 : 0,
                  }));
                const cWeekly = dashScope === 'all'
                  ? (dashboardData.weekly_trend || [])
                  : Object.entries(weekMap).map(([week, amount]) => ({ week, amount: Math.round(amount * 100) / 100 }));
                effectiveDashboard = {
                  ...dashboardData,
                  current_month: {
                    ...dashboardData.current_month,
                    total_income: Math.round(cInc * 100) / 100,
                    total_expense: Math.round(cExp * 100) / 100,
                    period_net: Math.round((cInc - cExp) * 100) / 100,
                    savings_rate: Math.round(cRate * 100) / 100,
                  },
                  category_breakdown: cBreakdown,
                  weekly_trend: cWeekly,
                };
              }
            }

            const rawWarning = Array.isArray(dashboardData?.periodic_warnings) && dashboardData.periodic_warnings.length > 0
              ? dashboardData.periodic_warnings[0]
              : null;
            const warningDismissKey = rawWarning ? `${user?.id || 'anon'}:${rawWarning.id}:${rawWarning.expected_date}` : null;
            const showPeriodicWarning = rawWarning && warningDismissKey && !dismissedWarnings[warningDismissKey];
            const formatExpectedCycle = (w) => {
              if (!w?.expected_date) return '';
              const d = new Date(`${w.expected_date}T00:00:00`);
              const monYr = !Number.isNaN(d.getTime())
                ? d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
                : w.expected_date;
              if (w.source === 'manual' || Number(w.days_until) <= 1) {
                return `Expected ${monYr}`;
              }
              return `in ${w.days_until}d · ${monYr}`;
            };

            return (
            <>
              {/* ── Compact Upcoming Periodic Earmarked Banner (Desktop only; mobile routes into Smart Alert Center -> Info) ── */}
              {showPeriodicWarning && (
                <div className="hidden md:flex items-center justify-between gap-2 px-3 py-2.5 rounded-2xl bg-amber-50/90 dark:bg-[#121A17] border border-amber-200 dark:border-[#1F2D27] text-xs">
                  <button
                    type="button"
                    onClick={() => setActiveView('insights')}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left"
                  >
                    <Calendar size={15} strokeWidth={1.75} className="text-[#F97316] shrink-0" />
                    <span className="min-w-0 truncate text-amber-900 dark:text-[#DCE7E2] mm-tabular">
                      <strong>{rawWarning.title}</strong> · {formatExpectedCycle(rawWarning)} · Est. {sym}{Number(rawWarning.expected_min).toLocaleString('en-US')}–{sym}{Number(rawWarning.expected_max).toLocaleString('en-US')}
                    </span>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#F97316]/15 text-[#F97316] border border-[#F97316]/30 whitespace-nowrap">
                      Separate
                    </span>
                    <button
                      type="button"
                      aria-label="Dismiss upcoming fee banner"
                      onClick={() => {
                        const next = { ...dismissedWarnings, [warningDismissKey]: true };
                        setDismissedWarnings(next);
                        try { localStorage.setItem('mm_dismissed_periodic_warnings', JSON.stringify(next)); } catch {}
                      }}
                      className="p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-[#DCE7E2]"
                    >
                      <X size={14} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              )}

              {/* ── Mobile (< md): Slim 1-line Period bar + Core | All toggle ── */}
              <div className="md:hidden space-y-2">
                <div className="h-11 px-2 rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 min-w-0">
                    <button
                      type="button"
                      aria-label="Previous month"
                      onClick={() => shiftDashMonth(-1)}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 dark:text-[#DCE7E2] hover:bg-gray-100 dark:hover:bg-[#18221E]"
                    >
                      <ChevronLeft size={16} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDashMonthPicker(true)}
                      className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg text-xs font-bold text-gray-800 dark:text-[#DCE7E2] hover:bg-gray-100 dark:hover:bg-[#18221E] whitespace-nowrap"
                    >
                      <Calendar size={14} strokeWidth={1.75} className="text-[#10B981]" />
                      <span>{dashScope === 'all' ? (t('all_time') || 'All Time') : activeMonthLabel}</span>
                    </button>
                    <button
                      type="button"
                      aria-label="Next month"
                      onClick={() => shiftDashMonth(1)}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 dark:text-[#DCE7E2] hover:bg-gray-100 dark:hover:bg-[#18221E]"
                    >
                      <ChevronRight size={16} strokeWidth={1.75} />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-[#0B0F0E] border border-slate-200 dark:border-[#1F2D27]">
                      {[
                        { id: 'core', label: 'Core' },
                        { id: 'all', label: 'All' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDashFlowScope(opt.id)}
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                            dashFlowScope === opt.id
                              ? 'bg-[#10B981] text-[#052016]'
                              : 'text-gray-500 dark:text-[#8EA39A]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (dashScope === 'all') {
                          const nowD = new Date();
                          userPickedPeriodRef.current = true;
                          setAutoFallbackMonth(false);
                          setDashScope('month');
                          setDashFilterActive(false);
                          setDashMonth(nowD.getMonth() + 1);
                          setDashYear(nowD.getFullYear());
                          fetchDashboard(null);
                        } else {
                          userPickedPeriodRef.current = true;
                          setAutoFallbackMonth(false);
                          setDashScope('all');
                          setDashFilterActive(false);
                          fetchDashboard({ scope: 'all' });
                        }
                      }}
                      className={`px-2.5 h-8 rounded-xl text-[11px] font-semibold border transition-colors whitespace-nowrap ${
                        dashScope === 'all'
                          ? 'bg-[#10B981] text-[#052016] border-[#10B981]'
                          : 'bg-slate-50 dark:bg-[#0B0F0E] text-gray-600 dark:text-[#8EA39A] border-slate-200 dark:border-[#1F2D27]'
                      }`}
                    >
                      {t('all_time')}
                    </button>
                  </div>
                </div>
              </div>

              {/* Portaled mobile month-year picker sheet (16px inputs prevent iOS auto-zoom) */}
              {showDashMonthPicker && createPortal(
                <>
                  <div className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm" onClick={() => setShowDashMonthPicker(false)} aria-hidden="true" />
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Choose Dashboard Period"
                    className="fixed bottom-0 left-0 right-0 z-[80] mx-auto w-full max-w-md bg-white dark:bg-[#121A17] rounded-t-3xl border-t border-slate-200 dark:border-[#1F2D27] p-5 space-y-4"
                    style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 16px)' }}
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-bold text-gray-900 dark:text-[#DCE7E2]">Select Period</h3>
                      <button type="button" onClick={() => setShowDashMonthPicker(false)} className="p-1.5 rounded-lg text-gray-400">
                        <X size={18} />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <select
                        value={dashMonth}
                        onChange={(e) => {
                          const m = Number(e.target.value);
                          userPickedPeriodRef.current = true;
                          setAutoFallbackMonth(false);
                          setDashScope('month');
                          setDashMonth(m);
                          setDashFilterActive(true);
                          fetchDashboard({ month: m, year: dashYear });
                        }}
                        className="h-11 px-3 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-[16px] text-gray-900 dark:text-[#DCE7E2]"
                      >
                        {['January','February','March','April','May','June','July','August','September','October','November','December'].map((label, idx) => (
                          <option key={label} value={idx + 1}>{label}</option>
                        ))}
                      </select>
                      <select
                        value={dashYear}
                        onChange={(e) => {
                          const y = Number(e.target.value);
                          userPickedPeriodRef.current = true;
                          setAutoFallbackMonth(false);
                          setDashScope('month');
                          setDashYear(y);
                          setDashFilterActive(true);
                          fetchDashboard({ month: dashMonth, year: y });
                        }}
                        className="h-11 px-3 rounded-xl border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-[16px] text-gray-900 dark:text-[#DCE7E2]"
                      >
                        {[2024, 2025, 2026, 2027].map((y) => (
                          <option key={y} value={y}>{y}</option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowDashMonthPicker(false)}
                      className="w-full py-2.5 rounded-xl bg-[#10B981] text-[#052016] text-sm font-semibold"
                    >
                      Done
                    </button>
                  </div>
                </>,
                document.body
              )}

              {/* ── Desktop (>= md): Full Period Filter Bar (calm dark emerald tokens) ── */}
              <div className="hidden md:flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#121A17] px-4 py-2.5 rounded-2xl border border-slate-200 dark:border-[#1F2D27] shadow-xs">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600 dark:text-[#DCE7E2]">
                  <Calendar size={15} strokeWidth={1.75} className="text-[#10B981]" />
                  <span>{t('period_filter')}:</span>
                  {dashScope === 'all' ? (
                    <span className="px-2.5 py-0.5 rounded-full bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/30">
                      {t('all_time')}
                    </span>
                  ) : dashFilterActive ? (
                    <span className="px-2.5 py-0.5 rounded-full bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/30">
                      {autoFallbackMonth ? 'Latest Active: ' : ''}
                      {new Date(dashYear, dashMonth - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                    </span>
                  ) : (
                    <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-[#18221E] text-slate-600 dark:text-[#8EA39A] border border-transparent dark:border-[#1F2D27]">
                      {new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-[#0B0F0E] border border-slate-200 dark:border-[#1F2D27]">
                    {[{ id: 'core', label: 'Core' }, { id: 'all', label: 'All' }].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDashFlowScope(opt.id)}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                          dashFlowScope === opt.id ? 'bg-[#10B981] text-[#052016]' : 'text-gray-500 dark:text-[#8EA39A]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const nowD = new Date();
                      userPickedPeriodRef.current = true;
                      setAutoFallbackMonth(false);
                      setDashScope('month');
                      setDashFilterActive(false);
                      setDashMonth(nowD.getMonth() + 1);
                      setDashYear(nowD.getFullYear());
                      fetchDashboard(null);
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-xl border transition-all outline-none focus:outline-none ${
                      dashScope === 'month' && !dashFilterActive
                        ? 'bg-[#10B981] text-[#052016] border-[#10B981]'
                        : 'bg-[#f6f1e6] dark:bg-[#0B0F0E] text-slate-600 dark:text-[#8EA39A] border-[#e0d5be] dark:border-[#1F2D27] hover:border-[#10B981]/50'
                    }`}
                  >
                    {t('this_month')}
                  </button>

                  {dashboardData?.current_month?.latest_active_month && (
                    <button
                      type="button"
                      onClick={() => {
                        const lm = dashboardData.current_month.latest_active_month;
                        userPickedPeriodRef.current = true;
                        setAutoFallbackMonth(false);
                        setDashScope('month');
                        setDashMonth(lm.month);
                        setDashYear(lm.year);
                        setDashFilterActive(true);
                        fetchDashboard({ month: lm.month, year: lm.year });
                      }}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-xl border transition-all outline-none focus:outline-none ${
                        dashScope === 'month' && dashFilterActive &&
                        dashMonth === dashboardData.current_month.latest_active_month.month &&
                        dashYear === dashboardData.current_month.latest_active_month.year
                          ? 'bg-[#10B981] text-[#052016] border-[#10B981]'
                          : 'bg-[#f6f1e6] dark:bg-[#0B0F0E] text-slate-600 dark:text-[#8EA39A] border-[#e0d5be] dark:border-[#1F2D27] hover:border-[#10B981]/50'
                      }`}
                    >
                      {new Date(
                        dashboardData.current_month.latest_active_month.year,
                        dashboardData.current_month.latest_active_month.month - 1,
                        1
                      ).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      userPickedPeriodRef.current = true;
                      setAutoFallbackMonth(false);
                      setDashScope('all');
                      setDashFilterActive(false);
                      fetchDashboard({ scope: 'all' });
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-xl border transition-all outline-none focus:outline-none ${
                      dashScope === 'all'
                        ? 'bg-[#10B981] text-[#052016] border-[#10B981]'
                        : 'bg-[#f6f1e6] dark:bg-[#0B0F0E] text-slate-600 dark:text-[#8EA39A] border-[#e0d5be] dark:border-[#1F2D27] hover:border-[#10B981]/50'
                    }`}
                  >
                    {t('all_time')}
                  </button>

                  <select
                    value={dashMonth}
                    onChange={(e) => {
                      const m = Number(e.target.value);
                      userPickedPeriodRef.current = true;
                      setAutoFallbackMonth(false);
                      setDashScope('month');
                      setDashMonth(m);
                      setDashFilterActive(true);
                      fetchDashboard({ month: m, year: dashYear });
                    }}
                    className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-slate-700 dark:text-[#DCE7E2] focus:outline-none focus:ring-2 focus:ring-[#10B981]"
                  >
                    {[
                      'January', 'February', 'March', 'April', 'May', 'June',
                      'July', 'August', 'September', 'October', 'November', 'December'
                    ].map((label, idx) => (
                      <option key={label} value={idx + 1}>{label}</option>
                    ))}
                  </select>
                  <select
                    value={dashYear}
                    onChange={(e) => {
                      const y = Number(e.target.value);
                      userPickedPeriodRef.current = true;
                      setAutoFallbackMonth(false);
                      setDashScope('month');
                      setDashYear(y);
                      setDashFilterActive(true);
                      fetchDashboard({ month: dashMonth, year: y });
                    }}
                    className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#1F2D27] bg-white dark:bg-[#0B0F0E] text-slate-700 dark:text-[#DCE7E2] focus:outline-none focus:ring-2 focus:ring-[#10B981]"
                  >
                    {[2024, 2025, 2026, 2027].map((y) => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                  </select>
                </div>
              </div>

              <DashboardCards
                dashboardData={effectiveDashboard}
                currency={user.currency || 'USD'}
                flowScope={dashFlowScope}
                earmarkedInAmount={earmarkedInAmount}
                onOpenInsights={() => setActiveView('insights')}
                onOpenUntagged={() => setActiveView('transactions')}
              />
              <ExpenseCharts
                categoryBreakdown={(effectiveDashboard && effectiveDashboard.category_breakdown) || []}
                weeklyTrend={(effectiveDashboard && effectiveDashboard.weekly_trend) || []}
                monthlyIncome={
                  dashScope === 'all'
                    ? ((effectiveDashboard && effectiveDashboard.current_month && effectiveDashboard.current_month.total_income) || user.monthly_income || 0)
                    : ((effectiveDashboard && effectiveDashboard.current_month && effectiveDashboard.current_month.total_income) || user.monthly_income || 0)
                }
                currency={user.currency || 'USD'}
              />
              {/* Sleek single-line Insights status pill replacing bulky Dashboard panel */}
              {(() => {
                const count = insightsSummary
                  ? Number(insightsSummary.alert_count || 0)
                  : ((recommendations && Array.isArray(recommendations.alerts)) ? recommendations.alerts.length : 0);
                const hasCritical = insightsSummary?.active_alerts?.some((a) => a.severity === 'critical');
                const dotCls = hasCritical ? 'bg-[#F43F5E]' : count > 0 ? 'bg-[#F97316]' : 'bg-[#10B981]';
                const label = count > 0
                  ? `${count} alert${count !== 1 ? 's' : ''}`
                  : (t('all_clear') || 'All clear');
                return (
                  <button
                    type="button"
                    onClick={() => setActiveView('insights')}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-white dark:bg-[#121A17] border border-slate-200 dark:border-[#1F2D27] hover:border-[#10B981]/50 transition-colors text-left"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
                      <span className="text-sm font-semibold text-gray-800 dark:text-[#DCE7E2] truncate">
                        {label}
                      </span>
                      {insightsSummary?.safe_to_spend?.available && (
                        <span className="hidden sm:inline text-xs text-gray-500 dark:text-slate-400 mm-tabular">
                          · {t('safe_to_spend') || 'Safe to Spend'}: {insightsSummary.safe_to_spend.label}
                        </span>
                      )}
                    </span>
                    <span className="text-xs font-semibold text-[#10B981] whitespace-nowrap shrink-0">
                      {t('view_insights') || 'View Insights'} →
                    </span>
                  </button>
                );
              })()}
            </>
            );
          })()}

          {activeView === 'transactions' && (
            <TransactionHistory
              transactions={transactions}
              loading={loadingTransactions}
              onDelete={handleDeleteTransaction}
              onEdit={async (id, data) => {
                // Optimistic local update
                setTransactions(prev => {
                  const next = prev.map(t => t.id === id ? { ...t, ...data } : t);
                  saveAuthoritativeLedger(next, true, true);
                  return next;
                });
                updateCachedTransactions(list => list.map(t => t.id === id ? { ...t, ...data } : t));
                if (isHardOffline()) {
                  enqueue({ op: 'UPDATE', payload: { id, data } });
                  showNotification('Offline – Edit queued for sync');
                  return;
                }
                try {
                  await transactionsAPI.update(id, data);
                  fetchTransactions(true);
                  fetchDashboard();
                  fetchRecommendations();
                  showNotification('Transaction updated!');
                } catch {
                  enqueue({ op: 'UPDATE', payload: { id, data } });
                  showNotification('Offline – Edit queued for cloud sync');
                }
              }}
              onImport={async (payloads) => {
                const queueOfflineImport = () => {
                  const newItems = payloads.map(item => {
                    const entry = enqueue({ op: 'CREATE', payload: item });
                    return { id: entry.localId, ...item, _offlinePending: true };
                  });
                  setTransactions(prev => {
                    const next = [...newItems, ...prev];
                    saveAuthoritativeLedger(next);
                    return next;
                  });
                  updateCachedTransactions(list => [...newItems, ...list]);
                  newItems.forEach(item => updateCachedDashboard(item, 1));
                  fetchDashboard();
                  showNotification(`Offline – ${payloads.length} transaction(s) queued for sync`);
                  return { imported: payloads.length, skipped: 0, total: payloads.length, offline: true };
                };
                if (isHardOffline()) {
                  return queueOfflineImport();
                }
                let imported = 0;
                let skipped = 0;
                try {
                  const res = await transactionsAPI.batchCreate(payloads);
                  const created = Array.isArray(res?.data) ? res.data : [];
                  imported = created.length;
                  skipped = Math.max(0, payloads.length - imported);
                  clearUserHttpCaches();
                } catch (err) {
                  if (!err || !err.response || err.isOfflineError) {
                    return queueOfflineImport();
                  }
                  // Never fall back to un-deduplicated single-row creates on server errors
                  throw err;
                }
                fetchTransactions(true);
                fetchDashboard();
                fetchRecommendations();
                if (skipped > 0) {
                  showNotification(`${imported} imported, ${skipped} duplicate${skipped === 1 ? '' : 's'} skipped.`);
                } else {
                  showNotification(`Imported ${imported} transaction${imported === 1 ? '' : 's'} successfully!`);
                }
                return { imported, skipped, total: payloads.length, offline: false };
              }}
              onClearAll={handleClearAllTransactions}
              onClassify={handleClassifyTransaction}
              initialFilter={txNavFilter}
              currency={user.currency || 'USD'}
            />
          )}

          {activeView === 'budgets' && (
            <Suspense fallback={<ViewFallback />}>
              <BudgetsView
                currency={user.currency || 'BDT'}
                user={user}
                onUserUpdate={(updated) => {
                  setUser(updated);
                  localStorage.setItem('user', JSON.stringify(updated));
                  patchLocalVault((v) => ({ ...v, user_profile: { ...(v.user_profile || {}), ...updated } }));
                  scheduleVaultSnapshot();
                }}
              />
            </Suspense>
          )}

          {activeView === 'wallets' && (
            <Suspense fallback={<ViewFallback />}>
              <WalletsView currency={user.currency || 'BDT'} />
            </Suspense>
          )}

          {activeView === 'loans' && (
            <Suspense fallback={<ViewFallback />}>
              <LoansView currency={user.currency || 'BDT'} />
            </Suspense>
          )}

          {activeView === 'goals' && (
            <Suspense fallback={<ViewFallback />}>
              <GoalsView
                currency={user.currency || 'BDT'}
                onGoalDeposit={() => {
                  fetchDashboard();
                  fetchTransactions(true);
                  fetchRecommendations();
                  showNotification('Goal funded! Deducted from Net Balance.');
                }}
                onSync={() => {
                  fetchDashboard();
                  fetchTransactions(true);
                  fetchRecommendations();
                }}
              />
            </Suspense>
          )}

          {activeView === 'bills' && (
            <Suspense fallback={<ViewFallback />}>
              <BillsView
                currency={user.currency || 'BDT'}
                onBillPaid={() => {
                  fetchDashboard();
                  fetchTransactions(true);
                  fetchRecommendations();
                  showNotification('Bill status updated! Net Balance & expenses synchronized.');
                }}
                onSync={() => {
                  fetchDashboard();
                  fetchTransactions(true);
                  fetchRecommendations();
                }}
              />
            </Suspense>
          )}

          {activeView === 'reports' && (
            <Suspense fallback={<ViewFallback />}>
              <ReportsView currency={user.currency || 'BDT'} />
            </Suspense>
          )}

          {activeView === 'insights' && (
            <Suspense fallback={<ViewFallback />}>
              <InsightsView
                user={user}
                currency={user.currency || 'BDT'}
                initialPeriod={`${dashYear}-${String(dashMonth).padStart(2, '0')}`}
                onOpenAddTransaction={() => setShowTransactionModal(true)}
                onNavigate={(view, filter) => {
                  if (view === 'transactions' && filter) {
                    setTxNavFilter({ ...filter, _ts: Date.now() });
                  }
                  setActiveView(view);
                }}
              />
            </Suspense>
          )}

          {activeView === 'ai-assistant' && (
            <Suspense fallback={<ViewFallback />}>
              <AIAssistantView
                currency={user.currency || 'BDT'}
                onTransactionCreated={(result) => {
                  handleTransactionSuccess(result);
                }}
                onBatchSaved={handleBatchSaved}
              />
            </Suspense>
          )}

          {activeView === 'admin-panel' && user?.is_admin === true && (
            <Suspense fallback={<ViewFallback />}>
              <AdminPanelView user={user} />
            </Suspense>
          )}

          {activeView === 'settings' && (
            <Suspense fallback={<ViewFallback />}>
              <SettingsView
                user={user}
                onUpdate={(updated) => { setUser(updated); fetchDashboard(); fetchRecommendations(); }}
                onForceSync={async () => {
                  await syncPendingQueue();
                  await reconcileWithServerVault(user);
                  await Promise.all([fetchDashboard(), fetchTransactions(true), fetchRecommendations()]);
                }}
                onDataReset={() => {
                  setTransactions([]);
                  markVaultReset();
                  clearUserHttpCaches();
                  fetchDashboard();
                  fetchTransactions();
                  fetchRecommendations();
                }}
              />
            </Suspense>
          )}
          </motion.div>
        </main>
      </div>

      {/* Modals */}
      <TransactionModal
        isOpen={showTransactionModal}
        onClose={() => setShowTransactionModal(false)}
        onSuccess={handleTransactionSuccess}
        currency={user.currency || 'USD'}
      />
      <ProfileModal
        isOpen={showProfileModal}
        onClose={() => setShowProfileModal(false)}
        user={user}
        onUpdate={(updated) => {
          setUser(updated);
          patchLocalVault((v) => ({ ...v, user_profile: { ...(v.user_profile || {}), ...updated } }));
          scheduleVaultSnapshot();
          showNotification('Profile updated!');
        }}
      />

      {/* PWA — offline status bar (sticks to top of viewport) */}
      <OfflineBar />

      {/* PWA — install prompt banner (slides up from bottom) */}
      <InstallBanner />
      {/* Mobile Bottom Navigation */}
      <BottomNav activeView={activeView} onNavigate={setActiveView} onLogout={handleLogout} isAdmin={user?.is_admin === true} />
      {/* Accept Admin Invite Portal Confirmation (authenticated users arriving with ?admin_invite=<token>) */}
      {pendingAdminInvite && createPortal(
        <div className="fixed inset-0 z-[85] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-2xl border border-[#1F2D27] bg-[#121A17] p-5 sm:p-6 space-y-4 shadow-2xl text-[#DCE7E2]"
          >
            <div className="flex items-start gap-3">
              <span className="w-10 h-10 rounded-xl border border-[#10B981]/35 bg-[#10B981]/15 text-[#10B981] flex items-center justify-center shrink-0">
                <ShieldCheck size={20} strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-bold tracking-tight">
                  {t('admin_accept_title') || 'Accept Admin Access'}
                </h2>
                <p className="text-xs sm:text-sm text-[#8EA39A] mt-1">
                  {t('admin_accept_sub') || 'You opened a single-use Money Manager AI Admin Panel invitation. Confirm to activate admin access for your signed-in account.'}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-[#18221E] bg-[#0B0F0E] px-3.5 py-2.5 text-xs">
              <span className="text-[#8EA39A]">Signed in as: </span>
              <span className="font-semibold text-[#DCE7E2]">{user.email}</span>
            </div>

            {adminInviteError && (
              <div className="rounded-xl border border-[#F43F5E]/35 bg-[#F43F5E]/10 px-3.5 py-2.5 text-xs text-[#F43F5E]">
                {adminInviteError}
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={acceptingAdminInvite}
                onClick={clearPendingAdminInvite}
                className="flex-1 min-h-[44px] rounded-xl border border-[#1F2D27] bg-[#18221E] text-sm font-semibold text-[#DCE7E2] disabled:opacity-50"
              >
                {t('dismiss') || 'Dismiss'}
              </button>
              <button
                type="button"
                disabled={acceptingAdminInvite}
                onClick={handleAcceptAdminInvite}
                className="flex-1 min-h-[44px] rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-sm font-bold transition-colors disabled:opacity-60"
              >
                {acceptingAdminInvite ? 'Activating…' : (t('admin_accept_btn') || 'Accept Admin Access')}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
      {/* Side-by-side floating action pair (Ask AI pill + Quick-Add circle on mobile; Ask AI pill only on md+) */}
      {(() => {
        const showAiPill = activeView !== 'ai-assistant';
        const hideFab = activeView === 'admin-panel' || fabHiddenByScroll || hasOpenOverlay || showTransactionModal || showProfileModal || sidebarOpen || aiChatOpen || Boolean(undoToast);
        const showTip = showAiPill && !aiTipDismissed && !hideFab;
        const aiAriaLabel = lang === 'bn' ? 'AI জিজ্ঞাসা করুন' : 'Ask AI Assistant';
        const addAriaLabel = t('add_transaction_label') || 'Add Transaction';
        return (
          <div
            aria-hidden={hideFab}
            className={`fixed right-4 sm:right-6 z-30 flex items-center gap-2.5 ${activeView === 'transactions' ? 'mm-fab-anchor-above-pager' : 'mm-fab-anchor'} transition-all duration-200 ease-out ${
              hideFab ? 'opacity-0 translate-y-4 pointer-events-none' : 'opacity-100 translate-y-0'
            }`}
          >
            {showAiPill && (
              <div className="relative">
                {showTip && (
                  <div
                    role="status"
                    className="absolute bottom-full right-0 mb-2 flex items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-[#131F1B]/95 px-2.5 py-1.5 text-[11px] font-medium text-emerald-50 shadow-lg backdrop-blur-md whitespace-nowrap"
                  >
                    <span>{t('ai_fab_tip') || 'Try: নাস্তা ৩৫০৳ বিকাশ'}</span>
                    <button
                      type="button"
                      onClick={dismissAiTip}
                      aria-label="Dismiss AI tip"
                      tabIndex={hideFab ? -1 : 0}
                      className="rounded-md p-0.5 text-emerald-200/75 hover:bg-white/10 hover:text-white transition-colors outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                    >
                      <X size={12} strokeWidth={2.5} aria-hidden="true" />
                    </button>
                  </div>
                )}
                <div className="relative p-[1px] rounded-full bg-[linear-gradient(135deg,rgba(16,185,129,0.52),rgba(34,211,238,0.48),rgba(167,139,250,0.48))] shadow-[0_8px_24px_rgba(0,0,0,0.34)]">
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-[2px] rounded-full border border-emerald-400/45 opacity-0 mm-ai-ring-once"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      dismissAiTip();
                      setAiChatOpen(true);
                    }}
                    tabIndex={hideFab ? -1 : 0}
                    aria-label={aiAriaLabel}
                    style={{ touchAction: 'manipulation' }}
                    className="relative h-11 min-h-[44px] px-3.5 md:h-12 md:min-h-[48px] md:px-4 rounded-full bg-[#131F1B]/[0.92] backdrop-blur-md text-white text-[12.5px] md:text-[13px] font-semibold tracking-tight flex items-center gap-1.5 md:gap-2 whitespace-nowrap active:scale-95 transition-transform outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B0F0E]"
                  >
                    <Sparkles
                      size={16}
                      strokeWidth={2}
                      className="text-[#34D399] shrink-0 mm-ai-sparkle-once"
                      aria-hidden="true"
                    />
                    <span>{t('ask_ai') || 'Ask AI'}</span>
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowTransactionModal(true)}
              tabIndex={hideFab ? -1 : 0}
              aria-label={addAriaLabel}
              style={{ touchAction: 'manipulation' }}
              className="md:hidden h-12 w-12 rounded-full bg-[#10B981] hover:bg-[#34D399] text-[#052016] shadow-[0_6px_20px_rgba(16,185,129,0.28)] flex items-center justify-center shrink-0 active:scale-95 transition-transform outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B0F0E]"
            >
              <Plus size={22} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </div>
        );
      })()}
      {/* 6-second Undo Toast after batch voice/text save */}
      {undoToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed left-4 right-4 sm:left-auto sm:right-6 z-[70] mm-fab-anchor flex items-center justify-between gap-3 rounded-2xl border border-emerald-400/35 bg-[#121A17]/95 px-4 py-3 text-sm text-white shadow-2xl backdrop-blur-md"
        >
          <span className="font-medium">
            Saved {undoToast.count} {undoToast.count === 1 ? 'entry' : 'entries'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={undoing}
              onClick={handleUndoBatch}
              className="rounded-lg bg-emerald-500/20 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/30 transition-colors disabled:opacity-50"
            >
              {undoing ? 'Undoing…' : 'Undo'}
            </button>
            <button
              type="button"
              onClick={() => {
                if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
                setUndoToast(null);
              }}
              aria-label="Dismiss undo notification"
              className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      <ToastContainer />
    </div>
    </NotificationProvider>
    </MotionConfig>
  );
}
