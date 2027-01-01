import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  ShieldCheck,
  Users,
  ArrowLeftRight,
  Sparkles,
  Database,
  Copy,
  Check,
  Mail,
  UserMinus,
  UserPlus,
  RefreshCw,
  AlertCircle,
  Clock,
  CheckCircle2,
  XCircle,
  Lock,
  Trash2,
  Ban,
  Megaphone,
  Flag,
  History,
  X,
} from 'lucide-react';
import { adminAPI, announcementAPI } from '../api/client';
import { useI18n } from '../i18n/I18nContext';

function formatShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function StatusPill({ status }) {
  const styles = {
    pending: 'bg-[#F97316]/10 text-[#F97316] border-[#F97316]/25',
    open: 'bg-[#F97316]/10 text-[#F97316] border-[#F97316]/25',
    accepted: 'bg-[#10B981]/10 text-[#10B981] border-[#10B981]/25',
    resolved: 'bg-[#10B981]/10 text-[#10B981] border-[#10B981]/25',
    revoked: 'bg-[#F43F5E]/10 text-[#F43F5E] border-[#F43F5E]/25',
    dismissed: 'bg-[#8EA39A]/10 text-[#8EA39A] border-[#1F2D27]',
    expired: 'bg-[#8EA39A]/10 text-[#8EA39A] border-[#1F2D27]',
  };
  const Icon = status === 'accepted' || status === 'resolved'
    ? CheckCircle2
    : status === 'pending' || status === 'open'
    ? Clock
    : XCircle;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold capitalize ${styles[status] || styles.expired}`}>
      <Icon size={12} strokeWidth={1.75} />
      {status}
    </span>
  );
}

function isSuperAdminRecord(u) {
  if (!u) return false;
  return Boolean(
    u.is_super_admin === true ||
    u.super_admin === true ||
    String(u.role || '').trim().toLowerCase() === 'super_admin'
  );
}

function isAdminRecord(u) {
  if (!u) return false;
  return Boolean(
    isSuperAdminRecord(u) ||
    u.is_admin === true ||
    String(u.role || '').trim().toLowerCase() === 'admin'
  );
}

function RoleBadge({ isSuperAdmin, isAdmin, role }) {
  const normRole = String(role || '').trim().toLowerCase();
  if (isSuperAdmin || normRole === 'super_admin') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#10B981]/40 bg-[#10B981]/15 text-[#10B981] text-[11px] font-semibold whitespace-nowrap">
        <ShieldCheck size={12} strokeWidth={1.75} />
        Super Admin
      </span>
    );
  }
  if (isAdmin || normRole === 'admin') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#14B8A6]/35 bg-[#14B8A6]/12 text-[#14B8A6] text-[11px] font-semibold whitespace-nowrap">
        <ShieldCheck size={12} strokeWidth={1.75} />
        Admin
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-[#1F2D27] bg-[#18221E] text-[#8EA39A] text-[11px] font-medium whitespace-nowrap">
      User
    </span>
  );
}

export default function AdminPanelView({ user }) {
  const { t } = useI18n();
  const [directorySuperAdmin, setDirectorySuperAdmin] = useState(false);
  const isSuperAdmin = Boolean(isSuperAdminRecord(user) || directorySuperAdmin);

  const [activeTab, setActiveTab] = useState('users'); // users | announcements | flags | audit
  const [stats, setStats] = useState(null);
  const [users, setUsers] = useState([]);
  const [invites, setInvites] = useState([]);
  const [flags, setFlags] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  // Invite form (Super Admin)
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [inviteResult, setInviteResult] = useState(null);
  const [copied, setCopied] = useState(false);

  // Announcement form (Admin & Super Admin)
  const [activeAnnouncement, setActiveAnnouncement] = useState(null);
  const [annMessage, setAnnMessage] = useState('');
  const [annLevel, setAnnLevel] = useState('info');
  const [savingAnn, setSavingAnn] = useState(false);

  // User actions
  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revoking, setRevoking] = useState(false);
  const [promotingId, setPromotingId] = useState(null);
  const [suspendingId, setSuspendingId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // Flag modal (Regular Admin / Super Admin)
  const [flagTarget, setFlagTarget] = useState(null);
  const [flagReason, setFlagReason] = useState('');
  const [flagging, setFlagging] = useState(false);
  const [resolvingFlagId, setResolvingFlagId] = useState(null);

  const notifyBannerUpdated = () => {
    window.dispatchEvent(new CustomEvent('mm-announcement-updated'));
  };

  const loadData = useCallback(async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const [statsRes, usersRes, annRes] = await Promise.all([
        adminAPI.stats(),
        adminAPI.users(),
        announcementAPI.getActive().catch(() => ({ data: { active: false, announcement: null } })),
      ]);
      const rows = Array.isArray(usersRes.data) ? usersRes.data : [];
      setStats(statsRes.data);
      setUsers(rows);

      const ann = annRes?.data?.active ? annRes.data.announcement : null;
      setActiveAnnouncement(ann);
      if (ann && !silent) {
        setAnnMessage(ann.message || '');
        setAnnLevel(ann.level === 'warning' ? 'warning' : 'info');
      }

      const myEmail = String(user?.email || '').trim().toLowerCase();
      const selfRow = myEmail ? rows.find((r) => String(r.email || '').trim().toLowerCase() === myEmail) : null;
      const effectiveSA = Boolean(isSuperAdminRecord(user) || isSuperAdminRecord(selfRow));
      setDirectorySuperAdmin(isSuperAdminRecord(selfRow));

      if (effectiveSA) {
        const [invitesRes, flagsRes, logsRes] = await Promise.all([
          adminAPI.listInvites().catch(() => null),
          adminAPI.listFlags().catch(() => null),
          adminAPI.auditLogs(100).catch(() => null),
        ]);
        if (invitesRes) setInvites(Array.isArray(invitesRes.data) ? invitesRes.data : []);
        if (flagsRes) setFlags(Array.isArray(flagsRes.data) ? flagsRes.data : []);
        if (logsRes) setAuditLogs(Array.isArray(logsRes.data) ? logsRes.data : []);
      }
    } catch (err) {
      const msg = err?.response?.data?.detail || 'Failed to load admin panel.';
      setError(typeof msg === 'string' ? msg : 'Failed to load admin panel.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // If a Regular Admin somehow had a Super-Admin tab active, snap back safely
  useEffect(() => {
    if (!isSuperAdmin && (activeTab === 'flags' || activeTab === 'audit')) {
      setActiveTab('users');
    }
  }, [isSuperAdmin, activeTab]);

  useEffect(() => {
    if (!revokeTarget && !deleteTarget && !flagTarget) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (!revoking && revokeTarget) setRevokeTarget(null);
        if (!deleting && deleteTarget) setDeleteTarget(null);
        if (!flagging && flagTarget) setFlagTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [revokeTarget, revoking, deleteTarget, deleting, flagTarget, flagging]);

  const sendInvite = async (targetEmail) => {
    const clean = (targetEmail || '').trim().toLowerCase();
    if (!clean || !clean.includes('@')) {
      setInviteError('Please enter a valid email address.');
      return;
    }
    setInviting(true);
    setInviteError('');
    setInviteResult(null);
    setCopied(false);
    try {
      const res = await adminAPI.createInvite(clean);
      setInviteResult(res.data);
      setInviteEmail('');
      await loadData({ silent: true });
    } catch (err) {
      const msg = err?.response?.data?.detail || 'Could not create admin invite.';
      setInviteError(typeof msg === 'string' ? msg : 'Could not create admin invite.');
    } finally {
      setInviting(false);
    }
  };

  const handleCopyLink = async () => {
    const url = inviteResult?.invite_url;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  const handlePromote = async (targetUser) => {
    setPromotingId(targetUser.id);
    setActionNotice('');
    setError('');
    try {
      await adminAPI.promoteAdmin(targetUser.id);
      setActionNotice(`Promoted ${targetUser.email} to Admin.`);
      await loadData({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not promote user.');
    } finally {
      setPromotingId(null);
    }
  };

  const handleToggleSuspend = async (targetUser) => {
    const nextSuspended = !Boolean(targetUser.is_suspended);
    setSuspendingId(targetUser.id);
    setActionNotice('');
    setError('');
    try {
      await adminAPI.setSuspended(targetUser.id, nextSuspended);
      setActionNotice(
        nextSuspended
          ? `Suspended ${targetUser.email}. They are blocked from signing in.`
          : `Unsuspended ${targetUser.email}.`
      );
      await loadData({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not update suspension status.');
    } finally {
      setSuspendingId(null);
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    setActionNotice('');
    try {
      await adminAPI.revokeAdmin(revokeTarget.id);
      setActionNotice(`Demoted ${revokeTarget.email} to User.`);
      setRevokeTarget(null);
      await loadData({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not revoke admin access.');
      setRevokeTarget(null);
    } finally {
      setRevoking(false);
    }
  };

  const confirmDeleteUser = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setActionNotice('');
    try {
      await adminAPI.deleteUser(deleteTarget.id);
      setActionNotice(`Deleted account ${deleteTarget.email}.`);
      setDeleteTarget(null);
      await loadData({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not delete user account.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const handlePostAnnouncement = async (e) => {
    e.preventDefault();
    const msg = annMessage.trim();
    if (!msg) return;
    setSavingAnn(true);
    setError('');
    setActionNotice('');
    try {
      const res = await adminAPI.postAnnouncement({ message: msg, level: annLevel, is_active: true });
      setActiveAnnouncement(res.data);
      setActionNotice('Global announcement banner published.');
      notifyBannerUpdated();
      await loadData({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not publish announcement.');
    } finally {
      setSavingAnn(false);
    }
  };

  const handleClearAnnouncement = async () => {
    setSavingAnn(true);
    setError('');
    setActionNotice('');
    try {
      await adminAPI.clearAnnouncement();
      setActiveAnnouncement(null);
      setAnnMessage('');
      setActionNotice('Global announcement banner cleared.');
      notifyBannerUpdated();
      await loadData({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not clear announcement.');
    } finally {
      setSavingAnn(false);
    }
  };

  const handleSubmitFlag = async (e) => {
    e.preventDefault();
    if (!flagTarget) return;
    const reason = flagReason.trim();
    if (reason.length < 3) {
      setError('Please enter a short reason (at least 3 characters).');
      return;
    }
    setFlagging(true);
    setError('');
    setActionNotice('');
    try {
      await adminAPI.createFlag({ target_user_id: flagTarget.id, reason });
      setActionNotice(`Flagged ${flagTarget.email} for Super Admin review.`);
      setFlagTarget(null);
      setFlagReason('');
      await loadData({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not submit flag.');
    } finally {
      setFlagging(false);
    }
  };

  const handleFlagAction = async (flagId, action) => {
    setResolvingFlagId(flagId);
    setError('');
    setActionNotice('');
    try {
      await adminAPI.resolveFlag(flagId, action);
      setActionNotice(
        action === 'suspend'
          ? 'User suspended and flag resolved.'
          : action === 'resolve'
          ? 'Flag marked resolved.'
          : 'Flag dismissed.'
      );
      await loadData({ silent: true });
    } catch (err) {
      setError(err?.response?.data?.detail || 'Could not update flag.');
    } finally {
      setResolvingFlagId(null);
    }
  };

  const openFlagCount = Number(stats?.open_flags || flags.filter((f) => f.status === 'open').length || 0);
  const geminiCalls = Number(stats?.ai_usage?.gemini || 0);
  const groqCalls = Number(stats?.ai_usage?.groq || 0);

  const kpis = [
    {
      label: t('admin_total_users') || 'Total Users',
      value: stats ? stats.total_users.toLocaleString() : '—',
      sub: stats
        ? `+${stats.new_signups_7d} in 7d${stats.suspended_users ? ` · ${stats.suspended_users} banned` : ''}`
        : 'Accounts registered',
      icon: Users,
      tint: 'text-[#14B8A6] bg-[#14B8A6]/12 border-[#14B8A6]/25',
    },
    {
      label: t('admin_total_tx') || 'Total Transactions',
      value: stats ? stats.total_transactions.toLocaleString() : '—',
      sub: 'Metadata count only',
      icon: ArrowLeftRight,
      tint: 'text-[#10B981] bg-[#10B981]/12 border-[#10B981]/25',
    },
    {
      label: 'AI Provider Usage',
      value: stats ? `${geminiCalls + groqCalls}` : '—',
      sub: stats ? `Gemini ${geminiCalls} · Groq ${groqCalls}` : 'Calls tracked',
      icon: Sparkles,
      tint: 'text-[#F97316] bg-[#F97316]/12 border-[#F97316]/25',
    },
    {
      label: t('admin_db_health') || 'DB Health',
      value: stats ? (stats.db_status === 'healthy' ? 'Healthy' : stats.db_status) : '—',
      sub: stats ? `${stats.db_dialect} · ${stats.active_ai_provider} primary` : 'Database status',
      icon: Database,
      tint: 'text-[#10B981] bg-[#10B981]/12 border-[#10B981]/25',
    },
  ];

  const tabs = [
    { id: 'users', label: 'Users & Health', icon: Users },
    { id: 'announcements', label: 'Announcements', icon: Megaphone },
    ...(isSuperAdmin
      ? [
          { id: 'flags', label: 'Flagged Reports', icon: Flag, badge: openFlagCount },
          { id: 'audit', label: 'Audit Log', icon: History },
        ]
      : []),
  ];

  return (
    <div className="space-y-5 pb-24 md:pb-10 text-[#DCE7E2]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#DCE7E2]">
              {t('admin_panel') || 'Admin Panel'}
            </h1>
            <RoleBadge
              isSuperAdmin={isSuperAdmin}
              isAdmin={Boolean(user?.is_admin || directorySuperAdmin)}
              role={isSuperAdmin ? 'super_admin' : user?.role}
            />
          </div>
          <p className="text-xs sm:text-sm text-[#8EA39A] mt-1">
            Privacy-by-Design RBAC — metadata only, never exposes notes, balances, or passwords.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadData({ silent: true })}
          disabled={refreshing || loading}
          className="inline-flex items-center gap-2 min-h-[40px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#121A17] hover:bg-[#18221E] text-xs font-semibold text-[#DCE7E2] transition-colors disabled:opacity-50"
        >
          <RefreshCw size={15} strokeWidth={1.75} className={refreshing ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 p-3.5 rounded-xl border border-[#F43F5E]/35 bg-[#F43F5E]/10 text-[#F43F5E] text-sm">
          <AlertCircle size={18} strokeWidth={1.75} className="shrink-0 mt-0.5" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError('')} className="p-0.5 hover:bg-white/10 rounded">
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      )}

      {actionNotice && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl border border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981] text-sm">
          <CheckCircle2 size={18} strokeWidth={1.75} className="shrink-0" />
          <span className="flex-1">{actionNotice}</span>
          <button type="button" onClick={() => setActionNotice('')} className="p-0.5 hover:bg-white/10 rounded">
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      )}

      {/* System Health & AI Stats Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {kpis.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className="rounded-2xl border border-[#1F2D27] bg-[#121A17] p-3.5 sm:p-4 flex flex-col justify-between min-w-0"
            >
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-[11px] sm:text-xs font-medium text-[#8EA39A] leading-tight">
                  {item.label}
                </span>
                <span className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${item.tint}`}>
                  <Icon size={16} strokeWidth={1.75} />
                </span>
              </div>
              <div className="text-xl sm:text-2xl font-bold tracking-tight tabular-nums text-[#DCE7E2] truncate">
                {loading ? '…' : item.value}
              </div>
              <div className="text-[11px] text-[#8EA39A] mt-1 truncate">{item.sub}</div>
            </div>
          );
        })}
      </div>

      {/* RBAC Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap border transition-colors shrink-0 ${
                active
                  ? 'bg-[#10B981] border-[#10B981] text-[#052016]'
                  : 'bg-[#121A17] border-[#1F2D27] text-[#8EA39A] hover:text-[#DCE7E2] hover:bg-[#18221E]'
              }`}
            >
              <Icon size={14} strokeWidth={1.75} />
              <span>{tab.label}</span>
              {typeof tab.badge === 'number' && tab.badge > 0 && (
                <span className={`ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold tabular-nums ${
                  active ? 'bg-[#052016]/20 text-[#052016]' : 'bg-[#F97316]/20 text-[#F97316]'
                }`}>
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB: USERS & INVITES */}
      {activeTab === 'users' && (
        <div className="space-y-5">
          {isSuperAdmin && (
            <section className="rounded-2xl border border-[#1F2D27] bg-[#121A17] p-4 sm:p-5 space-y-4">
              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl border border-[#10B981]/30 bg-[#10B981]/12 text-[#10B981] flex items-center justify-center shrink-0">
                  <Mail size={18} strokeWidth={1.75} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-semibold text-[#DCE7E2]">
                    {t('admin_invite_title') || 'Invite as Admin'}
                  </h2>
                  <p className="text-xs text-[#8EA39A] mt-0.5">
                    Sends a single-use 24-hour invite link with a copyable fallback URL.
                  </p>
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendInvite(inviteEmail);
                }}
                className="flex flex-col sm:flex-row gap-2.5"
              >
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => {
                    setInviteEmail(e.target.value);
                    if (inviteError) setInviteError('');
                  }}
                  placeholder="teammate@example.com"
                  className="flex-1 min-w-0 min-h-[44px] px-3.5 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-base sm:text-sm text-[#DCE7E2] placeholder-[#8EA39A]/60 focus:outline-none focus:border-[#10B981]"
                />
                <button
                  type="submit"
                  disabled={inviting}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-sm font-bold transition-colors disabled:opacity-60 shrink-0"
                >
                  <UserPlus size={16} strokeWidth={1.75} />
                  <span>{inviting ? 'Creating…' : (t('admin_send_invite') || 'Send Invite')}</span>
                </button>
              </form>

              {inviteError && (
                <p className="text-xs text-[#F43F5E] flex items-center gap-1.5">
                  <AlertCircle size={14} strokeWidth={1.75} />
                  {inviteError}
                </p>
              )}

              {inviteResult && (
                <div className="rounded-xl border border-[#1F2D27] bg-[#0B0F0E] p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[#DCE7E2]">
                      Invite created for <span className="text-[#10B981]">{inviteResult.email}</span>
                    </div>
                    {inviteResult.email_sent ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#10B981]/30 bg-[#10B981]/12 text-[#10B981] text-[11px] font-semibold">
                        <CheckCircle2 size={12} strokeWidth={1.75} />
                        Email sent
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#F97316]/30 bg-[#F97316]/12 text-[#F97316] text-[11px] font-semibold">
                        <AlertCircle size={12} strokeWidth={1.75} />
                        Copy link manually
                      </span>
                    )}
                  </div>
                  {!inviteResult.email_sent && inviteResult.email_error && (
                    <p className="text-[11px] text-[#8EA39A]">{inviteResult.email_error}</p>
                  )}
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      readOnly
                      value={inviteResult.invite_url}
                      onFocus={(e) => e.target.select()}
                      className="flex-1 min-w-0 min-h-[40px] px-3 rounded-lg border border-[#1F2D27] bg-[#121A17] text-xs font-mono text-[#DCE7E2]"
                    />
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-lg border border-[#10B981]/40 bg-[#10B981]/15 hover:bg-[#10B981]/25 text-[#10B981] text-xs font-semibold shrink-0"
                    >
                      {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
                      <span>{copied ? 'Copied!' : 'Copy Link'}</span>
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* User Directory */}
          <section className="rounded-2xl border border-[#1F2D27] bg-[#121A17] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#18221E] flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm sm:text-base font-semibold text-[#DCE7E2]">User Directory</h2>
                <p className="text-[11px] text-[#8EA39A]">
                  {isSuperAdmin
                    ? 'Full RBAC controls: Promote/Demote, Suspend/Unsuspend, and Delete.'
                    : 'Read-only metadata directory. Flag suspicious accounts for Super Admin review.'}
                </p>
              </div>
              <span className="inline-flex items-center gap-1 text-[11px] text-[#8EA39A] font-medium shrink-0">
                <Lock size={12} strokeWidth={1.75} />
                {users.length} accounts
              </span>
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#18221E] text-[11px] uppercase tracking-wider text-[#8EA39A] bg-[#0B0F0E]/50">
                    <th className="py-3 px-4 font-semibold">User</th>
                    <th className="py-3 px-4 font-semibold">Joined</th>
                    <th className="py-3 px-4 font-semibold text-right">Transactions</th>
                    <th className="py-3 px-4 font-semibold">Role / Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#18221E]">
                  {loading ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-sm text-[#8EA39A]">Loading users…</td>
                    </tr>
                  ) : users.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-sm text-[#8EA39A]">No users found.</td>
                    </tr>
                  ) : (
                    users.map((u) => {
                      const rowIsSA = isSuperAdminRecord(u);
                      const rowIsAdmin = isAdminRecord(u);
                      const rowSuspended = Boolean(u.is_suspended);
                      return (
                        <tr key={u.id} className="hover:bg-[#18221E]/45 transition-colors">
                          <td className="py-3 px-4">
                            <div className="text-sm font-semibold text-[#DCE7E2]">{u.full_name || 'Unnamed User'}</div>
                            <div className="text-xs text-[#8EA39A]">{u.email}</div>
                          </td>
                          <td className="py-3 px-4 text-xs text-[#8EA39A] whitespace-nowrap">
                            {formatShortDate(u.created_at)}
                          </td>
                          <td className="py-3 px-4 text-sm font-semibold tabular-nums text-right text-[#DCE7E2]">
                            {u.transaction_count.toLocaleString()}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <RoleBadge isSuperAdmin={rowIsSA} isAdmin={rowIsAdmin} role={u.role} />
                              {rowSuspended && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#F43F5E]/40 bg-[#F43F5E]/15 text-[#F43F5E] text-[10px] font-semibold">
                                  <Ban size={10} strokeWidth={2} />
                                  Suspended
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {rowIsSA ? (
                              <span className="text-[11px] text-[#8EA39A]">Protected</span>
                            ) : isSuperAdmin ? (
                              <div className="inline-flex items-center gap-1.5">
                                {rowIsAdmin ? (
                                  <button
                                    type="button"
                                    onClick={() => setRevokeTarget(u)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#F97316]/35 bg-[#F97316]/10 hover:bg-[#F97316]/20 text-[#F97316] text-xs font-semibold"
                                  >
                                    <UserMinus size={13} strokeWidth={1.75} />
                                    Demote
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={promotingId === u.id}
                                    onClick={() => handlePromote(u)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#10B981]/35 bg-[#10B981]/12 hover:bg-[#10B981]/22 text-[#10B981] text-xs font-semibold disabled:opacity-50"
                                  >
                                    <UserPlus size={13} strokeWidth={1.75} />
                                    {promotingId === u.id ? '…' : 'Promote'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={suspendingId === u.id}
                                  onClick={() => handleToggleSuspend(u)}
                                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold disabled:opacity-50 ${
                                    rowSuspended
                                      ? 'border-[#14B8A6]/35 bg-[#14B8A6]/12 text-[#14B8A6] hover:bg-[#14B8A6]/20'
                                      : 'border-[#F43F5E]/30 bg-[#F43F5E]/10 text-[#F43F5E] hover:bg-[#F43F5E]/20'
                                  }`}
                                >
                                  <Ban size={13} strokeWidth={1.75} />
                                  {suspendingId === u.id ? '…' : rowSuspended ? 'Unsuspend' : 'Suspend'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget(u)}
                                  className="inline-flex items-center justify-center p-1.5 rounded-lg border border-[#F43F5E]/30 bg-[#F43F5E]/10 hover:bg-[#F43F5E]/20 text-[#F43F5E]"
                                  title="Delete user"
                                  aria-label={`Delete ${u.email}`}
                                >
                                  <Trash2 size={13} strokeWidth={1.75} />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => { setFlagTarget(u); setFlagReason(''); }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#F97316]/35 bg-[#F97316]/10 hover:bg-[#F97316]/20 text-[#F97316] text-xs font-semibold"
                              >
                                <Flag size={13} strokeWidth={1.75} />
                                Flag for Review
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-[#18221E]">
              {loading ? (
                <div className="py-8 text-center text-sm text-[#8EA39A]">Loading users…</div>
              ) : users.length === 0 ? (
                <div className="py-8 text-center text-sm text-[#8EA39A]">No users found.</div>
              ) : (
                users.map((u) => {
                  const rowIsSA = isSuperAdminRecord(u);
                  const rowIsAdmin = isAdminRecord(u);
                  const rowSuspended = Boolean(u.is_suspended);
                  return (
                    <div key={u.id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#DCE7E2] truncate">{u.full_name || 'Unnamed User'}</div>
                          <div className="text-xs text-[#8EA39A] truncate">{u.email}</div>
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <RoleBadge isSuperAdmin={rowIsSA} isAdmin={rowIsAdmin} role={u.role} />
                          {rowSuspended && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[#F43F5E]/40 bg-[#F43F5E]/15 text-[#F43F5E] text-[10px] font-semibold">
                              Suspended
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-xs text-[#8EA39A]">
                        <span>Joined {formatShortDate(u.created_at)}</span>
                        <span className="tabular-nums font-semibold text-[#DCE7E2]">{u.transaction_count.toLocaleString()} tx</span>
                      </div>

                      {!rowIsSA && (
                        isSuperAdmin ? (
                          <div className="pt-1 flex gap-2">
                            {rowIsAdmin ? (
                              <button
                                type="button"
                                onClick={() => setRevokeTarget(u)}
                                className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1 rounded-xl border border-[#F97316]/35 bg-[#F97316]/10 text-[#F97316] text-xs font-semibold"
                              >
                                <UserMinus size={13} strokeWidth={1.75} />
                                Demote
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={promotingId === u.id}
                                onClick={() => handlePromote(u)}
                                className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1 rounded-xl border border-[#10B981]/35 bg-[#10B981]/12 text-[#10B981] text-xs font-semibold disabled:opacity-50"
                              >
                                <UserPlus size={13} strokeWidth={1.75} />
                                Promote
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={suspendingId === u.id}
                              onClick={() => handleToggleSuspend(u)}
                              className={`flex-1 min-h-[38px] inline-flex items-center justify-center gap-1 rounded-xl border text-xs font-semibold disabled:opacity-50 ${
                                rowSuspended
                                  ? 'border-[#14B8A6]/35 bg-[#14B8A6]/12 text-[#14B8A6]'
                                  : 'border-[#F43F5E]/30 bg-[#F43F5E]/10 text-[#F43F5E]'
                              }`}
                            >
                              <Ban size={13} strokeWidth={1.75} />
                              {rowSuspended ? 'Unsuspend' : 'Suspend'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(u)}
                              className="min-h-[38px] px-3 inline-flex items-center justify-center rounded-xl border border-[#F43F5E]/30 bg-[#F43F5E]/10 text-[#F43F5E]"
                              aria-label={`Delete ${u.email}`}
                            >
                              <Trash2 size={14} strokeWidth={1.75} />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => { setFlagTarget(u); setFlagReason(''); }}
                            className="w-full min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#F97316]/35 bg-[#F97316]/10 text-[#F97316] text-xs font-semibold"
                          >
                            <Flag size={13} strokeWidth={1.75} />
                            Flag for Review
                          </button>
                        )
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {isSuperAdmin && invites.length > 0 && (
            <section className="rounded-2xl border border-[#1F2D27] bg-[#121A17] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#18221E]">
                <h2 className="text-sm font-semibold text-[#DCE7E2]">Recent Admin Invites</h2>
              </div>
              <div className="divide-y divide-[#18221E]">
                {invites.map((inv) => (
                  <div key={inv.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#DCE7E2] truncate">{inv.email}</div>
                      <div className="text-[11px] text-[#8EA39A]">
                        Sent {formatShortDate(inv.created_at)} • Expires {formatShortDate(inv.expires_at)}
                      </div>
                    </div>
                    <StatusPill status={inv.status} />
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB: GLOBAL ANNOUNCEMENT MANAGER (Admin & Super Admin; Clear is Super Admin only) */}
      {activeTab === 'announcements' && (
        <section className="rounded-2xl border border-[#1F2D27] bg-[#121A17] p-4 sm:p-5 space-y-4">
          <div className="flex items-start gap-3">
            <span className="w-9 h-9 rounded-xl border border-[#14B8A6]/30 bg-[#14B8A6]/12 text-[#14B8A6] flex items-center justify-center shrink-0">
              <Megaphone size={18} strokeWidth={1.75} />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-[#DCE7E2]">Global Announcement Banner</h2>
              <p className="text-xs text-[#8EA39A] mt-0.5">
                Displays cleanly at the top of every user&apos;s app (dismissible per session). Logged in Audit Log.
              </p>
            </div>
          </div>

          {activeAnnouncement && (
            <div className={`rounded-xl border p-3 text-xs flex items-start justify-between gap-2 ${
              activeAnnouncement.level === 'warning'
                ? 'border-[#F97316]/35 bg-[#F97316]/10'
                : 'border-[#14B8A6]/35 bg-[#14B8A6]/10'
            }`}>
              <div className="min-w-0">
                <div className="text-[10px] uppercase tracking-wider font-semibold text-[#8EA39A] mb-1">
                  Currently Live · {activeAnnouncement.level} · by {activeAnnouncement.created_by_email}
                </div>
                <p className="text-[#DCE7E2] text-sm break-words">{activeAnnouncement.message}</p>
              </div>
              {isSuperAdmin && (
                <button
                  type="button"
                  disabled={savingAnn}
                  onClick={handleClearAnnouncement}
                  className="px-3 py-1.5 rounded-lg border border-[#F43F5E]/35 bg-[#F43F5E]/10 hover:bg-[#F43F5E]/20 text-[#F43F5E] text-xs font-semibold shrink-0 disabled:opacity-50"
                >
                  Clear Banner
                </button>
              )}
            </div>
          )}

          <form onSubmit={handlePostAnnouncement} className="space-y-3">
            <textarea
              required
              maxLength={280}
              rows={3}
              value={annMessage}
              onChange={(e) => setAnnMessage(e.target.value)}
              placeholder="e.g. Scheduled maintenance tonight at 11:30 PM BST (approx. 5 mins)."
              className="w-full p-3 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-base sm:text-sm text-[#DCE7E2] placeholder-[#8EA39A]/60 focus:outline-none focus:border-[#10B981]"
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {['info', 'warning'].map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setAnnLevel(lvl)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold capitalize transition-colors ${
                      annLevel === lvl
                        ? lvl === 'warning'
                          ? 'border-[#F97316]/50 bg-[#F97316]/15 text-[#F97316]'
                          : 'border-[#14B8A6]/50 bg-[#14B8A6]/15 text-[#14B8A6]'
                        : 'border-[#1F2D27] bg-[#0B0F0E] text-[#8EA39A]'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
                <span className="text-[11px] text-[#8EA39A] tabular-nums">{annMessage.length}/280</span>
              </div>
              <button
                type="submit"
                disabled={savingAnn || !annMessage.trim()}
                className="min-h-[42px] px-5 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052016] text-xs font-bold transition-colors disabled:opacity-50"
              >
                {savingAnn ? 'Publishing…' : activeAnnouncement ? 'Update Banner' : 'Publish Banner'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* TAB: FLAGGED REPORTS QUEUE (Super Admin ONLY) */}
      {isSuperAdmin && activeTab === 'flags' && (
        <section className="rounded-2xl border border-[#1F2D27] bg-[#121A17] overflow-hidden">
          <div className="px-4 py-3.5 border-b border-[#18221E] flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm sm:text-base font-semibold text-[#DCE7E2]">Flagged Account Queue</h2>
              <p className="text-[11px] text-[#8EA39A]">Accounts reported by Regular Admins for review.</p>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-[#F97316]/15 border border-[#F97316]/30 text-[#F97316] text-[11px] font-semibold tabular-nums">
              {openFlagCount} open
            </span>
          </div>
          {flags.length === 0 ? (
            <div className="py-10 text-center text-sm text-[#8EA39A]">No flagged accounts reported.</div>
          ) : (
            <div className="divide-y divide-[#18221E]">
              {flags.map((fl) => (
                <div key={fl.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-[#DCE7E2]">{fl.target_email}</span>
                      <StatusPill status={fl.status} />
                      {fl.target_is_suspended && (
                        <span className="px-2 py-0.5 rounded-full border border-[#F43F5E]/40 bg-[#F43F5E]/15 text-[#F43F5E] text-[10px] font-semibold">
                          Suspended
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#DCE7E2]/90 break-words">{fl.reason}</p>
                    <p className="text-[11px] text-[#8EA39A]">
                      Reported by {fl.reported_by_email} · {formatDateTime(fl.created_at)}
                    </p>
                  </div>
                  {fl.status === 'open' && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={resolvingFlagId === fl.id}
                        onClick={() => handleFlagAction(fl.id, 'dismiss')}
                        className="px-3 py-1.5 rounded-lg border border-[#1F2D27] bg-[#18221E] hover:bg-[#1F2D27] text-xs font-semibold text-[#DCE7E2] disabled:opacity-50"
                      >
                        Dismiss Flag
                      </button>
                      <button
                        type="button"
                        disabled={resolvingFlagId === fl.id}
                        onClick={() => handleFlagAction(fl.id, 'suspend')}
                        className="px-3 py-1.5 rounded-lg border border-[#F43F5E]/35 bg-[#F43F5E]/15 hover:bg-[#F43F5E]/25 text-xs font-semibold text-[#F43F5E] disabled:opacity-50"
                      >
                        Suspend User
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB: AUDIT LOG (Super Admin ONLY) */}
      {isSuperAdmin && activeTab === 'audit' && (
        <section className="rounded-2xl border border-[#1F2D27] bg-[#121A17] overflow-hidden">
          <div className="px-4 py-3.5 border-b border-[#18221E]">
            <h2 className="text-sm sm:text-base font-semibold text-[#DCE7E2]">Admin Audit Log</h2>
            <p className="text-[11px] text-[#8EA39A]">Chronological record of promotions, suspensions, flags, and announcements.</p>
          </div>
          {auditLogs.length === 0 ? (
            <div className="py-10 text-center text-sm text-[#8EA39A]">No admin actions recorded yet.</div>
          ) : (
            <div className="divide-y divide-[#18221E]">
              {auditLogs.map((log) => (
                <div key={log.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-md border border-[#1F2D27] bg-[#0B0F0E] font-mono text-[11px] text-[#10B981]">
                        {log.action}
                      </span>
                      <span className="font-semibold text-[#DCE7E2]">{log.actor_email}</span>
                      <span className="text-[10px] uppercase tracking-wider text-[#8EA39A]">({log.actor_role})</span>
                      {log.target && <span className="text-[#14B8A6]">→ {log.target}</span>}
                    </div>
                    {log.details && <p className="text-[11px] text-[#8EA39A] break-words">{log.details}</p>}
                  </div>
                  <span className="text-[11px] text-[#8EA39A] whitespace-nowrap tabular-nums">
                    {formatDateTime(log.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Demote Confirmation Portal */}
      {revokeTarget && createPortal(
        <div
          className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !revoking && setRevokeTarget(null)}
        >
          <div role="dialog" aria-modal="true" className="w-full max-w-sm rounded-2xl border border-[#1F2D27] bg-[#121A17] p-5 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-[#DCE7E2]">Demote Admin to User?</h3>
              <p className="text-sm text-[#8EA39A]">
                <span className="text-[#DCE7E2] font-medium">{revokeTarget.email}</span> will immediately lose Admin Panel access. Their personal data remains untouched.
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <button type="button" disabled={revoking} onClick={() => setRevokeTarget(null)} className="flex-1 min-h-[42px] rounded-xl border border-[#1F2D27] bg-[#18221E] text-sm font-semibold text-[#DCE7E2] disabled:opacity-50">
                Cancel
              </button>
              <button type="button" disabled={revoking} onClick={confirmRevoke} className="flex-1 min-h-[42px] rounded-xl bg-[#F97316] hover:bg-[#fb923c] text-[#052016] text-sm font-bold disabled:opacity-50">
                {revoking ? 'Demoting…' : 'Demote'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Delete User Confirmation Portal */}
      {deleteTarget && createPortal(
        <div
          className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !deleting && setDeleteTarget(null)}
        >
          <div role="dialog" aria-modal="true" className="w-full max-w-sm rounded-2xl border border-[#1F2D27] bg-[#121A17] p-5 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-[#DCE7E2]">Delete User Account?</h3>
              <p className="text-sm text-[#8EA39A]">
                Permanently remove <span className="text-[#DCE7E2] font-medium">{deleteTarget.email}</span> and all associated records. This cannot be undone.
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <button type="button" disabled={deleting} onClick={() => setDeleteTarget(null)} className="flex-1 min-h-[42px] rounded-xl border border-[#1F2D27] bg-[#18221E] text-sm font-semibold text-[#DCE7E2] disabled:opacity-50">
                Cancel
              </button>
              <button type="button" disabled={deleting} onClick={confirmDeleteUser} className="flex-1 min-h-[42px] rounded-xl bg-[#F43F5E] hover:bg-[#fb7185] text-white text-sm font-bold disabled:opacity-50">
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Flag User Modal (Regular Admin / Super Admin) */}
      {flagTarget && createPortal(
        <div
          className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !flagging && setFlagTarget(null)}
        >
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={handleSubmitFlag}
            className="w-full max-w-sm rounded-2xl border border-[#1F2D27] bg-[#121A17] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#DCE7E2]">Flag Account for Review</h3>
              <p className="text-xs text-[#8EA39A]">
                Send <span className="text-[#DCE7E2] font-medium">{flagTarget.email}</span> to the Super Admin review queue.
              </p>
            </div>
            <textarea
              required
              autoFocus
              rows={3}
              maxLength={280}
              value={flagReason}
              onChange={(e) => setFlagReason(e.target.value)}
              placeholder="Short reason (e.g. spam signups, suspicious activity)…"
              className="w-full p-3 rounded-xl border border-[#1F2D27] bg-[#0B0F0E] text-base sm:text-sm text-[#DCE7E2] placeholder-[#8EA39A]/60 focus:outline-none focus:border-[#F97316]"
            />
            <div className="flex items-center gap-2.5">
              <button type="button" disabled={flagging} onClick={() => setFlagTarget(null)} className="flex-1 min-h-[42px] rounded-xl border border-[#1F2D27] bg-[#18221E] text-sm font-semibold text-[#DCE7E2] disabled:opacity-50">
                Cancel
              </button>
              <button type="submit" disabled={flagging || flagReason.trim().length < 3} className="flex-1 min-h-[42px] rounded-xl bg-[#F97316] hover:bg-[#fb923c] text-[#052016] text-sm font-bold disabled:opacity-50">
                {flagging ? 'Sending…' : 'Submit Flag'}
              </button>
            </div>
          </form>
        </div>,
        document.body
      )}
    </div>
  );
}
