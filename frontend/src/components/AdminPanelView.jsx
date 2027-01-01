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
} from 'lucide-react';
import { adminAPI } from '../api/client';
import { useI18n } from '../i18n/I18nContext';

function formatShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function StatusPill({ status }) {
  const styles = {
    pending: 'bg-[#F97316]/10 text-[#F97316] border-[#F97316]/25',
    accepted: 'bg-[#10B981]/10 text-[#10B981] border-[#10B981]/25',
    revoked: 'bg-[#F43F5E]/10 text-[#F43F5E] border-[#F43F5E]/25',
    expired: 'bg-[#8EA39A]/10 text-[#8EA39A] border-[#1F2D27]',
  };
  const Icon = status === 'accepted' ? CheckCircle2 : status === 'pending' ? Clock : XCircle;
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

  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [invites, setInvites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [inviteResult, setInviteResult] = useState(null);
  const [copied, setCopied] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revoking, setRevoking] = useState(false);
  const [promotingId, setPromotingId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [actionNotice, setActionNotice] = useState('');

  const loadData = useCallback(async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const [ovRes, usersRes] = await Promise.all([adminAPI.overview(), adminAPI.users()]);
      const rows = Array.isArray(usersRes.data) ? usersRes.data : [];
      setOverview(ovRes.data);
      setUsers(rows);

      const myEmail = String(user?.email || '').trim().toLowerCase();
      const selfRow = myEmail ? rows.find((r) => String(r.email || '').trim().toLowerCase() === myEmail) : null;
      const effectiveSuperAdmin = Boolean(isSuperAdminRecord(user) || isSuperAdminRecord(selfRow));
      setDirectorySuperAdmin(isSuperAdminRecord(selfRow));

      if (effectiveSuperAdmin) {
        const invitesRes = await adminAPI.listInvites().catch(() => null);
        if (invitesRes) {
          setInvites(Array.isArray(invitesRes.data) ? invitesRes.data : []);
        }
      }
    } catch (err) {
      const msg = err?.response?.data?.detail || 'Failed to load admin overview.';
      setError(typeof msg === 'string' ? msg : 'Failed to load admin overview.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!revokeTarget && !deleteTarget) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (!revoking && revokeTarget) setRevokeTarget(null);
        if (!deleting && deleteTarget) setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [revokeTarget, revoking, deleteTarget, deleting]);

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
      const msg = err?.response?.data?.detail || 'Could not promote user.';
      setError(typeof msg === 'string' ? msg : 'Could not promote user.');
    } finally {
      setPromotingId(null);
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    setActionNotice('');
    try {
      await adminAPI.revokeAdmin(revokeTarget.id);
      setActionNotice(`Revoked admin access for ${revokeTarget.email}.`);
      setRevokeTarget(null);
      await loadData({ silent: true });
    } catch (err) {
      const msg = err?.response?.data?.detail || 'Could not revoke admin access.';
      setError(typeof msg === 'string' ? msg : 'Could not revoke admin access.');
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
      const msg = err?.response?.data?.detail || 'Could not delete user account.';
      setError(typeof msg === 'string' ? msg : 'Could not delete user account.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const kpis = [
    {
      label: t('admin_total_users') || 'Total Users',
      value: overview ? overview.total_users.toLocaleString() : '—',
      sub: overview ? `+${overview.new_signups_7d} in last 7d` : 'Accounts registered',
      icon: Users,
      tint: 'text-[#14B8A6] bg-[#14B8A6]/12 border-[#14B8A6]/25',
    },
    {
      label: t('admin_total_tx') || 'Total Transactions',
      value: overview ? overview.total_transactions.toLocaleString() : '—',
      sub: 'Metadata count only',
      icon: ArrowLeftRight,
      tint: 'text-[#10B981] bg-[#10B981]/12 border-[#10B981]/25',
    },
    {
      label: t('admin_ai_provider') || 'Active AI Provider',
      value: overview ? overview.active_ai_provider : '—',
      sub: 'Configured server route',
      icon: Sparkles,
      tint: 'text-[#F97316] bg-[#F97316]/12 border-[#F97316]/25',
    },
    {
      label: t('admin_db_health') || 'DB Health',
      value: overview ? (overview.db_status === 'healthy' ? 'Healthy' : overview.db_status) : '—',
      sub: overview ? `${overview.db_dialect} • ${overview.pending_invites} pending invites` : 'Database connection',
      icon: Database,
      tint: 'text-[#10B981] bg-[#10B981]/12 border-[#10B981]/25',
    },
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
            <RoleBadge isSuperAdmin={isSuperAdmin} isAdmin={Boolean(user?.is_admin)} />
          </div>
          <p className="text-xs sm:text-sm text-[#8EA39A] mt-1">
            {t('admin_panel_subtitle') || 'Private operations overview & metadata-only user directory.'}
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
          <span>{error}</span>
        </div>
      )}

      {actionNotice && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl border border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981] text-sm">
          <CheckCircle2 size={18} strokeWidth={1.75} className="shrink-0" />
          <span>{actionNotice}</span>
        </div>
      )}

      {/* 4 KPI Cards */}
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

      {/* Super Admin Invite Box */}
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
                Sends a single-use 24-hour invite link via Gmail SMTP and gives you a copyable fallback URL.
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
                    Email sent via SMTP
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
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-lg border border-[#10B981]/40 bg-[#10B981]/15 hover:bg-[#10B981]/25 text-[#10B981] text-xs font-semibold transition-colors shrink-0"
                >
                  {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
                  <span>{copied ? (t('admin_copied') || 'Copied!') : (t('admin_copy_link') || 'Copy Invite Link')}</span>
                </button>
              </div>
              <p className="text-[11px] text-[#8EA39A]">
                Expires at {new Date(inviteResult.expires_at).toLocaleString()}. Single-use & locked to {inviteResult.email}.
              </p>
            </div>
          )}
        </section>
      )}

      {/* User Directory */}
      <section className="rounded-2xl border border-[#1F2D27] bg-[#121A17] overflow-hidden">
        <div className="px-4 py-3.5 border-b border-[#18221E] flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-semibold text-[#DCE7E2]">User Directory</h2>
            <p className="text-[11px] text-[#8EA39A]">Metadata only — private notes and passwords are never exposed.</p>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] text-[#8EA39A] font-medium">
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
                <th className="py-3 px-4 font-semibold">Role</th>
                {isSuperAdmin && <th className="py-3 px-4 font-semibold text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#18221E]">
              {loading ? (
                <tr>
                  <td colSpan={isSuperAdmin ? 5 : 4} className="py-8 text-center text-sm text-[#8EA39A]">
                    Loading users…
                  </td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={isSuperAdmin ? 5 : 4} className="py-8 text-center text-sm text-[#8EA39A]">
                    No users found.
                  </td>
                </tr>
              ) : (
                users.map((u) => (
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
                      <RoleBadge isSuperAdmin={isSuperAdminRecord(u)} isAdmin={isAdminRecord(u)} role={u.role} />
                    </td>
                    {isSuperAdmin && (
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {isSuperAdminRecord(u) ? (
                          <span className="text-[11px] text-[#8EA39A]">Protected</span>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            {isAdminRecord(u) ? (
                              <button
                                type="button"
                                onClick={() => setRevokeTarget(u)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#F97316]/35 bg-[#F97316]/10 hover:bg-[#F97316]/20 text-[#F97316] text-xs font-semibold transition-colors"
                              >
                                <UserMinus size={13} strokeWidth={1.75} />
                                {t('admin_revoke') || 'Demote'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={promotingId === u.id}
                                onClick={() => handlePromote(u)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#10B981]/35 bg-[#10B981]/12 hover:bg-[#10B981]/22 text-[#10B981] text-xs font-semibold transition-colors disabled:opacity-50"
                              >
                                <UserPlus size={13} strokeWidth={1.75} />
                                {promotingId === u.id ? 'Promoting…' : 'Make Admin'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(u)}
                              className="inline-flex items-center justify-center p-1.5 rounded-lg border border-[#F43F5E]/30 bg-[#F43F5E]/10 hover:bg-[#F43F5E]/20 text-[#F43F5E] transition-colors"
                              title="Delete user"
                              aria-label={`Delete ${u.email}`}
                            >
                              <Trash2 size={13} strokeWidth={1.75} />
                            </button>
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                ))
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
            users.map((u) => (
              <div key={u.id} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#DCE7E2] truncate">
                      {u.full_name || 'Unnamed User'}
                    </div>
                    <div className="text-xs text-[#8EA39A] truncate">{u.email}</div>
                  </div>
                  <RoleBadge isSuperAdmin={isSuperAdminRecord(u)} isAdmin={isAdminRecord(u)} role={u.role} />
                </div>

                <div className="flex items-center justify-between text-xs text-[#8EA39A]">
                  <span>Joined {formatShortDate(u.created_at)}</span>
                  <span className="tabular-nums font-semibold text-[#DCE7E2]">
                    {u.transaction_count.toLocaleString()} tx
                  </span>
                </div>

                {isSuperAdmin && !isSuperAdminRecord(u) && (
                  <div className="pt-1 flex gap-2">
                    {isAdminRecord(u) ? (
                      <button
                        type="button"
                        onClick={() => setRevokeTarget(u)}
                        className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#F97316]/35 bg-[#F97316]/10 text-[#F97316] text-xs font-semibold"
                      >
                        <UserMinus size={14} strokeWidth={1.75} />
                        {t('admin_revoke') || 'Demote'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={promotingId === u.id}
                        onClick={() => handlePromote(u)}
                        className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#10B981]/35 bg-[#10B981]/12 text-[#10B981] text-xs font-semibold disabled:opacity-50"
                      >
                        <UserPlus size={14} strokeWidth={1.75} />
                        {promotingId === u.id ? 'Promoting…' : 'Make Admin'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(u)}
                      className="min-h-[40px] px-3.5 inline-flex items-center justify-center rounded-xl border border-[#F43F5E]/30 bg-[#F43F5E]/10 text-[#F43F5E]"
                      title="Delete user"
                      aria-label={`Delete ${u.email}`}
                    >
                      <Trash2 size={14} strokeWidth={1.75} />
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      {/* Recent Invites (Super Admin) */}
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

      {/* Revoke Confirmation Portal */}
      {revokeTarget && createPortal(
        <div
          className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !revoking && setRevokeTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-2xl border border-[#1F2D27] bg-[#121A17] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-[#DCE7E2]">Revoke Admin Access?</h3>
              <p className="text-sm text-[#8EA39A]">
                <span className="text-[#DCE7E2] font-medium">{revokeTarget.email}</span> will immediately lose access to the Admin Panel. Their personal account and data remain untouched.
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={revoking}
                onClick={() => setRevokeTarget(null)}
                className="flex-1 min-h-[42px] rounded-xl border border-[#1F2D27] bg-[#18221E] text-sm font-semibold text-[#DCE7E2] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={revoking}
                onClick={confirmRevoke}
                className="flex-1 min-h-[42px] rounded-xl bg-[#F43F5E] hover:bg-[#fb7185] text-white text-sm font-bold disabled:opacity-50"
              >
                {revoking ? 'Revoking…' : 'Revoke'}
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
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-2xl border border-[#1F2D27] bg-[#121A17] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-[#DCE7E2]">Delete User Account?</h3>
              <p className="text-sm text-[#8EA39A]">
                Permanently remove <span className="text-[#DCE7E2] font-medium">{deleteTarget.email}</span> and all of their associated records. This cannot be undone.
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="flex-1 min-h-[42px] rounded-xl border border-[#1F2D27] bg-[#18221E] text-sm font-semibold text-[#DCE7E2] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDeleteUser}
                className="flex-1 min-h-[42px] rounded-xl bg-[#F43F5E] hover:bg-[#fb7185] text-white text-sm font-bold disabled:opacity-50"
              >
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
