import {
  Activity,
  BarChart3,
  Bell,
  CheckCircle2,
  ClipboardList,
  Edit3,
  FileText,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Shield,
  Trash2,
  UserCheck,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AdminComplaintsPanel } from '../components/AdminComplaintsPanel.tsx';
import { AdminStaffChatPanel } from '../components/AdminStaffChatPanel.tsx';
import { MobilePushToggle } from '../components/MobilePushToggle.tsx';
import { ApiError } from '../lib/api.ts';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import {
  showForegroundSystemNotification,
  syncStaffPushSubscriptionIfGranted,
} from '../lib/pushClient.ts';
import { playNotificationChime } from '../lib/sound.ts';
import type {
  AdminComplaintItem,
  AdminComplaintMessage,
  AdminMeResponse,
  AdminOverviewData,
  AdminPermission,
  AdminRole,
  AdminUserItem,
  AuditLogItem,
  AutomationLogItem,
  ComplaintStatus,
  IntegrationConfigData,
  ServiceRequestItem,
  StaffChatMemberSummary,
  StaffChatMessageItem,
  StaffMemberItem,
  StaffNotificationItem,
} from '../types.ts';

interface AdminDashboardProps {
  onNavigate: (path: string) => void;
}

const ROLE_LABELS: Record<AdminRole, { label: string; tone: string }> = {
  owner: { label: 'مالك', tone: 'bg-slate-900 text-white' },
  manager: { label: 'مدير', tone: 'bg-teal-700 text-white' },
  supervisor: { label: 'مشرف', tone: 'bg-sky-700 text-white' },
};

const REQUEST_STATUS_OPTIONS = [
  { value: 'new', label: 'جديد' },
  { value: 'analyzing', label: 'قيد التحليل' },
  { value: 'searching', label: 'جارٍ البحث' },
  { value: 'matched', label: 'تمت المطابقة' },
  { value: 'confirmed', label: 'تم التأكيد' },
  { value: 'needs_clarification', label: 'يحتاج توضيحاً' },
  { value: 'nearby_city_suggested', label: 'اقتراح مدينة قريبة' },
  { value: 'no_available_provider', label: 'لا يوجد مقدم متاح' },
  { value: 'no_suitable_provider', label: 'لا يوجد مقدم مناسب' },
  { value: 'analysis_failed', label: 'فشل التحليل' },
  { value: 'closed', label: 'مغلق' },
];

async function adminApiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiError('يرجى تسجيل الدخول بحساب الإدارة أولاً', 401);
  }
  const idToken = await user.getIdToken();
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Authorization', `Bearer ${idToken}`);

  const response = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    // Non-JSON response
  }

  if (!response.ok) {
    const msg =
      typeof data.error === 'string' && data.error
        ? data.error
        : 'حدث خطأ أثناء الاتصال بالخادم';
    throw new ApiError(msg, response.status);
  }

  return data as T;
}

