import {
  AlertCircle,
  Bell,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileText,
  MapPin,
  PlusCircle,
  RefreshCw,
  Send,
  Settings,
  User,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { ServiceChat } from '../components/ServiceChat.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import type { MatchCandidate, NotificationItem, ServiceRequestItem } from '../types.ts';

interface SeekerDashboardProps {
  onNavigate: (path: string) => void;
}

const STATUS_LABELS: Record<string, { label: string; tone: string }> = {
  new: { label: 'جديد', tone: 'text-slate-700' },
  analyzing: { label: 'قيد التحليل', tone: 'text-sky-700' },
  searching: { label: 'جارٍ البحث عن مقدم خدمة', tone: 'text-sky-700' },
  matched: { label: 'تم العثور على مطابقات', tone: 'text-emerald-700' },
  confirmed: { label: 'تم تأكيد الموعد', tone: 'text-emerald-800' },
  no_available_provider: { label: 'لا يوجد مقدم متاح في الوقت المطلوب', tone: 'text-amber-700' },
  nearby_city_suggested: { label: 'اقتراح أقرب مقدم في مدينة قريبة', tone: 'text-amber-700' },
  no_suitable_provider: { label: 'بانتظار توفر مقدم خدمة', tone: 'text-slate-600' },
  needs_clarification: { label: 'يحتاج الطلب إلى توضيح', tone: 'text-amber-700' },
  analysis_failed: { label: 'فشل التحليل ويمكن إعادة المحاولة', tone: 'text-rose-700' },
  closed: { label: 'مغلق', tone: 'text-slate-600' },
};

export function SeekerDashboard({ onNavigate }: SeekerDashboardProps) {
  const { profile, refreshProfile } = useAuth();
  const [activeTab, setActiveTab] = useState<'new' | 'requests' | 'notifications' | 'settings'>('new');

  const [requests, setRequests] = useState<ServiceRequestItem[]>([]);
  const [selectedRequestId, setSelectedRequestId] = useState<number | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loadingData, setLoadingData] = useState(true);

  // Create request form
  const [rawDescription, setRawDescription] = useState('');
  const [city, setCity] = useState(profile?.city || '');
  const [area, setArea] = useState(profile?.area || '');
  const [requestedDate, setRequestedDate] = useState('');
  const [requestedTime, setRequestedTime] = useState('');
  const [additionalDetails, setAdditionalDetails] = useState('');
  const [submittingReq, setSubmittingReq] = useState(false);
  const [reqError, setReqError] = useState<string | null>(null);
  const [reqActionError, setReqActionError] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<number | null>(null);
  const [clarifyInputs, setClarifyInputs] = useState<Record<number, string>>({});

  // Settings form
  const [editName, setEditName] = useState(profile?.fullName || '');
  const [editCity, setEditCity] = useState(profile?.city || '');
  const [editArea, setEditArea] = useState(profile?.area || '');
  const [editPhone, setEditPhone] = useState(profile?.phone || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [reqRes, notifRes] = await Promise.all([
        apiRequest<{ requests: ServiceRequestItem[] }>('/api/requests'),
        apiRequest<{ notifications: NotificationItem[] }>('/api/notifications'),
      ]);
      setRequests(reqRes.requests);
      setNotifications(notifRes.notifications);
      if (reqRes.requests.length > 0) {
        setSelectedRequestId((prev) => prev ?? reqRes.requests[0]!.id);
      }
    } catch {
      // handled silently if unauthenticated
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (profile && profile.role === 'seeker') {
      setCity((c) => c || profile.city || '');
      setArea((a) => a || profile.area || '');
      setEditName(profile.fullName);
      setEditCity(profile.city || '');
      setEditArea(profile.area || '');
      setEditPhone(profile.phone || '');
      loadData();
    }
  }, [profile, loadData]);

  const hasInProgressRequests = requests.some(
    (r) => r.status === 'analyzing' || r.status === 'searching'
  );

  useEffect(() => {
    if (!profile || profile.role !== 'seeker' || !hasInProgressRequests) return;
    const timer = window.setInterval(() => {
      loadData();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [profile, hasInProgressRequests, loadData]);

  if (!profile) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 space-y-6">
        <div className="text-center space-y-2">
          <h1 className="font-display text-2xl font-bold text-slate-950">اطلب خدمة الآن</h1>
          <p className="text-sm text-slate-600">
            لا تحتاج لتسجيل الدخول لطلب خدمة — اكتب طلبك مباشرة في المحادثة أدناه.
          </p>
        </div>
        <ServiceChat onNavigate={onNavigate} />
      </div>
    );
  }

  if (profile.role !== 'seeker') {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <p className="text-slate-700">هذه الصفحة مخصصة لحسابات طالبي الخدمات فقط.</p>
        <button
          type="button"
          onClick={() => onNavigate(profile.role === 'provider' ? '/provider' : '/admin')}
          className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white cursor-pointer"
        >
          الانتقال إلى لوحتك
        </button>
      </div>
    );
  }

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setReqError(null);
    setSubmittingReq(true);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>('/api/requests', {
        method: 'POST',
        body: JSON.stringify({
          rawDescription,
          city,
          area,
          requestedDate,
          requestedTime,
          additionalDetails,
        }),
      });
      setRequests((prev) => [res.request, ...prev]);
      setSelectedRequestId(res.request.id);
      setRawDescription('');
      setAdditionalDetails('');
      setActiveTab('requests');
      await loadData();
    } catch (err) {
      setReqError(err instanceof Error ? err.message : 'تعذر إرسال طلب الخدمة');
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleRetry = async (requestId: number) => {
    setActionBusyId(requestId);
    setReqActionError(null);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>(`/api/requests/${requestId}/retry`, {
        method: 'POST',
      });
      setRequests((prev) => prev.map((r) => (r.id === requestId ? res.request : r)));
    } catch (err) {
      setReqActionError(err instanceof Error ? err.message : 'تعذر إعادة المحاولة');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleClarify = async (requestId: number) => {
    const text = (clarifyInputs[requestId] || '').trim();
    if (!text) return;
    setActionBusyId(requestId);
    setReqActionError(null);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>(`/api/requests/${requestId}/clarify`, {
        method: 'POST',
        body: JSON.stringify({ clarification: text }),
      });
      setRequests((prev) => prev.map((r) => (r.id === requestId ? res.request : r)));
      setClarifyInputs((prev) => ({ ...prev, [requestId]: '' }));
    } catch (err) {
      setReqActionError(err instanceof Error ? err.message : 'تعذر إرسال التوضيح');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSelectProvider = async (requestId: number, providerId: number) => {
    setActionBusyId(requestId);
    setReqActionError(null);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>(
        `/api/requests/${requestId}/select-provider`,
        {
          method: 'POST',
          body: JSON.stringify({ providerId }),
        }
      );
      setRequests((prev) => prev.map((r) => (r.id === requestId ? res.request : r)));
    } catch (err) {
      setReqActionError(err instanceof Error ? err.message : 'تعذر اختيار مقدم الخدمة');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleNearbyDecision = async (requestId: number, decision: 'accept' | 'reject') => {
    setActionBusyId(requestId);
    setReqActionError(null);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>(
        `/api/requests/${requestId}/nearby-decision`,
        {
          method: 'POST',
          body: JSON.stringify({ decision }),
        }
      );
      setRequests((prev) => prev.map((r) => (r.id === requestId ? res.request : r)));
    } catch (err) {
      setReqActionError(err instanceof Error ? err.message : 'تعذر حفظ القرار حالياً');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsMsg(null);
    setSettingsErr(null);
    try {
      await apiRequest('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: editName,
          city: editCity,
          area: editArea,
          phone: editPhone,
        }),
      });
      await refreshProfile();
      setSettingsMsg('تم تحديث بياناتك الشخصية بنجاح');
    } catch (err) {
      setSettingsErr(err instanceof Error ? err.message : 'تعذر حفظ التعديلات');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsMsg(null);
    setSettingsErr(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setSettingsMsg(res.message);
    } catch (err) {
      setSettingsErr(err instanceof Error ? err.message : 'تعذر تغيير كلمة المرور');
    }
  };

  const selectedRequest = requests.find((r) => r.id === selectedRequestId) || requests[0] || null;
  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const activeCount = requests.filter((r) =>
    ['new', 'analyzing', 'searching', 'needs_clarification', 'analysis_failed'].includes(r.status)
  ).length;

  const renderMatchCard = (m: MatchCandidate, reqItem: ServiceRequestItem, isAvailableSection: boolean) => (
    <div
      key={m.id}
      className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="font-display text-lg font-bold text-slate-950">{m.providerName}</div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
            <span>{m.primaryProfession}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">خبرة {m.yearsExperience} سنوات</span>
            <span aria-hidden="true">·</span>
            <span>
              {m.city} - {m.area}
            </span>
          </div>
        </div>

        <div className="text-end">
          <div className="font-mono text-2xl font-bold text-slate-950 tabular-nums">
            {m.matchScore}%
          </div>
          <div className="text-xs text-slate-500">نسبة التوافق</div>
        </div>
      </div>

      {m.bio && <p className="text-sm text-slate-600 leading-relaxed">{m.bio}</p>}

      <div className="space-y-1.5">
        <div className="text-xs font-semibold text-slate-700">أسباب الترشيح:</div>
        <ul className="space-y-1 text-sm text-slate-700">
          {m.matchReasons.map((reason, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-700 mt-0.5" />
              <span>{reason}</span>
            </li>
          ))}
        </ul>
      </div>

      {isAvailableSection ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <div className="flex items-center gap-2 text-sm font-medium text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            <span>متاح في الموعد المطلوب</span>
          </div>

          {m.status === 'accepted' || reqItem.confirmedProviderId === m.providerId ? (
            <span className="text-sm font-semibold text-emerald-800">تم تأكيد الموعد</span>
          ) : m.status === 'selected' ? (
            <span className="text-sm font-semibold text-teal-700">تم إرسال اختيارك لمقدم الخدمة</span>
          ) : (
            <button
              type="button"
              disabled={actionBusyId === reqItem.id}
              onClick={() => handleSelectProvider(reqItem.id, m.providerId)}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              اختيار مقدم الخدمة
            </button>
          )}
        </div>
      ) : (
        <div className="border-t border-slate-100 pt-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
            <CalendarClock className="h-4 w-4 shrink-0" />
            <span>غير متاح في الوقت المطلوب</span>
            {m.unavailabilityReason && (
              <span className="text-xs font-normal text-slate-600">— {m.unavailabilityReason}</span>
            )}
          </div>
          {m.nextAvailableDate && m.nextAvailableTime ? (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-sm text-amber-950 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-semibold">أقرب موعد متاح:</span>
              <span className="font-mono tabular-nums">{m.nextAvailableDate}</span>
              <span className="font-mono tabular-nums">
                من {m.nextAvailableTime}
                {m.nextAvailableEndTime ? ` إلى ${m.nextAvailableEndTime}` : ''}
              </span>
            </div>
          ) : (
            <div className="rounded-lg bg-slate-100 px-3.5 py-2.5 text-xs text-slate-600">
              لا توجد مواعيد مستقبلية مسجلة حالياً في جدول مقدم الخدمة.
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold text-slate-950">
            مرحباً، {profile.fullName}
          </h1>
          <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
            <span>لوحة طالب الخدمة</span>
            <span aria-hidden="true">·</span>
            <span>
              {profile.city || 'المدينة غير محددة'}
              {profile.area ? ` - ${profile.area}` : ''}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">إجمالي الطلبات: {requests.length}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">قيد المعالجة: {activeCount}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab('new')}
          className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 cursor-pointer whitespace-nowrap shrink-0"
        >
          <PlusCircle className="h-4 w-4" />
          <span>طلب خدمة جديد</span>
        </button>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 w-fit">
        <button
          type="button"
          onClick={() => setActiveTab('new')}
          className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'new' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <PlusCircle className="h-4 w-4" />
          <span>إنشاء طلب خدمة</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('requests')}
          className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'requests' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileText className="h-4 w-4" />
          <span>الطلبات ونتائج المطابقة ({requests.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('notifications')}
          className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'notifications'
              ? 'bg-white text-slate-950 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Bell className="h-4 w-4" />
          <span>الإشعارات ({unreadCount})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'settings' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Settings className="h-4 w-4" />
          <span>الملف الشخصي والإعدادات</span>
        </button>
      </div>

      {/* Tab 1: New Service Request */}
      {activeTab === 'new' && (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                اكتب احتياجك بلغتك الطبيعية
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                صِف الخدمة التي تحتاجها كما تكتبها في رسالة عادية، وستقوم بوصلة بتحليلها واستخراج المهارات والوقت والمكان ومطابقتها مع مقدمي المهارات المسجلين.
              </p>
            </div>

            {reqError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {reqError}
              </div>
            )}

            <form onSubmit={handleCreateRequest} className="space-y-5">
              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1.5">
                  وصف الخدمة المطلوبة
                </label>
                <textarea
                  rows={4}
                  required
                  value={rawDescription}
                  onChange={(e) => setRawDescription(e.target.value)}
                  placeholder="مثال: أحتاج فني تكييف اليوم الساعة 8 مساءً في المنصورة"
                  className="w-full rounded-lg border border-slate-300 px-4 py-3 text-sm leading-relaxed focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    المدينة
                  </label>
                  <div className="relative">
                    <MapPin className="h-4 w-4 text-slate-400 absolute start-3 top-3" />
                    <input
                      type="text"
                      required
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="مثال: المنصورة"
                      className="w-full rounded-lg border border-slate-300 ps-10 pe-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    المنطقة / الحي
                  </label>
                  <input
                    type="text"
                    value={area}
                    onChange={(e) => setArea(e.target.value)}
                    placeholder="مثال: حي الجامعة"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    تاريخ الخدمة المطلوب (اختياري)
                  </label>
                  <div className="relative">
                    <Calendar className="h-4 w-4 text-slate-400 absolute start-3 top-3" />
                    <input
                      type="date"
                      value={requestedDate}
                      onChange={(e) => setRequestedDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 ps-10 pe-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    وقت الخدمة المطلوب (اختياري)
                  </label>
                  <div className="relative">
                    <Clock className="h-4 w-4 text-slate-400 absolute start-3 top-3" />
                    <input
                      type="time"
                      value={requestedTime}
                      onChange={(e) => setRequestedTime(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 ps-10 pe-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-800 mb-1.5">
                  تفاصيل إضافية (اختياري)
                </label>
                <textarea
                  rows={2}
                  value={additionalDetails}
                  onChange={(e) => setAdditionalDetails(e.target.value)}
                  placeholder="أي ملاحظات إضافية تساعد مقدم المهارة..."
                  className="w-full rounded-lg border border-slate-300 px-4 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submittingReq}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-6 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <Send className="h-4 w-4" />
                <span>{submittingReq ? 'جارٍ التحليل والبحث عن مطابقات...' : 'إرسال الطلب والبحث الذكي'}</span>
              </button>
            </form>
          </div>

          <div className="lg:col-span-4 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                كيف تُحسب نتائج المطابقة؟
              </h3>
              <ul className="space-y-2.5 text-sm text-slate-600 leading-relaxed">
                <li>1. استخراج الخدمة والمهارات المطلوبة من نص الطلب.</li>
                <li>2. مطابقة المهارات الفعلية وسنوات الخبرة المسجلة.</li>
                <li>3. تقييم القرب المكاني حسب المدينة والمنطقة.</li>
                <li>4. فحص ساعات التوفر والإجازات والتعارضات الحقيقية.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Requests & Match Results */}
      {activeTab === 'requests' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Request List */}
          <div className="lg:col-span-4 space-y-3">
            {loadingData ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                جارٍ تحميل الطلبات...
              </div>
            ) : requests.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center space-y-3">
                <p className="text-sm text-slate-600">لم تقم بإنشاء أي طلب خدمة بعد.</p>
                <button
                  type="button"
                  onClick={() => setActiveTab('new')}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  أنشئ طلبك الأول
                </button>
              </div>
            ) : (
              requests.map((r) => {
                const st = STATUS_LABELS[r.status] || { label: r.status, tone: 'text-slate-700' };
                const isSelected = selectedRequest?.id === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedRequestId(r.id)}
                    className={`w-full text-right rounded-xl border p-4 transition-colors cursor-pointer space-y-2 ${
                      isSelected
                        ? 'border-slate-900 bg-white ring-1 ring-slate-900'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-xs font-semibold ${st.tone}`}>{st.label}</span>
                      {r.requestedDate && r.requestedTime && (
                        <span className="font-mono text-xs text-slate-500 tabular-nums">
                          {r.requestedDate} · {r.requestedTime}
                        </span>
                      )}
                    </div>
                    <div className="font-display text-sm font-bold text-slate-900 line-clamp-2">
                      {r.extractedService || r.rawDescription}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span>{r.city}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        متاح: {r.availableMatches.length} | غير متاح: {r.unavailableMatches.length}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Selected Request Detail + Matches */}
          <div className="lg:col-span-8 space-y-6">
            {reqActionError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {reqActionError}
              </div>
            )}
            {selectedRequest ? (
              <>
                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="text-xs font-medium text-slate-500">
                        معرف الطلب: <span className="font-mono">{selectedRequest.requestUuid.slice(0, 8)}</span>
                      </div>
                      <h2 className="font-display text-xl font-bold text-slate-950">
                        {selectedRequest.rawDescription}
                      </h2>
                    </div>
                    <span
                      className={`text-sm font-semibold ${
                        (STATUS_LABELS[selectedRequest.status] || { tone: 'text-slate-700' }).tone
                      }`}
                    >
                      {(STATUS_LABELS[selectedRequest.status] || { label: selectedRequest.status }).label}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600 border-t border-slate-100 pt-3">
                    <span>الموقع: {selectedRequest.city}{selectedRequest.area ? ` - ${selectedRequest.area}` : ''}</span>
                    {selectedRequest.requestedDate && selectedRequest.requestedTime && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          الموعد: {selectedRequest.requestedDate} · {selectedRequest.requestedTime}
                        </span>
                      </>
                    )}
                    {selectedRequest.extractedService && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>الخدمة المستخرجة: {selectedRequest.extractedService}</span>
                      </>
                    )}
                  </div>

                  {selectedRequest.extractedSkills && selectedRequest.extractedSkills.length > 0 && (
                    <div className="text-xs text-slate-600">
                      <span className="font-semibold text-slate-800">المهارات المستخرجة: </span>
                      <span>{selectedRequest.extractedSkills.join(' · ')}</span>
                    </div>
                  )}

                  {/* Analysis Failed State */}
                  {selectedRequest.status === 'analysis_failed' && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 space-y-3">
                      <div className="flex items-start gap-2.5 text-sm text-rose-900">
                        <AlertCircle className="h-5 w-5 shrink-0 text-rose-700 mt-0.5" />
                        <span>
                          {selectedRequest.errorMessage ||
                            'تعذر إكمال التحليل الذكي حالياً. طلبك محفوظ في قاعدة البيانات.'}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={actionBusyId === selectedRequest.id}
                        onClick={() => handleRetry(selectedRequest.id)}
                        className="inline-flex items-center gap-2 rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>
                          {actionBusyId === selectedRequest.id ? 'جارٍ إعادة المحاولة...' : 'إعادة محاولة التحليل والمطابقة'}
                        </span>
                      </button>
                    </div>
                  )}

                  {/* Needs Clarification State */}
                  {selectedRequest.status === 'needs_clarification' && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-3">
                      <div className="text-sm font-medium text-amber-950">
                        {selectedRequest.clarificationQuestion || 'يرجى توضيح تفاصيل الخدمة المطلوبة'}
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={clarifyInputs[selectedRequest.id] || ''}
                          onChange={(e) =>
                            setClarifyInputs((prev) => ({
                              ...prev,
                              [selectedRequest.id]: e.target.value,
                            }))
                          }
                          placeholder="اكتب التوضيح هنا..."
                          className="w-full sm:flex-1 rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={actionBusyId === selectedRequest.id}
                          onClick={() => handleClarify(selectedRequest.id)}
                          className="w-full sm:w-auto rounded-lg bg-amber-700 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-800 cursor-pointer"
                        >
                          إرسال وإعادة التحليل
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Pending n8n/analyzing state */}
                  {(selectedRequest.status === 'analyzing' || selectedRequest.status === 'searching') && (
                    <div className="rounded-lg border border-sky-200 bg-sky-50 p-4 flex items-center justify-between gap-3 text-sm text-sky-900">
                      <span>الطلب قيد المعالجة عبر طبقة الأتمتة، يمكنك تحديث النتائج بعد لحظات.</span>
                      <button
                        type="button"
                        onClick={loadData}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>تحديث</span>
                      </button>
                    </div>
                  )}
                  {/* Nearby City Suggestion */}
                  {selectedRequest.status === 'nearby_city_suggested' && selectedRequest.nearbySuggestion && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-3">
                      <p className="text-sm font-medium text-amber-950 leading-relaxed">
                        {`لا يوجد حالياً مقدّم خدمة "${selectedRequest.nearbySuggestion.service}" في ${selectedRequest.city && selectedRequest.city !== 'غير محدد' ? selectedRequest.city : 'مدينتك'}. أقرب مقدّم متاح في ${selectedRequest.nearbySuggestion.city} على بعد ${Number.isInteger(selectedRequest.nearbySuggestion.distanceKm) ? selectedRequest.nearbySuggestion.distanceKm : Number(selectedRequest.nearbySuggestion.distanceKm.toFixed(1))} كم تقريباً. هل تريد المتابعة معه؟`}
                      </p>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <button
                          type="button"
                          disabled={actionBusyId === selectedRequest.id}
                          onClick={() => handleNearbyDecision(selectedRequest.id, 'accept')}
                          className="w-full sm:w-auto rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                        >
                          نعم، تابع
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === selectedRequest.id}
                          onClick={() => handleNearbyDecision(selectedRequest.id, 'reject')}
                          className="w-full sm:w-auto rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                        >
                          لا، انتظر مقدّماً في مدينتي
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {selectedRequest.status === 'no_suitable_provider' &&
                selectedRequest.availableMatches.length === 0 &&
                selectedRequest.unavailableMatches.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-700 leading-relaxed">
                    {`لا يوجد حالياً مقدّم خدمة "${selectedRequest.extractedService || 'المطلوبة'}" في ${selectedRequest.city && selectedRequest.city !== 'غير محدد' ? selectedRequest.city : 'مدينتك'} أو المدن القريبة منها. سنبلغك عند توفر مقدّم.`}
                  </div>
                ) : selectedRequest.status !== 'nearby_city_suggested' ? (
                  <>
                    {/* Section 1: Available Matches */}
                    <div className="space-y-3">
                      <h3 className="font-display text-lg font-bold text-slate-900">
                        القسم الأول: مقدمو الخدمات المتاحون ({selectedRequest.availableMatches.length})
                      </h3>
                      {selectedRequest.availableMatches.length === 0 ? (
                        <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
                          لا يوجد مقدم خدمة متاح في الوقت والتاريخ المحدد حالياً.
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {selectedRequest.availableMatches.map((m) =>
                            renderMatchCard(m, selectedRequest, true)
                          )}
                        </div>
                      )}
                    </div>

                    {/* Section 2: Unavailable Suitable Matches with Next Available Slot */}
                    <div className="space-y-3">
                      <h3 className="font-display text-lg font-bold text-slate-900">
                        القسم الثاني: مقدمو الخدمات غير المتاحين في الوقت المطلوب ({selectedRequest.unavailableMatches.length})
                      </h3>
                      {selectedRequest.unavailableMatches.length === 0 ? (
                        <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
                          {selectedRequest.availableMatches.length === 0
                            ? 'لم يتم العثور على مقدمي مهارات مطابقين لهذا التخصص في قاعدة البيانات حتى الآن.'
                            : 'جميع مقدمي الخدمات المطابقين لطلبك متاحون في الموعد المحدد.'}
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {selectedRequest.unavailableMatches.map((m) =>
                            renderMatchCard(m, selectedRequest, false)
                          )}
                        </div>
                      )}
                    </div>
                  </>
                ) : null}
              </>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                اختر طلباً من القائمة لعرض نتائج المطابقة الخاصة به.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Notifications */}
      {activeTab === 'notifications' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-bold text-slate-900">الإشعارات</h2>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await apiRequest('/api/notifications/read-all', { method: 'POST' });
                    await loadData();
                  } catch (err) {
                    setReqActionError(err instanceof Error ? err.message : 'تعذر تحديث الإشعارات');
                  }
                }}
                className="text-xs font-semibold text-teal-700 hover:text-teal-800 cursor-pointer"
              >
                تحديد الكل كمقروء
              </button>
            )}
          </div>
          {reqActionError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {reqActionError}
            </div>
          )}
          {notifications.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">لا توجد إشعارات حالياً.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`py-4 flex items-start justify-between gap-4 ${
                    n.isRead ? 'opacity-75' : ''
                  }`}
                >
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-slate-900">{n.title}</div>
                    <p className="text-sm text-slate-600">{n.message}</p>
                    <div className="text-xs font-mono text-slate-400">
                      {new Date(n.createdAt).toLocaleString('ar-EG')}
                    </div>
                  </div>
                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest(`/api/notifications/${n.id}/read`, { method: 'PATCH' });
                          await loadData();
                        } catch (err) {
                          setReqActionError(err instanceof Error ? err.message : 'تعذر تحديث الإشعار');
                        }
                      }}
                      className="text-xs font-medium text-teal-700 whitespace-nowrap cursor-pointer"
                    >
                      تمت القراءة
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Profile & Account Settings */}
      {activeTab === 'settings' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex items-center gap-2">
              <User className="h-5 w-5 text-slate-700" />
              <h2 className="font-display text-lg font-bold text-slate-900">البيانات الشخصية</h2>
            </div>

            {settingsMsg && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
                {settingsMsg}
              </div>
            )}
            {settingsErr && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {settingsErr}
              </div>
            )}

            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">الاسم الكامل</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">المدينة</label>
                  <input
                    type="text"
                    value={editCity}
                    onChange={(e) => setEditCity(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">المنطقة</label>
                  <input
                    type="text"
                    value={editArea}
                    onChange={(e) => setEditArea(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">رقم الهاتف</label>
                <input
                  type="tel"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                حفظ البيانات
              </button>
            </form>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <h2 className="font-display text-lg font-bold text-slate-900">إعدادات الأمان</h2>
            <div className="text-xs text-slate-500">
              البريد الإلكتروني: <span className="font-mono text-slate-700">{profile.email}</span>
            </div>
            {profile.authProvider === 'password' ? (
              <form onSubmit={handleChangePassword} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    كلمة المرور الحالية
                  </label>
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    كلمة المرور الجديدة (8 أحرف فأكثر)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  تحديث كلمة المرور
                </button>
              </form>
            ) : (
              <p className="text-sm text-slate-600">
                حسابك مرتبط بتسجيل الدخول عبر Google، وتتم إدارة كلمة المرور من خلال حسابك في Google.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
