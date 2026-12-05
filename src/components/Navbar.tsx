import { Bell, Briefcase, ChevronDown, Compass, Layers, LogIn, LogOut, Menu, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import {
  showForegroundSystemNotification,
  syncUserPushSubscriptionIfGranted,
} from '../lib/pushClient.ts';
import { playNotificationChime } from '../lib/sound.ts';
import type { NotificationItem } from '../types.ts';
import { MobilePushToggle } from './MobilePushToggle.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface NavbarProps {
  currentPath: string;
  onNavigate: (path: string) => void;
}

export function Navbar({ currentPath, onNavigate }: NavbarProps) {
  const { profile, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [authMenuOpen, setAuthMenuOpen] = useState(false);
  const [professionsMenuOpen, setProfessionsMenuOpen] = useState(false);
  const [notifMenuOpen, setNotifMenuOpen] = useState(false);
  const [notificationsList, setNotificationsList] = useState<NotificationItem[]>([]);
  const [liveToast, setLiveToast] = useState<NotificationItem | null>(null);
  const [quickProfessions, setQuickProfessions] = useState<
    Array<{ profession: string; providersCount: number }>
  >([]);
  const authMenuRef = useRef<HTMLDivElement | null>(null);
  const professionsMenuRef = useRef<HTMLDivElement | null>(null);
  const notifMenuRef = useRef<HTMLDivElement | null>(null);

  const dashboardPath =
    profile?.role === 'admin'
      ? '/admin'
      : profile?.role === 'provider'
        ? '/provider'
        : '/dashboard';

  const loadNotifications = useCallback(async () => {
    if (!profile) {
      setNotificationsList([]);
      return;
    }
    try {
      const res = await apiRequest<{ notifications: NotificationItem[] }>('/api/notifications');
      setNotificationsList(res.notifications);
    } catch {
      // Ignore transient notification fetch failure
    }
  }, [profile]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    if (profile) {
      void syncUserPushSubscriptionIfGranted();
    }
  }, [profile]);

  useEffect(() => {
    const handleUpdated = () => {
      loadNotifications();
    };
    window.addEventListener('bawsala:notifications-updated', handleUpdated);
    return () => window.removeEventListener('bawsala:notifications-updated', handleUpdated);
  }, [loadNotifications]);

  useEffect(() => {
    if (!profile) return;

    let closedByCleanup = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let toastTimer: number | null = null;

    const connect = () => {
      if (closedByCleanup) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);

      ws.onopen = () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'join_user_notifications' }));
        }
      };

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(String(event.data || '{}')) as {
            type?: string;
            notification?: NotificationItem;
            refreshOpportunities?: boolean;
          };
          if (payload.type === 'notification:new' && payload.notification) {
            const incoming = payload.notification;
            setNotificationsList((prev) =>
              prev.some((n) => n.id === incoming.id) ? prev : [incoming, ...prev]
            );
            setLiveToast(incoming);
            playNotificationChime();
            const notifTargetUrl =
              profile.role === 'provider'
                ? '/provider?tab=opportunities'
                : profile.role === 'admin'
                  ? '/admin'
                  : '/dashboard';
            void showForegroundSystemNotification({
              title: incoming.title,
              body: incoming.message,
              url: notifTargetUrl,
              tag: `bawsala-notif-${incoming.id}`,
            });
            if (toastTimer) window.clearTimeout(toastTimer);
            toastTimer = window.setTimeout(() => setLiveToast(null), 9000);

            window.dispatchEvent(
              new CustomEvent('bawsala:notification', {
                detail: {
                  notification: incoming,
                  refreshOpportunities: Boolean(payload.refreshOpportunities),
                },
              })
            );
          }
        } catch {
          // Ignore malformed WS messages
        }
      };

      ws.onclose = () => {
        if (!closedByCleanup) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
    };

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (toastTimer) window.clearTimeout(toastTimer);
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [profile]);

  useEffect(() => {
    let active = true;
    apiRequest<{
      professions: Array<{ profession: string; providersCount: number }>;
    }>('/api/public/professions')
      .then((res) => {
        if (active && Array.isArray(res.professions)) {
          setQuickProfessions(res.professions.slice(0, 6));
        }
      })
      .catch(() => {
        // Ignore dropdown prefetch failure
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (authMenuRef.current && !authMenuRef.current.contains(event.target as Node)) {
        setAuthMenuOpen(false);
      }
      if (
        professionsMenuRef.current &&
        !professionsMenuRef.current.contains(event.target as Node)
      ) {
        setProfessionsMenuOpen(false);
      }
      if (notifMenuRef.current && !notifMenuRef.current.contains(event.target as Node)) {
        setNotifMenuOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAuthMenuOpen(false);
        setProfessionsMenuOpen(false);
        setNotifMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  const handleLink = (path: string) => {
    setMobileOpen(false);
    setAuthMenuOpen(false);
    setProfessionsMenuOpen(false);
    setNotifMenuOpen(false);
    if (path.startsWith('#')) {
      if (currentPath !== '/') {
        onNavigate('/');
        setTimeout(() => {
          document.getElementById(path.slice(1))?.scrollIntoView({ behavior: 'smooth' });
        }, 120);
      } else {
        document.getElementById(path.slice(1))?.scrollIntoView({ behavior: 'smooth' });
      }
      return;
    }
    onNavigate(path);
  };

  const unreadNotifications = notificationsList.filter((n) => !n.isRead).length;

  const handleMarkNotifRead = async (notif: NotificationItem) => {
    setNotifMenuOpen(false);
    if (!notif.isRead) {
      setNotificationsList((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, isRead: true } : n))
      );
      try {
        await apiRequest(`/api/notifications/${notif.id}/read`, { method: 'PATCH' });
        window.dispatchEvent(new Event('bawsala:notifications-updated'));
      } catch {
        // Ignore transient read error
      }
    }
    if (profile?.role === 'provider') {
      onNavigate('/provider?tab=opportunities');
    } else if (profile?.role === 'seeker') {
      onNavigate('/dashboard');
    } else {
      onNavigate(dashboardPath);
    }
  };

  const handleMarkAllNotifsRead = async () => {
    setNotificationsList((prev) => prev.map((n) => ({ ...n, isRead: true })));
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      window.dispatchEvent(new Event('bawsala:notifications-updated'));
    } catch {
      // Ignore transient error
    }
  };

  return (
    <header className="sticky top-0 z-40 bg-slate-50/90 backdrop-blur-sm border-b border-slate-200/70">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3 sm:px-6 lg:px-8">
        {/* Main Header Strip (Logo + Navigation Links) */}
        <div className="flex flex-1 items-center justify-between gap-6 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-xs">
          {/* Brand Wordmark */}
          <button
            type="button"
            onClick={() => handleLink('/')}
            className="flex items-center gap-2 text-slate-900 transition-opacity hover:opacity-80 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-teal-400">
              <Compass className="h-4 w-4" />
            </span>
            <span className="font-display text-lg font-bold tracking-tight">بوصلة</span>
          </button>

          {/* Desktop Navigation Links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => handleLink('#service-chat')}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              اطلب خدمة
            </button>
            <button
              type="button"
              onClick={() => handleLink('#how-it-works')}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              كيف تعمل
            </button>
            <button
              type="button"
              onClick={() => handleLink('#features')}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              المميزات
            </button>
            <button
              type="button"
              onClick={() => handleLink('#smart-matching')}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              المطابقة الذكية
            </button>

            <div ref={professionsMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setProfessionsMenuOpen((prev) => !prev)}
                aria-expanded={professionsMenuOpen}
                aria-haspopup="menu"
                className={`inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  currentPath === '/professions'
                    ? 'text-teal-700 font-semibold'
                    : 'hover:text-slate-900'
                }`}
              >
                <span>المهن والخدمات</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${
                    professionsMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {professionsMenuOpen && (
                <div
                  role="menu"
                  className="absolute start-0 mt-3 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg z-50"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleLink('/professions')}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-right text-sm font-semibold text-teal-800 hover:bg-teal-50/70 transition-colors cursor-pointer"
                  >
                    <Layers className="h-4 w-4 text-teal-700 shrink-0" />
                    <span>جميع المهن ومقدمي الخدمات</span>
                  </button>

                  {quickProfessions.length > 0 && (
                    <div className="my-1 border-t border-slate-100 pt-1">
                      {quickProfessions.map((item) => (
                        <button
                          key={item.profession}
                          type="button"
                          role="menuitem"
                          onClick={() =>
                            handleLink(
                              `/professions?profession=${encodeURIComponent(item.profession)}`
                            )
                          }
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-3.5 py-2 text-right text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-950 transition-colors cursor-pointer"
                        >
                          <span className="truncate">{item.profession}</span>
                          <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                            {item.providersCount}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </nav>

          {/* Mobile menu button inside the strip */}
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            className="md:hidden inline-flex items-center justify-center p-1.5 rounded-lg text-slate-700 hover:bg-slate-100"
            aria-label="القائمة"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {/* Standalone Registration Dropdown / Logged-in Controls BESIDE the Header Strip */}
        <div className="shrink-0">
          {profile ? (
            <div className="flex items-center gap-2">
              <div ref={notifMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setNotifMenuOpen((prev) => !prev)}
                  aria-label="الإشعارات"
                  className="relative inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white p-2.5 text-slate-700 hover:bg-slate-50 hover:text-slate-950 transition-colors cursor-pointer"
                >
                  <Bell className="h-4 w-4" />
                  {unreadNotifications > 0 && (
                    <span className="absolute -top-1.5 -start-1.5 inline-flex min-w-[18px] h-[18px] items-center justify-center rounded-md bg-teal-700 px-1 font-mono text-[10px] font-bold text-white tabular-nums">
                      {unreadNotifications > 99 ? '99+' : unreadNotifications}
                    </span>
                  )}
                </button>

                {notifMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40 bg-slate-950/30 sm:hidden"
                      onClick={() => setNotifMenuOpen(false)}
                      aria-hidden="true"
                    />
                    <div className="fixed inset-x-3 top-20 z-50 sm:inset-x-auto sm:top-full sm:absolute sm:end-0 sm:mt-2 sm:w-80 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden">
                      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                        <span className="text-xs font-bold text-slate-900">
                          الإشعارات ({unreadNotifications})
                        </span>
                        <div className="flex items-center gap-3">
                          {unreadNotifications > 0 && (
                            <button
                              type="button"
                              onClick={handleMarkAllNotifsRead}
                              className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer whitespace-nowrap"
                            >
                              تحديد الكل كمقروء
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setNotifMenuOpen(false)}
                            className="sm:hidden p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                            aria-label="إغلاق قائمة الإشعارات"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                      <div className="border-b border-slate-100 px-3 py-2.5 bg-slate-50/70">
                        <MobilePushToggle mode="user" variant="compact" />
                      </div>
                      <div className="max-h-[60vh] sm:max-h-80 overflow-y-auto divide-y divide-slate-100">
                        {notificationsList.length === 0 ? (
                          <div className="px-4 py-8 text-center text-xs text-slate-500">
                            لا توجد إشعارات حتى الآن.
                          </div>
                        ) : (
                          notificationsList.slice(0, 15).map((notif) => (
                            <button
                              key={notif.id}
                              type="button"
                              onClick={() => handleMarkNotifRead(notif)}
                              className={`w-full text-start px-4 py-3 transition-colors hover:bg-slate-50 cursor-pointer ${
                                !notif.isRead ? 'bg-teal-50/40' : 'bg-white'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="text-xs font-bold text-slate-900 [overflow-wrap:anywhere]">
                                  {notif.title}
                                </span>
                                {!notif.isRead && (
                                  <span className="h-2 w-2 rounded-full bg-teal-600 shrink-0 mt-1" />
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

              <button
                type="button"
                onClick={() => handleLink(dashboardPath)}
                className="px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {profile.role === 'admin'
                  ? 'لوحة الإدارة'
                  : profile.role === 'provider'
                    ? 'لوحة مقدم المهارة'
                    : 'لوحة طالب الخدمة'}
              </button>
              <div className="hidden sm:block">
                <PWAInstallButton compact />
              </div>

              <button
                type="button"
                onClick={async () => {
                  await logout();
                  onNavigate('/');
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-600 hover:text-rose-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="تسجيل الخروج"
              >
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">خروج</span>
              </button>
            </div>
          ) : (
            <div ref={authMenuRef} className="relative flex items-center gap-2">
              <div className="hidden sm:block">
                <PWAInstallButton compact />
              </div>
              <button
                type="button"
                onClick={() => setAuthMenuOpen((prev) => !prev)}
                aria-expanded={authMenuOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>التسجيل</span>
                <ChevronDown
                  className={`h-4 w-4 transition-transform ${authMenuOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {authMenuOpen && (
                <div
                  role="menu"
                  className="absolute end-0 mt-2 top-full w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg z-50"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleLink('/register?role=provider')}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-right text-sm font-medium text-slate-800 hover:bg-slate-50 hover:text-teal-800 transition-colors cursor-pointer"
                  >
                    <Briefcase className="h-4 w-4 text-teal-700 shrink-0" />
                    <span>تسجيل كمقدم خدمة</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleLink('/login')}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-right text-sm font-medium text-slate-800 hover:bg-slate-50 hover:text-slate-950 transition-colors cursor-pointer"
                  >
                    <LogIn className="h-4 w-4 text-slate-600 shrink-0" />
                    <span>تسجيل الدخول</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile Navigation Links Dropdown */}
      {mobileOpen && (
        <div className="md:hidden mx-4 mb-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            <button
              type="button"
              onClick={() => handleLink('/professions')}
              className="text-right py-2 font-semibold text-teal-800 hover:text-teal-950"
            >
              المهن ومقدمو الخدمات
            </button>
            <button
              type="button"
              onClick={() => handleLink('#service-chat')}
              className="text-right py-2 hover:text-slate-950"
            >
              اطلب خدمة
            </button>
            <button
              type="button"
              onClick={() => handleLink('#how-it-works')}
              className="text-right py-2 hover:text-slate-950"
            >
              كيف تعمل
            </button>
            <button
              type="button"
              onClick={() => handleLink('#features')}
              className="text-right py-2 hover:text-slate-950"
            >
              المميزات
            </button>
            <button
              type="button"
              onClick={() => handleLink('#smart-matching')}
              className="text-right py-2 hover:text-slate-950"
            >
              المطابقة الذكية
            </button>
            <div className="pt-2 border-t border-slate-100">
              <PWAInstallButton />
            </div>
          </div>
        </div>
      )}

      {liveToast && (
        <div className="fixed bottom-4 start-4 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-teal-300 bg-white p-4 shadow-xl space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-700 text-white shrink-0">
                <Bell className="h-3.5 w-3.5" />
              </span>
              <span className="text-xs font-bold text-slate-950">{liveToast.title}</span>
            </div>
            <button
              type="button"
              onClick={() => setLiveToast(null)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="إغلاق الإشعار"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">{liveToast.message}</p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                const targetToast = liveToast;
                setLiveToast(null);
                handleMarkNotifRead(targetToast);
              }}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              {profile?.role === 'provider' ? 'عرض الطلب' : 'عرض التفاصيل'}
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