export function AdminDashboard({ onNavigate }: AdminDashboardProps) {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(() => auth.currentUser);
  const [authChecking, setAuthChecking] = useState(true);
  const [staffMe, setStaffMe] = useState<StaffMemberItem | null>(null);
  const [permissions, setPermissions] = useState<AdminPermission[]>([]);
  const [accessDeniedError, setAccessDeniedError] = useState<string | null>(null);

  // Admin Firebase Login form state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  // Admin workspace state
  const [activeTab, setActiveTab] = useState<
    | 'overview'
    | 'users'
    | 'requests'
    | 'complaints'
    | 'staff_chat'
    | 'integrations'
    | 'staff'
    | 'audit'
  >('overview');
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState('all');
  const [selectedUser, setSelectedUser] = useState<AdminUserItem | null>(null);
  const [editingProviderUser, setEditingProviderUser] = useState<AdminUserItem | null>(null);
  const [provEditForm, setProvEditForm] = useState({
    primaryProfession: '',
    city: '',
    area: '',
    yearsExperience: 0,
    acceptingRequests: true,
    bio: '',
  });

  const [requests, setRequests] = useState<ServiceRequestItem[]>([]);
  const [reqFilter, setReqFilter] = useState<'all' | 'no_available' | 'no_suitable'>('all');
  const [confirmDeleteReqId, setConfirmDeleteReqId] = useState<number | null>(null);
  const [replyingReqId, setReplyingReqId] = useState<number | null>(null);
  const [replyText, setReplyText] = useState('');
  const [editingReqId, setEditingReqId] = useState<number | null>(null);
  const [reqEditForm, setReqEditForm] = useState({
    extractedService: '',
    city: '',
    area: '',
    additionalDetails: '',
  });

  const [integrationConfig, setIntegrationConfig] = useState<IntegrationConfigData | null>(null);
  const [logs, setLogs] = useState<AutomationLogItem[]>([]);
  const [n8nEnabled, setN8nEnabled] = useState(false);
  const [n8nWebhookUrl, setN8nWebhookUrl] = useState('');
  const [geminiEnabled, setGeminiEnabled] = useState(true);

  const [staffList, setStaffList] = useState<StaffMemberItem[]>([]);
  const [showInviteForm, setShowInviteForm] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<'manager' | 'supervisor'>('supervisor');

  const [auditLogsList, setAuditLogsList] = useState<AuditLogItem[]>([]);
  const [auditActorFilter, setAuditActorFilter] = useState('');

  const [adminComplaints, setAdminComplaints] = useState<AdminComplaintItem[]>([]);
  const [staffChatMembers, setStaffChatMembers] = useState<StaffChatMemberSummary[]>([]);
  const [staffChatMessages, setStaffChatMessages] = useState<StaffChatMessageItem[]>([]);
  const [onlineStaffIds, setOnlineStaffIds] = useState<string[]>([]);
  const [staffWsConnected, setStaffWsConnected] = useState(false);

  const [staffNotifications, setStaffNotifications] = useState<StaffNotificationItem[]>([]);
  const [staffNotifMenuOpen, setStaffNotifMenuOpen] = useState(false);
  const [liveStaffAlert, setLiveStaffAlert] = useState<StaffNotificationItem | null>(null);
  const [focusTicketCode, setFocusTicketCode] = useState<string | null>(null);
  const staffNotifRef = useRef<HTMLDivElement | null>(null);

  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [adminError, setAdminError] = useState<string | null>(null);

  const hasPerm = useCallback(
    (perm: AdminPermission) => permissions.includes(perm),
    [permissions]
  );

  const verifyStaffSession = useCallback(async (user: FirebaseUser | null) => {
    if (!user) {
      setStaffMe(null);
      setPermissions([]);
      setAccessDeniedError(null);
      setAuthChecking(false);
      return;
    }

    setAuthChecking(true);
    setAccessDeniedError(null);
    try {
      const me = await adminApiRequest<AdminMeResponse>('/api/admin/me');
      setStaffMe(me.staff);
      setPermissions(me.permissions);

      const perms = me.permissions;
      const searchParams = new URLSearchParams(window.location.search);
      const requestedTab = searchParams.get('tab');
      const requestedTicket = searchParams.get('ticket');

      if (requestedTab === 'complaints' && perms.includes('complaints.view')) {
        setActiveTab('complaints');
        if (requestedTicket) {
          setFocusTicketCode(requestedTicket.toUpperCase());
        }
      } else if (perms.includes('reports.view')) setActiveTab('overview');
      else if (perms.includes('requests.view')) setActiveTab('requests');
      else if (perms.includes('complaints.view')) setActiveTab('complaints');
      else if (perms.includes('staff_chat.access')) setActiveTab('staff_chat');
      else if (perms.includes('providers.view')) setActiveTab('users');
      else if (perms.includes('settings.manage')) setActiveTab('integrations');
      else if (perms.includes('staff.manage')) setActiveTab('staff');
      else if (perms.includes('audit.view')) setActiveTab('audit');

      void syncStaffPushSubscriptionIfGranted(async () =>
        auth.currentUser ? auth.currentUser.getIdToken() : null
      );
    } catch (err) {
      setStaffMe(null);
      setPermissions([]);
      setAccessDeniedError(
        err instanceof Error ? err.message : 'الحساب غير مصرح له بالدخول إلى لوحة الإدارة'
      );
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFbUser(user);
      verifyStaffSession(user);
    });
    return () => unsub();
  }, [verifyStaffSession]);

  useEffect(() => {
    const syncQueryTab = () => {
      if (!staffMe || !hasPerm('complaints.view')) return;
      const searchParams = new URLSearchParams(window.location.search);
      const requestedTab = searchParams.get('tab');
      const requestedTicket = searchParams.get('ticket');
      if (requestedTab === 'complaints') {
        setActiveTab('complaints');
        if (requestedTicket) {
          setFocusTicketCode(requestedTicket.toUpperCase());
        }
      }
    };
    window.addEventListener('popstate', syncQueryTab);
    window.addEventListener('bawsala:push-navigate', syncQueryTab);
    return () => {
      window.removeEventListener('popstate', syncQueryTab);
      window.removeEventListener('bawsala:push-navigate', syncQueryTab);
    };
  }, [staffMe, hasPerm]);

  const userSearchRef = useRef(userSearch);
  const userRoleFilterRef = useRef(userRoleFilter);
  const auditActorFilterRef = useRef(auditActorFilter);
  userSearchRef.current = userSearch;
  userRoleFilterRef.current = userRoleFilter;
  auditActorFilterRef.current = auditActorFilter;

  const fetchAdminUsers = useCallback(
    async (searchVal: string, roleVal: string) => {
      if (!staffMe || !hasPerm('providers.view')) return;
      const res = await adminApiRequest<{ users: AdminUserItem[] }>(
        `/api/admin/users?search=${encodeURIComponent(searchVal)}&role=${encodeURIComponent(roleVal)}`
      );
      setUsers(res.users);
    },
    [staffMe, hasPerm]
  );

  const fetchAuditLogs = useCallback(
    async (actorVal: string) => {
      if (!staffMe || !hasPerm('audit.view')) return;
      const q = actorVal ? `?actorStaffId=${encodeURIComponent(actorVal)}` : '';
      const res = await adminApiRequest<{ logs: AuditLogItem[] }>(`/api/admin/audit-logs${q}`);
      setAuditLogsList(res.logs);
    },
    [staffMe, hasPerm]
  );

  const loadCoreAdminData = useCallback(async () => {
    if (!staffMe) return;
    setAdminError(null);
    try {
      const tasks: Promise<void>[] = [];

      if (hasPerm('reports.view')) {
        tasks.push(
          adminApiRequest<AdminOverviewData>('/api/admin/overview').then((res) => setOverview(res))
        );
      }

      if (hasPerm('requests.view')) {
        tasks.push(
          adminApiRequest<{ requests: ServiceRequestItem[] }>('/api/admin/requests').then((res) =>
            setRequests(res.requests)
          )
        );
      }

      if (hasPerm('settings.manage')) {
        tasks.push(
          adminApiRequest<{ config: IntegrationConfigData; logs: AutomationLogItem[] }>(
            '/api/admin/integrations'
          ).then((res) => {
            setIntegrationConfig(res.config);
            setLogs(res.logs);
            setN8nEnabled(res.config.n8nEnabled);
            setN8nWebhookUrl(res.config.n8nWebhookUrl || '');
            setGeminiEnabled(res.config.geminiEnabled);
          })
        );
      }

      if (hasPerm('staff.manage')) {
        tasks.push(
          adminApiRequest<{ staff: StaffMemberItem[] }>('/api/admin/staff').then((res) =>
            setStaffList(res.staff)
          )
        );
      }

      if (hasPerm('complaints.view')) {
        tasks.push(
          adminApiRequest<{ complaints: AdminComplaintItem[] }>('/api/admin/complaints').then((res) =>
            setAdminComplaints(res.complaints)
          )
        );
        tasks.push(
          adminApiRequest<{ notifications: StaffNotificationItem[] }>('/api/admin/notifications').then(
            (res) => setStaffNotifications(res.notifications)
          )
        );
      }

      if (hasPerm('staff_chat.access')) {
        tasks.push(
          adminApiRequest<{
            members: StaffChatMemberSummary[];
            messages: StaffChatMessageItem[];
            onlineStaffIds: string[];
          }>('/api/admin/staff-chat').then((res) => {
            setStaffChatMembers(res.members);
            setStaffChatMessages(res.messages);
            setOnlineStaffIds(res.onlineStaffIds);
          })
        );
      }

      await Promise.all(tasks);
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الإدارة');
    }
  }, [staffMe, hasPerm]);

  const loadAdminData = useCallback(async () => {
    if (!staffMe) return;
    setAdminError(null);
    try {
      await Promise.all([
        loadCoreAdminData(),
        fetchAdminUsers(userSearchRef.current, userRoleFilterRef.current),
        fetchAuditLogs(auditActorFilterRef.current),
      ]);
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الإدارة');
    }
  }, [staffMe, loadCoreAdminData, fetchAdminUsers, fetchAuditLogs]);

  useEffect(() => {
    if (staffMe) {
      loadCoreAdminData();
    }
  }, [staffMe, loadCoreAdminData]);

  useEffect(() => {
    if (!staffMe || !hasPerm('providers.view')) return;
    const timer = window.setTimeout(() => {
      fetchAdminUsers(userSearch, userRoleFilter).catch((err) => {
        setAdminError(err instanceof Error ? err.message : 'تعذر تحميل قائمة المستخدمين');
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [staffMe, hasPerm, userSearch, userRoleFilter, fetchAdminUsers]);

  useEffect(() => {
    if (!staffMe || !hasPerm('audit.view')) return;
    fetchAuditLogs(auditActorFilter).catch((err) => {
      setAdminError(err instanceof Error ? err.message : 'تعذر تحميل سجل النشاط');
    });
  }, [staffMe, hasPerm, auditActorFilter, fetchAuditLogs]);

  useEffect(() => {
    const handleOutside = (event: MouseEvent) => {
      if (staffNotifRef.current && !staffNotifRef.current.contains(event.target as Node)) {
        setStaffNotifMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    if (!staffMe || (!hasPerm('staff_chat.access') && !hasPerm('complaints.view'))) {
      setStaffWsConnected(false);
      return;
    }

    let closedByCleanup = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let alertTimer: number | null = null;

    const connect = () => {
      if (closedByCleanup) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

      ws.onopen = async () => {
        try {
          const idToken = await auth.currentUser?.getIdToken();
          if (idToken && ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'join_staff_chat', token: idToken }));
          }
        } catch {
          // Will retry on next reconnect
        }
      };

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data) as Record<string, unknown>;
          const type = typeof payload.type === 'string' ? payload.type : '';

          if (type === 'staff_chat:joined') {
            setStaffWsConnected(true);
            if (Array.isArray(payload.onlineStaffIds)) {
              setOnlineStaffIds(payload.onlineStaffIds as string[]);
            }
          } else if (type === 'staff_chat:presence') {
            if (Array.isArray(payload.onlineStaffIds)) {
              setOnlineStaffIds(payload.onlineStaffIds as string[]);
            }
          } else if (type === 'staff_chat:message' && payload.message) {
            const incoming = payload.message as StaffChatMessageItem;
            setStaffChatMessages((prev) =>
              prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
            );
          } else if (type === 'complaint:created' && payload.complaint) {
            const created = payload.complaint as AdminComplaintItem;
            setAdminComplaints((prev) =>
              prev.some((c) => c.id === created.id) ? prev : [created, ...prev]
            );
          } else if (type === 'complaint:admin_message' && payload.message) {
            const code = typeof payload.ticketCode === 'string' ? payload.ticketCode : '';
            const incoming = payload.message as AdminComplaintMessage;
            setAdminComplaints((prev) =>
              prev.map((c) => {
                if (c.ticketCode !== code && c.id !== incoming.complaintId) return c;
                if (c.messages.some((m) => m.id === incoming.id)) return c;
                return {
                  ...c,
                  updatedAt: incoming.createdAt,
                  messages: [...c.messages, incoming],
                };
              })
            );
          } else if (type === 'complaint:status') {
            const code = typeof payload.ticketCode === 'string' ? payload.ticketCode : '';
            const nextStatus = payload.status as ComplaintStatus;
            const nextUpdated =
              typeof payload.updatedAt === 'string' ? payload.updatedAt : new Date().toISOString();
            setAdminComplaints((prev) =>
              prev.map((c) =>
                c.ticketCode === code ? { ...c, status: nextStatus, updatedAt: nextUpdated } : c
              )
            );
          } else if (type === 'staff_notification:new' && payload.notification) {
            const incomingNotif = payload.notification as StaffNotificationItem;
            setStaffNotifications((prev) =>
              prev.some((n) => n.id === incomingNotif.id) ? prev : [incomingNotif, ...prev]
            );
            setLiveStaffAlert(incomingNotif);
            playNotificationChime();
            const notifUrl = incomingNotif.ticketCode
              ? `/admin?tab=complaints&ticket=${encodeURIComponent(incomingNotif.ticketCode)}`
              : '/admin?tab=complaints';
            void showForegroundSystemNotification({
              title: incomingNotif.title,
              body: incomingNotif.message,
              url: notifUrl,
              tag: incomingNotif.ticketCode
                ? `bawsala-complaint-${incomingNotif.ticketCode}`
                : 'bawsala-complaint',
            });
            if (alertTimer) window.clearTimeout(alertTimer);
            alertTimer = window.setTimeout(() => setLiveStaffAlert(null), 10000);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        setStaffWsConnected(false);
        if (!closedByCleanup) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
    };

    connect();

    return () => {
      closedByCleanup = true;
      setStaffWsConnected(false);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (alertTimer) window.clearTimeout(alertTimer);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    };
  }, [staffMe, hasPerm]);

  const handleGoogleLogin = async () => {
    setLoginError(null);
    setLoginBusy(true);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      setFbUser(cred.user);
      await verifyStaffSession(cred.user);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول عبر Google');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleEmailPasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginBusy(true);
    try {
      const cred = await signInWithEmailAndPassword(auth, loginEmail.trim(), loginPassword);
      setFbUser(cred.user);
      await verifyStaffSession(cred.user);
    } catch {
      setLoginError('بيانات البريد الإلكتروني أو كلمة المرور غير صحيحة');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleAdminSignOut = async () => {
    await signOut(auth);
    setStaffMe(null);
    setPermissions([]);
    setAccessDeniedError(null);
  };

  if (authChecking) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center text-sm text-slate-500">
        جارٍ التحقق من صلاحيات فريق الإدارة...
      </div>
    );
  }

  // Signed into Firebase, but not authorized or suspended in staff_members
  if (fbUser && !staffMe) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center space-y-4">
        <Shield className="h-10 w-10 text-rose-700 mx-auto" />
        <h1 className="font-display text-xl font-bold text-slate-900">
          وصول مقيد لإدارة المنصة
        </h1>
        <p className="text-sm text-slate-600">
          {accessDeniedError || 'هذا الحساب غير مخوّل للوصول إلى لوحة الإدارة.'}
        </p>
        <p className="text-xs font-mono text-slate-500">{fbUser.email}</p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={handleAdminSignOut}
            className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 cursor-pointer"
          >
            تسجيل الخروج والدخول بحساب آخر
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            العودة للرئيسية
          </button>
        </div>
      </div>
    );
  }

  // Unauthenticated Firebase gate
  if (!fbUser || !staffMe) {
    return (
      <div className="mx-auto max-w-lg px-4 py-14">
        <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-900 text-teal-400 shrink-0">
              <Shield className="h-5 w-5" />
            </span>
            <div>
              <h1 className="font-display text-xl font-bold text-slate-950">
                بوابة إدارة منصة بوصلة
              </h1>
              <p className="text-xs text-slate-500">
                سجّل الدخول بحساب فريق الإدارة المصرّح به عبر Firebase
              </p>
            </div>
          </div>

          {loginError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {loginError}
            </div>
          )}

          <button
            type="button"
            disabled={loginBusy}
            onClick={handleGoogleLogin}
            className="w-full rounded-lg border border-slate-300 bg-white py-2.5 px-4 text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
          >
            <span>الدخول عبر حساب Google</span>
          </button>

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-slate-200" />
            <span className="mx-3 text-xs text-slate-400">أو بالبريد الإلكتروني</span>
            <div className="flex-grow border-t border-slate-200" />
          </div>

          <form onSubmit={handleEmailPasswordLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                البريد الإلكتروني الإداري
              </label>
              <input
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                كلمة المرور
              </label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loginBusy}
              className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {loginBusy ? 'جارٍ التحقق...' : 'تسجيل دخول الإدارة'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Action handlers
  const toggleUserStatus = async (userId: number, currentActive: boolean) => {
    setAdminError(null);
    setAdminNotice(null);
    try {
      await adminApiRequest(`/api/admin/users/${userId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !currentActive }),
      });
      setAdminNotice('تم تحديث حالة الحساب بنجاح');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر تحديث حالة الحساب');
    }
  };

  const handleApproveProvider = async (providerId: number) => {
    setAdminError(null);
    setAdminNotice(null);
    try {
      await adminApiRequest(`/api/admin/providers/${providerId}/approve`, { method: 'POST' });
      setAdminNotice('تم اعتماد وتفعيل مقدم الخدمة');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر اعتماد مقدم الخدمة');
    }
  };

  const handleSaveProviderEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProviderUser?.providerDetails) return;
    setAdminError(null);
    setAdminNotice(null);
    try {
      await adminApiRequest(`/api/admin/providers/${editingProviderUser.providerDetails.id}`, {
        method: 'PATCH',
        body: JSON.stringify(provEditForm),
      });
      setEditingProviderUser(null);
      setAdminNotice('تم تعديل بيانات مقدم الخدمة بنجاح');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر تعديل بيانات مقدم الخدمة');
    }
  };

  const handleUpdateRequestStatus = async (requestId: number, nextStatus: string) => {
    setAdminError(null);
    setAdminNotice(null);
    try {
      await adminApiRequest(`/api/admin/requests/${requestId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setAdminNotice('تم تحديث حالة الطلب');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر تحديث حالة الطلب');
    }
  };

  const handleSendRequestReply = async (requestId: number) => {
    if (replyText.trim().length < 2) return;
    setAdminError(null);
    setAdminNotice(null);
    try {
      await adminApiRequest(`/api/admin/requests/${requestId}/reply`, {
        method: 'POST',
        body: JSON.stringify({ message: replyText.trim() }),
      });
      setReplyingReqId(null);
      setReplyText('');
      setAdminNotice('تم إرسال الرد وحفظه في سجل الطلب');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر إرسال الرد');
    }
  };

  const handleSaveRequestEdit = async (requestId: number) => {
    setAdminError(null);
    setAdminNotice(null);
    try {
      await adminApiRequest(`/api/admin/requests/${requestId}`, {
        method: 'PATCH',
        body: JSON.stringify(reqEditForm),
      });
      setEditingReqId(null);
      setAdminNotice('تم حفظ تعديلات الطلب');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر تعديل الطلب');
    }
  };

  const handleDeleteRequest = async (requestId: number) => {
    setAdminError(null);
    setAdminNotice(null);
    try {
      await adminApiRequest(`/api/admin/requests/${requestId}`, { method: 'DELETE' });
      setConfirmDeleteReqId(null);
      setAdminNotice('تم حذف الطلب من النظام');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر حذف الطلب');
    }
  };

  const handleSaveIntegrations = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminNotice(null);
    setAdminError(null);
    try {
      const res = await adminApiRequest<{ config: IntegrationConfigData }>('/api/admin/integrations', {
        method: 'PUT',
        body: JSON.stringify({
          n8nEnabled,
          n8nWebhookUrl: n8nWebhookUrl || null,
          geminiEnabled,
        }),
      });
      setIntegrationConfig(res.config);
      setAdminNotice('تم حفظ إعدادات التكامل بنجاح');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر حفظ إعدادات التكامل');
    }
  };

  const handleTestN8n = async () => {
    setAdminNotice(null);
    setAdminError(null);
    try {
      await adminApiRequest('/api/admin/integrations/test-n8n', { method: 'POST' });
      setAdminNotice('تم الاتصال بنقطة n8n بنجاح');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'فشل الاتصال بنقطة n8n');
      await loadAdminData();
    }
  };

  const handleInviteStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminNotice(null);
    setAdminError(null);
    try {
      await adminApiRequest('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify({
          email: inviteEmail.trim(),
          displayName: inviteName.trim(),
          role: inviteRole,
        }),
      });
      setInviteEmail('');
      setInviteName('');
      setInviteRole('supervisor');
      setShowInviteForm(false);
      setAdminNotice('تمت إضافة عضو الفريق بنجاح');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر إضافة عضو الفريق');
    }
  };

  const handleUpdateStaff = async (
    memberId: string,
    patch: { role?: 'manager' | 'supervisor'; status?: 'active' | 'suspended' }
  ) => {
    setAdminNotice(null);
    setAdminError(null);
    try {
      await adminApiRequest(`/api/admin/staff/${encodeURIComponent(memberId)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setAdminNotice('تم تحديث صلاحيات العضو');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'تعذر تحديث بيانات العضو');
    }
  };

  const handleSendComplaintReply = async (complaintId: number, body: string) => {
    const res = await adminApiRequest<{ message: AdminComplaintMessage }>(
      `/api/admin/complaints/${complaintId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ body }),
      }
    );
    setAdminComplaints((prev) =>
      prev.map((c) => {
        if (c.id !== complaintId) return c;
        if (c.messages.some((m) => m.id === res.message.id)) return c;
        return {
          ...c,
          updatedAt: res.message.createdAt,
          status: c.status === 'open' ? 'in_progress' : c.status,
          messages: [...c.messages, res.message],
        };
      })
    );
  };

  const handleChangeComplaintStatus = async (complaintId: number, status: ComplaintStatus) => {
    const res = await adminApiRequest<{ complaint: { id: number; status: ComplaintStatus; updatedAt: string } }>(
      `/api/admin/complaints/${complaintId}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }
    );
    setAdminComplaints((prev) =>
      prev.map((c) =>
        c.id === complaintId
          ? { ...c, status: res.complaint.status, updatedAt: res.complaint.updatedAt }
          : c
      )
    );
  };

  const handleSendStaffChatMessage = async (body: string) => {
    const res = await adminApiRequest<{ message: StaffChatMessageItem }>('/api/admin/staff-chat', {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
    setStaffChatMessages((prev) =>
      prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
    );
  };

  const handleOpenComplaintNotification = async (notif: StaffNotificationItem) => {
    setStaffNotifMenuOpen(false);
    setLiveStaffAlert(null);
    if (!notif.isRead) {
      setStaffNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, isRead: true } : n))
      );
      try {
        await adminApiRequest(`/api/admin/notifications/${notif.id}/read`, { method: 'PATCH' });
      } catch {
        // Ignore transient read error
      }
    }
    setActiveTab('complaints');
    if (notif.ticketCode) {
      setFocusTicketCode(notif.ticketCode);
    }
  };

  const handleMarkAllStaffNotificationsRead = async () => {
    setStaffNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    try {
      await adminApiRequest('/api/admin/notifications/read-all', { method: 'POST' });
    } catch {
      // Ignore transient error
    }
  };

  const unreadStaffNotifs = staffNotifications.filter((n) => !n.isRead).length;

  const filteredRequests = requests.filter((r) => {
    if (reqFilter === 'no_available') return r.status === 'no_available_provider';
    if (reqFilter === 'no_suitable') return r.status === 'no_suitable_provider';
    return true;
  });

  const kpis = overview?.kpis;
  const analytics = overview?.analytics;
  const roleBadge = ROLE_LABELS[staffMe.role] || ROLE_LABELS.supervisor;

  const availableTabs: Array<{
    id: typeof activeTab;
    label: string;
    icon: typeof BarChart3;
    visible: boolean;
  }> = [
    {
      id: 'overview',
      label: 'الإحصائيات وتحليل السوق',
      icon: BarChart3,
      visible: hasPerm('reports.view'),
    },
    {
      id: 'requests',
      label: `طلبات الخدمات (${requests.length})`,
      icon: FileText,
      visible: hasPerm('requests.view'),
    },
    {
      id: 'users',
      label: `مقدمو الخدمة والمستخدمون (${users.length})`,
      icon: Users,
      visible: hasPerm('providers.view'),
    },
    {
      id: 'complaints',
      label:
        unreadStaffNotifs > 0
          ? `الشكاوى (${adminComplaints.length}) · ${unreadStaffNotifs} جديد`
          : `الشكاوى (${adminComplaints.length})`,
      icon: MessageSquare,
      visible: hasPerm('complaints.view'),
    },
    {
      id: 'staff_chat',
      label: `محادثة الفريق (${staffChatMembers.length})`,
      icon: Users,
      visible: hasPerm('staff_chat.access'),
    },
    {
      id: 'integrations',
      label: 'التكامل والأتمتة',
      icon: Webhook,
      visible: hasPerm('settings.manage'),
    },
    {
      id: 'staff',
      label: `فريق الإدارة (${staffList.length})`,
      icon: UserCheck,
      visible: hasPerm('staff.manage'),
    },
    {
      id: 'audit',
      label: 'سجل النشاط',
      icon: ClipboardList,
      visible: hasPerm('audit.view'),
    },
  ];

  return (
    <div className="mx-auto max-w-7xl px-3 py-5 sm:px-6 sm:py-8 lg:px-8 space-y-6 sm:space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-5 sm:pb-6">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-950">
              لوحة إدارة منصة بوصلة
            </h1>
            <span className={`inline-flex items-center rounded-md px-2.5 py-1 text-xs font-bold ${roleBadge.tone}`}>
              {roleBadge.label}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-600 break-words">
            مرحباً {staffMe.displayName} (<span className="font-mono break-all">{staffMe.email}</span>)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {hasPerm('complaints.view') && (
            <div ref={staffNotifRef} className="relative flex-1 sm:flex-initial">
              <button
                type="button"
                onClick={() => setStaffNotifMenuOpen((prev) => !prev)}
                aria-label="إشعارات الشكاوى"
                aria-expanded={staffNotifMenuOpen}
                className="relative w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Bell className="h-4 w-4 text-slate-700 shrink-0" />
                <span>إشعارات الشكاوى</span>
                {unreadStaffNotifs > 0 && (
                  <span className="inline-flex min-w-[18px] h-[18px] items-center justify-center rounded-md bg-rose-600 px-1 font-mono text-[10px] font-bold text-white tabular-nums">
                    {unreadStaffNotifs > 99 ? '99+' : unreadStaffNotifs}
                  </span>
                )}
              </button>

              {staffNotifMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40 bg-slate-950/30 sm:hidden"
                    onClick={() => setStaffNotifMenuOpen(false)}
                    aria-hidden="true"
                  />
                  <div className="fixed inset-x-3 top-20 z-50 sm:inset-x-auto sm:top-full sm:absolute sm:end-0 sm:mt-2 sm:w-80 rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
                    <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                      <span className="text-xs font-bold text-slate-900">
                        إشعارات الشكاوى ({unreadStaffNotifs})
                      </span>
                      <div className="flex items-center gap-3">
                        {unreadStaffNotifs > 0 && (
                          <button
                            type="button"
                            onClick={handleMarkAllStaffNotificationsRead}
                            className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            تحديد الكل كمقروء
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setStaffNotifMenuOpen(false)}
                          className="sm:hidden p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                          aria-label="إغلاق قائمة الإشعارات"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <div className="border-b border-slate-100 px-3 py-2.5 bg-slate-50/70">
                      <MobilePushToggle
                        mode="staff"
                        variant="compact"
                        getStaffToken={async () =>
                          auth.currentUser ? auth.currentUser.getIdToken() : null
                        }
                      />
                    </div>
                    <div className="max-h-[60vh] sm:max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {staffNotifications.length === 0 ? (
                        <div className="px-4 py-8 text-center text-xs text-slate-500">
                          لا توجد إشعارات شكاوى حالياً.
                        </div>
                      ) : (
                        staffNotifications.slice(0, 20).map((notif) => (
                          <button
                            key={notif.id}
                            type="button"
                            onClick={() => handleOpenComplaintNotification(notif)}
                            className={`w-full text-start px-4 py-3 transition-colors hover:bg-slate-50 cursor-pointer ${
                              !notif.isRead ? 'bg-amber-50/50' : 'bg-white'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-xs font-bold text-slate-900 [overflow-wrap:anywhere]">
                                {notif.title}
                              </span>
                              {!notif.isRead && (
                                <span className="h-2 w-2 rounded-full bg-rose-600 shrink-0 mt-1" />
                              )}
                            </div>
                            <p className="mt-1 text-xs text-slate-600 leading-relaxed line-clamp-2 [overflow-wrap:anywhere]">
                              {notif.message}
                            </p>
                            <div className="mt-1 font-mono text-[10px] text-slate-400 tabular-nums">
                              {new Date(notif.createdAt).toLocaleString('ar-EG')}
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={loadAdminData}
            className="flex-1 sm:flex-initial rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap text-center"
          >
            تحديث البيانات
          </button>
          <button
            type="button"
            onClick={handleAdminSignOut}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer whitespace-nowrap"
          >
            <LogOut className="h-3.5 w-3.5 shrink-0" />
            <span>خروج الإدارة</span>
          </button>
        </div>
      </div>

      {hasPerm('complaints.view') && (
        <MobilePushToggle
          mode="staff"
          getStaffToken={async () => (auth.currentUser ? auth.currentUser.getIdToken() : null)}
          title="إشعارات الشكاوى على شريط الجوال لطاقم الإدارة"
          description="فعّل التنبيهات لتظهر الشكاوى والرسائل الجديدة فوراً على شريط إشعارات جوالك مثل واتساب (للمالك والمدير والمشرف)."
        />
      )}

      {liveStaffAlert && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-600 text-white shrink-0">
              <Bell className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-bold text-amber-950">{liveStaffAlert.title}</div>
              <div className="text-xs text-amber-900 truncate">{liveStaffAlert.message}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleOpenComplaintNotification(liveStaffAlert)}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              فتح الشكوى
            </button>
            <button
              type="button"
              onClick={() => setLiveStaffAlert(null)}
              className="p-1 text-amber-700 hover:text-amber-950 cursor-pointer"
              aria-label="إغلاق التنبيه"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {adminNotice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {adminNotice}
        </div>
      )}
      {adminError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {adminError}
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 max-w-full overflow-x-auto sm:flex-wrap">
        {availableTabs
          .filter((t) => t.visible)
          .map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-md px-3 sm:px-3.5 py-2 text-xs sm:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeTab === tab.id
                    ? 'bg-white text-slate-950 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
      </div>

      {/* Tab: Overview & Analytics */}
      {activeTab === 'overview' && hasPerm('reports.view') && (
        <div className="space-y-6 sm:space-y-8">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            {[
              { label: 'إجمالي المستخدمين', value: kpis?.totalUsers ?? 0 },
              { label: 'عدد طالبي الخدمات', value: kpis?.totalSeekers ?? 0 },
              { label: 'عدد مقدمي المهارات', value: kpis?.totalProviders ?? 0 },
              { label: 'إجمالي طلبات الخدمات', value: kpis?.totalRequests ?? 0 },
              { label: 'الطلبات التي تمت مطابقتها', value: kpis?.matchedRequests ?? 0 },
              { label: 'الطلبات بدون مقدم متاح بالوقت', value: kpis?.unavailableRequests ?? 0 },
              { label: 'المطابقات الناجحة (المتاحة)', value: kpis?.successfulMatchesCount ?? 0 },
              { label: 'متوسط درجة التوافق', value: `${kpis?.avgMatchScore ?? 0}%` },
            ].map((item, idx) => (
              <div key={idx} className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-1">
                <div className="text-[11px] sm:text-xs font-medium text-slate-500">{item.label}</div>
                <div className="font-mono text-xl sm:text-2xl font-bold text-slate-950 tabular-nums">
                  {item.value}
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  تحليل الطلب والعرض وفجوات المهارات
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  رصد الخدمات والمناطق الأكثر طلباً والمهارات التي يقل فيها المعروض فعلياً
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 tabular-nums">
                <span>نسبة توفر مقدمين مناسبين: {analytics?.suitableRate ?? 0}%</span>
                <span aria-hidden="true">·</span>
                <span>نسبة عدم التوفر بالوقت المطلوب: {analytics?.unavailableRate ?? 0}%</span>
              </div>
            </div>

            {!analytics?.hasSufficientData ? (
              <div className="py-10 text-center text-sm text-slate-500">
                لا توجد بيانات كافية للتحليل حالياً.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-900">أكثر الخدمات طلباً</h3>
                  {analytics.topServices.length === 0 ? (
                    <p className="text-xs text-slate-500">لا توجد طلبات مصنفة بعد.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg">
                      {analytics.topServices.map((row) => (
                        <div key={row.label} className="flex items-center justify-between px-4 py-2.5 text-sm">
                          <span>{row.label}</span>
                          <span className="font-mono font-semibold tabular-nums">{row.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-900">المناطق الأكثر طلباً</h3>
                  {analytics.topLocations.length === 0 ? (
                    <p className="text-xs text-slate-500">لا توجد مواقع مسجلة بعد.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg">
                      {analytics.topLocations.map((row) => (
                        <div key={row.label} className="flex items-center justify-between px-4 py-2.5 text-sm">
                          <span>{row.label}</span>
                          <span className="font-mono font-semibold tabular-nums">{row.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-900">الطلبات حسب الفترات الزمنية</h3>
                  {analytics.requestsByTimePeriod.length === 0 ? (
                    <p className="text-xs text-slate-500">لا توجد بيانات زمنية محددة بعد.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg">
                      {analytics.requestsByTimePeriod.map((row) => (
                        <div key={row.label} className="flex items-center justify-between px-4 py-2.5 text-sm">
                          <span>{row.label}</span>
                          <span className="font-mono font-semibold tabular-nums">{row.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-900">فجوات المهارات (الطلب مقابل العرض)</h3>
                  {analytics.skillGaps.length === 0 ? (
                    <p className="text-xs text-slate-500">لا توجد بيانات كافية لتحليل الفجوات.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg">
                      {analytics.skillGaps.map((g) => (
                        <div key={g.skill} className="flex items-center justify-between px-4 py-2.5 text-sm">
                          <span>{g.skill}</span>
                          <span className="font-mono text-xs text-slate-600 tabular-nums">
                            طلب: {g.demandCount} / مقدمون: {g.supplyCount}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab: Requests Management */}
      {activeTab === 'requests' && hasPerm('requests.view') && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'all', label: 'جميع الطلبات' },
              { id: 'no_available', label: 'لم تجد مقدماً متاحاً بالوقت' },
              { id: 'no_suitable', label: 'لم تجد مقدماً مناسباً' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setReqFilter(f.id as typeof reqFilter)}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer ${
                  reqFilter === f.id
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {filteredRequests.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              لا توجد طلبات خدمات مسجلة في هذه الفئة حتى الآن.
            </div>
          ) : (
            <div className="space-y-4">
              {filteredRequests.map((r) => (
                <div key={r.id} className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs text-slate-500">
                        العميل: {r.seekerName} ({r.seekerEmail}) ·{' '}
                        <span className="font-mono">{r.requestUuid.slice(0, 8)}</span>
                      </div>
                      <h3 className="font-display text-base font-bold text-slate-950 mt-1 [overflow-wrap:anywhere]">
                        {r.rawDescription}
                      </h3>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {hasPerm('requests.update_status') ? (
                        <select
                          value={r.status}
                          onChange={(e) => handleUpdateRequestStatus(r.id, e.target.value)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                        >
                          {REQUEST_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs font-semibold text-slate-800">{r.status}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                    <span>الموقع: {r.city}{r.area ? ` - ${r.area}` : ''}</span>
                    {r.requestedDate && r.requestedTime && (
                      <span className="font-mono tabular-nums">
                        الموعد: {r.requestedDate} · {r.requestedTime}
                      </span>
                    )}
                    <span>الخدمة المستخرجة: {r.extractedService || 'قيد/بدون تصنيف'}</span>
                    <span className="tabular-nums">
                      متاح: {r.availableMatches.length} | غير متاح: {r.unavailableMatches.length}
                    </span>
                  </div>

                  {r.additionalDetails && (
                    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700 whitespace-pre-line [overflow-wrap:anywhere]">
                      {r.additionalDetails}
                    </div>
                  )}

                  {/* Request Action Bar */}
                  {(hasPerm('requests.reply') ||
                    hasPerm('requests.edit') ||
                    hasPerm('requests.delete')) && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                      {hasPerm('requests.reply') && (
                        <button
                          type="button"
                          onClick={() => {
                            setReplyingReqId(replyingReqId === r.id ? null : r.id);
                            setReplyText('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                          <span>رد على العميل</span>
                        </button>
                      )}
                      {hasPerm('requests.edit') && (
                        <button
                          type="button"
                          onClick={() => {
                            if (editingReqId === r.id) {
                              setEditingReqId(null);
                            } else {
                              setEditingReqId(r.id);
                              setReqEditForm({
                                extractedService: r.extractedService || '',
                                city: r.city || '',
                                area: r.area || '',
                                additionalDetails: r.additionalDetails || '',
                              });
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span>تعديل</span>
                        </button>
                      )}
                      {hasPerm('requests.delete') && (
                        confirmDeleteReqId === r.id ? (
                          <div className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1">
                            <span className="text-xs font-semibold text-rose-900">تأكيد الحذف؟</span>
                            <button
                              type="button"
                              onClick={() => handleDeleteRequest(r.id)}
                              className="rounded bg-rose-700 px-2 py-1 text-xs font-semibold text-white hover:bg-rose-800 cursor-pointer"
                            >
                              نعم، احذف
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteReqId(null)}
                              className="rounded px-2 py-1 text-xs font-medium text-slate-700 hover:bg-rose-100 cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteReqId(r.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>حذف</span>
                          </button>
                        )
                      )}
                    </div>
                  )}

                  {replyingReqId === r.id && hasPerm('requests.reply') && (
                    <div className="flex flex-col sm:flex-row gap-2 pt-2">
                      <input
                        type="text"
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        placeholder="اكتب الرد للعميل..."
                        className="w-full sm:flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleSendRequestReply(r.id)}
                        className="w-full sm:w-auto rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 cursor-pointer"
                      >
                        إرسال الرد
                      </button>
                    </div>
                  )}

                  {editingReqId === r.id && hasPerm('requests.edit') && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={reqEditForm.extractedService}
                          onChange={(e) =>
                            setReqEditForm((f) => ({ ...f, extractedService: e.target.value }))
                          }
                          placeholder="الخدمة"
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                        />
                        <input
                          type="text"
                          value={reqEditForm.city}
                          onChange={(e) => setReqEditForm((f) => ({ ...f, city: e.target.value }))}
                          placeholder="المدينة"
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                        />
                        <input
                          type="text"
                          value={reqEditForm.area}
                          onChange={(e) => setReqEditForm((f) => ({ ...f, area: e.target.value }))}
                          placeholder="المنطقة"
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                        />
                      </div>
                      <textarea
                        rows={2}
                        value={reqEditForm.additionalDetails}
                        onChange={(e) =>
                          setReqEditForm((f) => ({ ...f, additionalDetails: e.target.value }))
                        }
                        placeholder="ملاحظات الطلب"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingReqId(null)}
                          className="px-3 py-1.5 text-xs text-slate-600 cursor-pointer"
                        >
                          إلغاء
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveRequestEdit(r.id)}
                          className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white cursor-pointer"
                        >
                          حفظ التعديلات
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab: Providers & Users Management */}
      {activeTab === 'users' && hasPerm('providers.view') && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-4 w-4 text-slate-400 absolute start-3 top-3" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="ابحث بالاسم أو البريد أو المدينة..."
                className="w-full rounded-lg border border-slate-300 bg-white ps-10 pe-3.5 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <select
              value={userRoleFilter}
              onChange={(e) => setUserRoleFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm"
            >
              <option value="all">جميع الحسابات</option>
              <option value="seeker">طالبو الخدمات</option>
              <option value="provider">مقدمو المهارات</option>
            </select>
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3 text-start">الاسم</th>
                  <th className="px-4 py-3 text-start">البريد الإلكتروني</th>
                  <th className="px-4 py-3 text-start">النوع</th>
                  <th className="px-4 py-3 text-start">الموقع</th>
                  <th className="px-4 py-3 text-start">تاريخ التسجيل</th>
                  <th className="px-4 py-3 text-start">الحالة</th>
                  <th className="px-4 py-3 text-start">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      لا يوجد مستخدمون مسجلون مطابقون للبحث.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-medium text-slate-900">{u.fullName}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">{u.email}</td>
                      <td className="px-4 py-3 text-xs">
                        {u.role === 'provider'
                          ? 'مقدم مهارة'
                          : u.role === 'admin'
                            ? 'مدير'
                            : 'طالب خدمة'}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {u.city || '-'} {u.area ? `- ${u.area}` : ''}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums">
                        {new Date(u.createdAt).toLocaleDateString('ar-EG')}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold">
                        {u.isActive ? (
                          <span className="text-emerald-700">نشط</span>
                        ) : (
                          <span className="text-rose-700">موقوف</span>
                        )}
                      </td>
                      <td className="px-4 py-3 flex flex-wrap items-center gap-3 text-xs">
                        {u.providerDetails && (
                          <button
                            type="button"
                            onClick={() => setSelectedUser(u)}
                            className="font-semibold text-teal-700 hover:underline cursor-pointer"
                          >
                            عرض المهارات
                          </button>
                        )}
                        {u.providerDetails && hasPerm('providers.edit') && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingProviderUser(u);
                              setProvEditForm({
                                primaryProfession: u.providerDetails!.primaryProfession,
                                city: u.providerDetails!.city,
                                area: u.providerDetails!.area,
                                yearsExperience: u.providerDetails!.yearsExperience,
                                acceptingRequests: u.providerDetails!.acceptingRequests,
                                bio: u.providerDetails!.bio || '',
                              });
                            }}
                            className="font-semibold text-slate-700 hover:underline cursor-pointer"
                          >
                            تعديل
                          </button>
                        )}
                        {u.providerDetails && !u.isActive && hasPerm('providers.approve') && (
                          <button
                            type="button"
                            onClick={() => handleApproveProvider(u.providerDetails!.id)}
                            className="font-semibold text-emerald-700 hover:underline cursor-pointer"
                          >
                            اعتماد
                          </button>
                        )}
                        {hasPerm('providers.suspend') && (
                          <button
                            type="button"
                            onClick={() => toggleUserStatus(u.id, u.isActive)}
                            className="font-semibold text-slate-700 hover:text-slate-950 cursor-pointer"
                          >
                            {u.isActive ? 'تعليق' : 'تفعيل'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards (< 768px) */}
          <div className="md:hidden space-y-3">
            {users.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                لا يوجد مستخدمون مسجلون مطابقون للبحث.
              </div>
            ) : (
              users.map((u) => (
                <div
                  key={u.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-display text-sm font-bold text-slate-950">
                        {u.fullName}
                      </div>
                      <div className="font-mono text-xs text-slate-600 break-all">{u.email}</div>
                    </div>
                    <span
                      className={`shrink-0 text-xs font-semibold ${
                        u.isActive ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {u.isActive ? 'نشط' : 'موقوف'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                    <span>
                      {u.role === 'provider'
                        ? 'مقدم مهارة'
                        : u.role === 'admin'
                          ? 'مدير'
                          : 'طالب خدمة'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {u.city || '-'} {u.area ? `- ${u.area}` : ''}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-slate-500">
                      {new Date(u.createdAt).toLocaleDateString('ar-EG')}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
                    {u.providerDetails && (
                      <button
                        type="button"
                        onClick={() => setSelectedUser(u)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold text-teal-800 cursor-pointer"
                      >
                        عرض المهارات
                      </button>
                    )}
                    {u.providerDetails && hasPerm('providers.edit') && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProviderUser(u);
                          setProvEditForm({
                            primaryProfession: u.providerDetails!.primaryProfession,
                            city: u.providerDetails!.city,
                            area: u.providerDetails!.area,
                            yearsExperience: u.providerDetails!.yearsExperience,
                            acceptingRequests: u.providerDetails!.acceptingRequests,
                            bio: u.providerDetails!.bio || '',
                          });
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 cursor-pointer"
                      >
                        تعديل
                      </button>
                    )}
                    {u.providerDetails && !u.isActive && hasPerm('providers.approve') && (
                      <button
                        type="button"
                        onClick={() => handleApproveProvider(u.providerDetails!.id)}
                        className="rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white cursor-pointer"
                      >
                        اعتماد
                      </button>
                    )}
                    {hasPerm('providers.suspend') && (
                      <button
                        type="button"
                        onClick={() => toggleUserStatus(u.id, u.isActive)}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 cursor-pointer"
                      >
                        {u.isActive ? 'تعليق' : 'تفعيل'}
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {selectedUser?.providerDetails && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-bold text-slate-900">
                  بيانات مقدم المهارة: {selectedUser.fullName}
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedUser(null)}
                  className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  إغلاق
                </button>
              </div>
              <div className="text-sm text-slate-700 space-y-1">
                <div>المهنة الأساسية: {selectedUser.providerDetails.primaryProfession}</div>
                <div>سنوات الخبرة: {selectedUser.providerDetails.yearsExperience}</div>
                <div>مرات الظهور في المطابقة: {selectedUser.providerDetails.matchAppearancesCount}</div>
                <div>
                  المهارات:{' '}
                  {selectedUser.providerDetails.skills.map((s) => s.skillName).join(' · ') || 'لا توجد'}
                </div>
              </div>
            </div>
          )}

          {editingProviderUser?.providerDetails && hasPerm('providers.edit') && (
            <form
              onSubmit={handleSaveProviderEdit}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-bold text-slate-900">
                  تعديل مقدم الخدمة: {editingProviderUser.fullName}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingProviderUser(null)}
                  className="text-xs text-slate-500 cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  value={provEditForm.primaryProfession}
                  onChange={(e) =>
                    setProvEditForm((f) => ({ ...f, primaryProfession: e.target.value }))
                  }
                  placeholder="المهنة"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  required
                  value={provEditForm.city}
                  onChange={(e) => setProvEditForm((f) => ({ ...f, city: e.target.value }))}
                  placeholder="المدينة"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  required
                  value={provEditForm.area}
                  onChange={(e) => setProvEditForm((f) => ({ ...f, area: e.target.value }))}
                  placeholder="المنطقة"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={provEditForm.yearsExperience}
                  onChange={(e) =>
                    setProvEditForm((f) => ({ ...f, yearsExperience: Number(e.target.value) || 0 }))
                  }
                  placeholder="سنوات الخبرة"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <textarea
                rows={2}
                value={provEditForm.bio}
                onChange={(e) => setProvEditForm((f) => ({ ...f, bio: e.target.value }))}
                placeholder="النبذة التعريفية"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-5 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                حفظ بيانات مقدم الخدمة
              </button>
            </form>
          )}
        </div>
      )}

      {/* Tab: Complaints */}
      {activeTab === 'complaints' && hasPerm('complaints.view') && (
        <AdminComplaintsPanel
          complaints={adminComplaints}
          canReply={hasPerm('complaints.reply')}
          roleLabels={ROLE_LABELS}
          focusTicketCode={focusTicketCode}
          onClearFocusTicket={() => setFocusTicketCode(null)}
          onSendReply={handleSendComplaintReply}
          onChangeStatus={handleChangeComplaintStatus}
        />
      )}

      {/* Tab: Internal Staff Team Chat */}
      {activeTab === 'staff_chat' && hasPerm('staff_chat.access') && (
        <AdminStaffChatPanel
          currentStaffId={staffMe.id}
          members={staffChatMembers}
          messages={staffChatMessages}
          onlineStaffIds={onlineStaffIds}
          wsConnected={staffWsConnected}
          roleLabels={ROLE_LABELS}
          onSendMessage={handleSendStaffChatMessage}
        />
      )}

      {/* Tab: Integrations & Automation Settings (Owner Only) */}
      {activeTab === 'integrations' && hasPerm('settings.manage') && (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="lg:col-span-5 space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-slate-900">
                حالة أسرار الخادم
              </h2>
              <div className="space-y-2.5 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-700">مفتاح Gemini API (الخادم)</span>
                  <span
                    className={`font-semibold ${
                      integrationConfig?.hasGeminiApiKey ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {integrationConfig?.hasGeminiApiKey ? 'مهيأ في الخادم' : 'غير مضبوط'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-700">رمز التحقق من n8n (N8N_WEBHOOK_SECRET)</span>
                  <span
                    className={`font-semibold ${
                      integrationConfig?.hasN8nSecret ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {integrationConfig?.hasN8nSecret ? 'مهيأ في الخادم' : 'غير مضبوط'}
                  </span>
                </div>
              </div>
              <p className="text-xs text-slate-500">
                تُدار مفاتيح API والأسرار حصراً عبر متغيرات البيئة (Secrets) في الخادم ولا تصل إلى المتصفح.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-slate-900">
                توجيه المعالجة والأتمتة
              </h2>
              <form onSubmit={handleSaveIntegrations} className="space-y-4">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-sm font-medium text-slate-800">
                    تفعيل التحليل المباشر عبر Gemini
                  </span>
                  <input
                    type="checkbox"
                    checked={geminiEnabled}
                    onChange={(e) => setGeminiEnabled(e.target.checked)}
                    className="h-4 w-4"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-sm font-medium text-slate-800">
                    تفعيل توجيه الطلبات إلى n8n
                  </span>
                  <input
                    type="checkbox"
                    checked={n8nEnabled}
                    onChange={(e) => setN8nEnabled(e.target.checked)}
                    className="h-4 w-4"
                  />
                </label>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    رابط Webhook الخاص بـ n8n
                  </label>
                  <input
                    type="url"
                    value={n8nWebhookUrl}
                    onChange={(e) => setN8nWebhookUrl(e.target.value)}
                    placeholder="https://n8n.example.com/webhook/bawsala"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="submit"
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                  >
                    حفظ الإعدادات
                  </button>
                  <button
                    type="button"
                    onClick={handleTestN8n}
                    className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                  >
                    اختبار الاتصال بـ n8n
                  </button>
                </div>
              </form>
            </div>
          </div>

          <div className="lg:col-span-7 space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Activity className="h-5 w-5 text-slate-700" />
                <h2 className="font-display text-lg font-bold text-slate-900">سجل عمليات الأتمتة</h2>
              </div>
              {logs.length === 0 ? (
                <p className="text-sm text-slate-500 py-6 text-center">
                  لا توجد عمليات مسجلة بعد.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
                  {logs.map((log) => (
                    <div key={log.id} className="py-3 flex items-start justify-between gap-4 text-xs">
                      <div className="space-y-1">
                        <div className="font-semibold text-slate-900">
                          {log.source} · {log.eventType}
                        </div>
                        {log.errorMessage && (
                          <div className="text-rose-700">{log.errorMessage}</div>
                        )}
                        <div className="font-mono text-slate-400">
                          {new Date(log.createdAt).toLocaleString('ar-EG')}
                        </div>
                      </div>
                      <span
                        className={`font-semibold ${
                          log.status === 'success'
                            ? 'text-emerald-700'
                            : log.status === 'failed'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {log.status === 'success' ? (
                          <span className="inline-flex items-center gap-1">
                            <CheckCircle2 className="h-3.5 w-3.5" /> نجاح
                          </span>
                        ) : (
                          log.status
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab: Admin Team Management (Owner Only) */}
      {activeTab === 'staff' && hasPerm('staff.manage') && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-950">فريق الإدارة</h2>
              <p className="text-xs text-slate-500">
                إدارة أعضاء الإدارة وتوزيع أدوارهم (مدير / مشرف) — المالك محفوظ ولا يمكن تعديله أو تعليقه.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowInviteForm((v) => !v)}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>إضافة مشرف/مدير</span>
            </button>
          </div>

          {showInviteForm && (
            <form
              onSubmit={handleInviteStaff}
              className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
            >
              <h3 className="font-display text-base font-bold text-slate-900">
                إضافة عضو جديد إلى فريق الإدارة
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="الاسم الكامل"
                  className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-teal-600 focus:outline-none"
                />
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="البريد الإلكتروني (Firebase)"
                  className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-teal-600 focus:outline-none"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as 'manager' | 'supervisor')}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm"
                >
                  <option value="supervisor">مشرف (متابعة الطلبات والرد فقط)</option>
                  <option value="manager">مدير (إدارة الطلبات ومقدمي الخدمة والتقارير)</option>
                </select>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowInviteForm(false)}
                  className="px-4 py-2 text-xs text-slate-600 cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-teal-700 px-5 py-2 text-xs font-semibold text-white hover:bg-teal-800 cursor-pointer"
                >
                  حفظ وإضافة
                </button>
              </div>
            </form>
          )}

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3 text-start">الاسم</th>
                  <th className="px-4 py-3 text-start">البريد الإلكتروني</th>
                  <th className="px-4 py-3 text-start">الدور</th>
                  <th className="px-4 py-3 text-start">الحالة</th>
                  <th className="px-4 py-3 text-start">آخر دخول</th>
                  <th className="px-4 py-3 text-start">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staffList.map((member) => {
                  const mRole = ROLE_LABELS[member.role] || ROLE_LABELS.supervisor;
                  const isImmutable = member.role === 'owner' || member.id === staffMe.id;
                  return (
                    <tr key={member.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-medium text-slate-900">{member.displayName}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">{member.email}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-block rounded px-2 py-0.5 text-xs font-bold ${mRole.tone}`}>
                          {mRole.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold">
                        {member.status === 'active' ? (
                          <span className="text-emerald-700">نشط</span>
                        ) : (
                          <span className="text-rose-700">معلق</span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums">
                        {member.lastLoginAt
                          ? new Date(member.lastLoginAt).toLocaleString('ar-EG')
                          : 'لم يسجل دخول بعد'}
                      </td>
                      <td className="px-4 py-3">
                        {isImmutable ? (
                          <span className="text-xs text-slate-400">محمي</span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <select
                              value={member.role}
                              onChange={(e) =>
                                handleUpdateStaff(member.id, {
                                  role: e.target.value as 'manager' | 'supervisor',
                                })
                              }
                              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                            >
                              <option value="manager">مدير</option>
                              <option value="supervisor">مشرف</option>
                            </select>
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateStaff(member.id, {
                                  status: member.status === 'active' ? 'suspended' : 'active',
                                })
                              }
                              className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                            >
                              {member.status === 'active' ? 'تعليق' : 'تفعيل'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards (< 768px) */}
          <div className="md:hidden space-y-3">
            {staffList.map((member) => {
              const mRole = ROLE_LABELS[member.role] || ROLE_LABELS.supervisor;
              const isImmutable = member.role === 'owner' || member.id === staffMe.id;
              return (
                <div
                  key={member.id}
                  className="chat-card-safe rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-display text-sm font-bold text-slate-950">
                        {member.displayName}
                      </div>
                      <div className="font-mono text-xs text-slate-600 break-all">{member.email}</div>
                    </div>
                    <span className={`shrink-0 rounded px-2 py-0.5 text-xs font-bold ${mRole.tone}`}>
                      {mRole.label}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 border-t border-slate-100 pt-2">
                    <span className={member.status === 'active' ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                      {member.status === 'active' ? 'نشط' : 'معلق'}
                    </span>
                    <span className="font-mono tabular-nums">
                      {member.lastLoginAt
                        ? new Date(member.lastLoginAt).toLocaleDateString('ar-EG')
                        : 'لم يسجل دخول بعد'}
                    </span>
                  </div>
                  {!isImmutable && (
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      <select
                        value={member.role}
                        onChange={(e) =>
                          handleUpdateStaff(member.id, {
                            role: e.target.value as 'manager' | 'supervisor',
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                      >
                        <option value="manager">تغيير إلى: مدير</option>
                        <option value="supervisor">تغيير إلى: مشرف</option>
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateStaff(member.id, {
                            status: member.status === 'active' ? 'suspended' : 'active',
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 cursor-pointer"
                      >
                        {member.status === 'active' ? 'تعليق العضو' : 'تفعيل العضو'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Tab: Audit Logs (Owner Only) */}
      {activeTab === 'audit' && hasPerm('audit.view') && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-950">سجل النشاط الإداري</h2>
              <p className="text-xs text-slate-500">توثيق جميع الإجراءات التي نفذها فريق الإدارة</p>
            </div>
            <select
              value={auditActorFilter}
              onChange={(e) => setAuditActorFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs sm:text-sm"
            >
              <option value="">جميع أعضاء الإدارة</option>
              {staffList.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName} ({ROLE_LABELS[m.role]?.label || m.role})
                </option>
              ))}
            </select>
          </div>

          {auditLogsList.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              لا توجد عمليات مسجلة في سجل النشاط حتى الآن.
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
              {auditLogsList.map((log) => (
                <div key={log.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-slate-900">{log.action}</span>
                      <span className="text-slate-500">
                        · {log.targetType}
                        {log.targetId ? ` #${log.targetId}` : ''}
                      </span>
                    </div>
                    <div className="text-slate-600">
                      بواسطة: {log.actorName || 'غير معروف'}{' '}
                      {log.actorEmail ? `(${log.actorEmail})` : ''}
                    </div>
                  </div>
                  <div className="font-mono text-slate-400 tabular-nums shrink-0">
                    {new Date(log.createdAt).toLocaleString('ar-EG')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
