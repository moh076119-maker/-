import {
  Bell,
  Briefcase,
  Calendar,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Plus,
  Settings,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { MobilePushToggle } from '../components/MobilePushToggle.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import type {
  AvailabilitySlot,
  NotificationItem,
  ProviderOpportunity,
  ProviderProfile,
  ProviderSkillItem,
} from '../types.ts';

interface ProviderDashboardProps {
  initialTab?: string;
  onNavigate: (path: string) => void;
}

const WEEK_DAYS = [
  { value: 0, label: 'الأحد' },
  { value: 1, label: 'الاثنين' },
  { value: 2, label: 'الثلاثاء' },
  { value: 3, label: 'الأربعاء' },
  { value: 4, label: 'الخميس' },
  { value: 5, label: 'الجمعة' },
  { value: 6, label: 'السبت' },
];

type ProviderTab = 'skills' | 'availability' | 'opportunities' | 'notifications' | 'profile';

function resolveInitialProviderTab(tab?: string): ProviderTab {
  if (
    tab === 'skills' ||
    tab === 'availability' ||
    tab === 'opportunities' ||
    tab === 'notifications' ||
    tab === 'profile'
  ) {
    return tab;
  }
  return 'availability';
}

export function ProviderDashboard({ initialTab, onNavigate }: ProviderDashboardProps) {
  const { profile, refreshProfile } = useAuth();
  const [activeTab, setActiveTab] = useState<ProviderTab>(() =>
    resolveInitialProviderTab(initialTab)
  );

  const [providerData, setProviderData] = useState<ProviderProfile | null>(null);
  const [skills, setSkills] = useState<ProviderSkillItem[]>([]);
  const [availabilityList, setAvailabilityList] = useState<AvailabilitySlot[]>([]);
  const [opportunities, setOpportunities] = useState<ProviderOpportunity[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add skill form
  const [skillName, setSkillName] = useState('');
  const [serviceTitle, setServiceTitle] = useState('');
  const [skillDesc, setSkillDesc] = useState('');

  // Add availability form
  const [scheduleType, setScheduleType] = useState<'weekly' | 'exception' | 'break' | 'day_off'>(
    'weekly'
  );
  const [selectedDays, setSelectedDays] = useState<number[]>([0, 1, 2, 3, 4]);
  const [specificDate, setSpecificDate] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [startTime, setStartTime] = useState('14:00');
  const [endTime, setEndTime] = useState('22:00');
  const [exceptionAvailable, setExceptionAvailable] = useState(true);
  const [slotNote, setSlotNote] = useState('');
  const [submittingSlot, setSubmittingSlot] = useState(false);
  const [respondingMatchId, setRespondingMatchId] = useState<number | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  // Edit profile form
  const [fullName, setFullName] = useState(profile?.fullName || '');
  const [primaryProfession, setPrimaryProfession] = useState('');
  const [yearsExperience, setYearsExperience] = useState('0');
  const [city, setCity] = useState('');
  const [area, setArea] = useState('');
  const [neighborhood, setNeighborhood] = useState('');
  const [bio, setBio] = useState('');

  const loadProviderDashboard = useCallback(async () => {
    try {
      const [meRes, notifRes] = await Promise.all([
        apiRequest<{
          provider: ProviderProfile;
          skills: ProviderSkillItem[];
          availability: AvailabilitySlot[];
          opportunities: ProviderOpportunity[];
        }>('/api/provider/me'),
        apiRequest<{ notifications: NotificationItem[] }>('/api/notifications'),
      ]);
      setProviderData(meRes.provider);
      setSkills(meRes.skills);
      setAvailabilityList(meRes.availability);
      setOpportunities(meRes.opportunities);
      setNotifications(notifRes.notifications);

      setPrimaryProfession(meRes.provider.primaryProfession);
      setYearsExperience(String(meRes.provider.yearsExperience));
      setCity(meRes.provider.city);
      setArea(meRes.provider.area);
      setNeighborhood(meRes.provider.neighborhood || '');
      setBio(meRes.provider.bio || '');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحميل بيانات لوحة مقدم الخدمة');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(resolveInitialProviderTab(initialTab));
    }
  }, [initialTab]);

  useEffect(() => {
    if (profile && profile.role === 'provider') {
      setFullName(profile.fullName);
      loadProviderDashboard();
    }
  }, [profile, loadProviderDashboard]);

  useEffect(() => {
    if (!profile || profile.role !== 'provider') return;
    const handleLiveNotif = (event: Event) => {
      const detail = (event as CustomEvent<{
        notification?: NotificationItem;
        refreshOpportunities?: boolean;
      }>).detail;
      if (detail?.notification) {
        const incoming = detail.notification;
        setNotifications((prev) =>
          prev.some((n) => n.id === incoming.id) ? prev : [incoming, ...prev]
        );
      }
      if (detail?.refreshOpportunities) {
        loadProviderDashboard();
      }
    };
    window.addEventListener('bawsala:notification', handleLiveNotif);
    return () => window.removeEventListener('bawsala:notification', handleLiveNotif);
  }, [profile, loadProviderDashboard]);

  if (!profile) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <p className="text-slate-700">يرجى تسجيل الدخول بحساب مقدم مهارة للوصول إلى لوحتك.</p>
        <button
          type="button"
          onClick={() => onNavigate('/login')}
          className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white cursor-pointer"
        >
          تسجيل الدخول
        </button>
      </div>
    );
  }

  if (profile.role !== 'provider') {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <p className="text-slate-700">هذه اللوحة مخصصة لحسابات مقدمي المهارات.</p>
        <button
          type="button"
          onClick={() => onNavigate(profile.role === 'admin' ? '/admin' : '/dashboard')}
          className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white cursor-pointer"
        >
          الانتقال إلى لوحتك
        </button>
      </div>
    );
  }

  const toggleAcceptingRequests = async () => {
    if (!providerData) return;
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ provider: ProviderProfile }>('/api/provider/profile', {
        method: 'PATCH',
        body: JSON.stringify({ acceptingRequests: !providerData.acceptingRequests }),
      });
      setProviderData(res.provider);
      setFeedback(
        res.provider.acceptingRequests
          ? 'تم تفعيل استقبال الطلبات بنجاح'
          : 'تم إيقاف استقبال الطلبات مؤقتاً'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث الحالة');
    }
  };

  const handleAddSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);
    try {
      await apiRequest('/api/provider/skills', {
        method: 'POST',
        body: JSON.stringify({
          skillName,
          serviceTitle: serviceTitle || skillName,
          description: skillDesc,
        }),
      });
      setSkillName('');
      setServiceTitle('');
      setSkillDesc('');
      setFeedback('تمت إضافة المهارة والخدمة بنجاح');
      await loadProviderDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر إضافة المهارة');
    }
  };

  const handleDeleteSkill = async (id: number) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/api/provider/skills/${id}`, { method: 'DELETE' });
      await loadProviderDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حذف المهارة');
    }
  };

  const toggleDaySelection = (dayVal: number) => {
    setSelectedDays((prev) =>
      prev.includes(dayVal) ? prev.filter((d) => d !== dayVal) : [...prev, dayVal].sort((a, b) => a - b)
    );
  };

  const handleAddAvailability = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingSlot) return;
    setErrorMsg(null);
    setFeedback(null);

    if ((scheduleType === 'weekly' || scheduleType === 'break') && selectedDays.length === 0) {
      setErrorMsg('يرجى تحديد يوم واحد على الأقل');
      return;
    }

    setSubmittingSlot(true);
    try {
      await apiRequest('/api/provider/availability', {
        method: 'POST',
        body: JSON.stringify({
          scheduleType,
          daysOfWeek:
            scheduleType === 'weekly' || scheduleType === 'break' ? selectedDays : undefined,
          specificDate:
            scheduleType === 'exception' || scheduleType === 'day_off' ? specificDate : null,
          startTime: scheduleType === 'day_off' ? null : startTime,
          endTime: scheduleType === 'day_off' ? null : endTime,
          isAvailable: scheduleType === 'exception' ? exceptionAvailable : true,
          note: slotNote || null,
        }),
      });
      setSlotNote('');
      setFeedback('تم حفظ المواعيد في جدول التوفر');
      await loadProviderDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ الموعد');
    } finally {
      setSubmittingSlot(false);
    }
  };

  const handleDeleteAvailability = async (id: number) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/api/provider/availability/${id}`, { method: 'DELETE' });
      await loadProviderDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حذف الموعد');
    }
  };

  const handleRespondOpportunity = async (matchId: number, decision: 'accepted' | 'declined') => {
    if (respondingMatchId !== null) return;
    setRespondingMatchId(matchId);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/provider/opportunities/${matchId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setFeedback(decision === 'accepted' ? 'تم قبول وتأكيد الطلب بنجاح' : 'تم الاعتذار عن الطلب');
      await loadProviderDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث حالة الفرصة');
    } finally {
      setRespondingMatchId(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProfile) return;
    setSavingProfile(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await apiRequest('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ fullName, city, area }),
      });
      await apiRequest('/api/provider/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          primaryProfession,
          yearsExperience: Number(yearsExperience) || 0,
          city,
          area,
          neighborhood,
          bio,
        }),
      });
      await refreshProfile();
      await loadProviderDashboard();
      setFeedback('تم تحديث ملف مقدم المهارة بنجاح');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ التعديلات');
    } finally {
      setSavingProfile(false);
    }
  };

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold text-slate-950">
            {profile.fullName} — {providerData?.primaryProfession || 'مقدم مهارة'}
          </h1>
          <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
            <span>
              {providerData?.city} - {providerData?.area}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              خبرة {providerData?.yearsExperience ?? 0} سنوات
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums font-medium text-slate-800">
              مرات الظهور في المطابقة: {providerData?.matchAppearancesCount ?? 0}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={toggleAcceptingRequests}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            providerData?.acceptingRequests
              ? 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
              : 'bg-teal-700 text-white hover:bg-teal-800'
          }`}
        >
          {providerData?.acceptingRequests ? (
            <>
              <PauseCircle className="h-4 w-4" />
              <span>إيقاف استقبال الطلبات مؤقتاً</span>
            </>
          ) : (
            <>
              <PlayCircle className="h-4 w-4" />
              <span>إعادة تفعيل استقبال الطلبات</span>
            </>
          )}
        </button>
      </div>

      {!providerData?.acceptingRequests && !loading && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-3.5 text-sm text-amber-950">
          استقبال الطلبات متوقف مؤقتاً حالياً. لن تظهر كـ«متاح» في نتائج المطابقة الجديدة حتى تعيد التفعيل.
        </div>
      )}

      <MobilePushToggle
        mode="user"
        title="إشعارات طلبات الخدمة على شريط الجوال"
        description="فعّل التنبيهات لتظهر طلبات الخدمة الجديدة على شريط إشعارات جوالك مثل واتساب حتى لو كان المتصفح مغلقاً."
      />

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {feedback}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {errorMsg}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 w-fit">
        {[
          { id: 'availability', label: 'أوقات التوفر', icon: Calendar },
          { id: 'skills', label: `المهارات والخدمات (${skills.length})`, icon: Wrench },
          { id: 'opportunities', label: `الفرص المناسبة (${opportunities.length})`, icon: Briefcase },
          { id: 'notifications', label: `الإشعارات (${unreadCount})`, icon: Bell },
          { id: 'profile', label: 'الملف الشخصي', icon: Settings },
        ].map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as typeof activeTab)}
              className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'bg-white text-slate-950 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Availability Tab */}
      {activeTab === 'availability' && (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-5 h-fit">
            <h2 className="font-display text-lg font-bold text-slate-900">
              إضافة وقت عمل أو إجازة أو استثناء
            </h2>

            <form onSubmit={handleAddAvailability} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">نوع السجل</label>
                <select
                  value={scheduleType}
                  onChange={(e) =>
                    setScheduleType(e.target.value as 'weekly' | 'exception' | 'break' | 'day_off')
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                >
                  <option value="weekly">دوام أسبوعي منتظم</option>
                  <option value="break">فترة توقف / استراحة</option>
                  <option value="day_off">يوم إجازة محدد</option>
                  <option value="exception">موعد استثنائي لتاريخ محدد</option>
                </select>
              </div>

              {(scheduleType === 'weekly' || scheduleType === 'break') && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-sm font-medium text-slate-700">الأيام</label>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setSelectedDays([0, 1, 2, 3, 4])}
                        className="text-teal-700 hover:underline cursor-pointer"
                      >
                        الأحد - الخميس
                      </button>
                      <span className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() => setSelectedDays([0, 1, 2, 3, 4, 5, 6])}
                        className="text-teal-700 hover:underline cursor-pointer"
                      >
                        كل الأيام
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-2 sm:grid-cols-4">
                    {WEEK_DAYS.map((d) => {
                      const active = selectedDays.includes(d.value);
                      return (
                        <button
                          key={d.value}
                          type="button"
                          onClick={() => toggleDaySelection(d.value)}
                          className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? 'border-teal-700 bg-teal-50 text-teal-900 font-semibold'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {d.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {(scheduleType === 'exception' || scheduleType === 'day_off') && (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">التاريخ</label>
                  <input
                    type="date"
                    required
                    value={specificDate}
                    onChange={(e) => setSpecificDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
                  />
                </div>
              )}

              {scheduleType === 'exception' && (
                <div className="flex items-center gap-4 text-sm">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      checked={exceptionAvailable}
                      onChange={() => setExceptionAvailable(true)}
                    />
                    <span>متاح في هذا الموعد</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      checked={!exceptionAvailable}
                      onChange={() => setExceptionAvailable(false)}
                    />
                    <span>غير متاح في هذا الوقت</span>
                  </label>
                </div>
              )}

              {scheduleType !== 'day_off' && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">
                      من الساعة
                    </label>
                    <input
                      type="time"
                      required
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">
                      إلى الساعة
                    </label>
                    <input
                      type="time"
                      required
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  ملاحظة (اختياري)
                </label>
                <input
                  type="text"
                  value={slotNote}
                  onChange={(e) => setSlotNote(e.target.value)}
                  placeholder="مثال: فترة العمل المسائية أو إجازة رسمية"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submittingSlot}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>{submittingSlot ? 'جارٍ الحفظ...' : 'إضافة إلى الجدول'}</span>
              </button>
            </form>
          </div>

          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">جدول التوفر المسجل</h2>
            {availabilityList.length === 0 ? (
              <p className="text-sm text-slate-500 py-6 text-center">
                لم تضف أي أوقات توفر بعد. أضف أيام وساعات عملك ليتمكن النظام من ترشيحك في الأوقات المناسبة.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {availabilityList.map((slot) => {
                  const dayLabel =
                    slot.dayOfWeek != null
                      ? WEEK_DAYS.find((d) => d.value === slot.dayOfWeek)?.label
                      : null;
                  const typeLabel =
                    slot.scheduleType === 'weekly'
                      ? 'دوام أسبوعي'
                      : slot.scheduleType === 'break'
                        ? 'فترة توقف'
                        : slot.scheduleType === 'day_off'
                          ? 'يوم إجازة'
                          : slot.isAvailable
                            ? 'موعد استثنائي متاح'
                            : 'موعد استثنائي محجوب';

                  return (
                    <div
                      key={slot.id}
                      className="py-3.5 flex items-center justify-between gap-4"
                    >
                      <div className="space-y-0.5">
                        <div className="text-sm font-semibold text-slate-900">
                          {typeLabel}
                          {dayLabel ? ` — ${dayLabel}` : ''}
                          {slot.specificDate ? ` — ${slot.specificDate}` : ''}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                          {slot.startTime && slot.endTime && (
                            <span className="font-mono tabular-nums">
                              {slot.startTime} - {slot.endTime}
                            </span>
                          )}
                          {slot.note && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{slot.note}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteAvailability(slot.id)}
                        className="p-2 text-slate-400 hover:text-rose-700 transition-colors cursor-pointer"
                        title="حذف"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Skills Tab */}
      {activeTab === 'skills' && (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-5 h-fit">
            <h2 className="font-display text-lg font-bold text-slate-900">إضافة مهارة أو خدمة جديدة</h2>
            <form onSubmit={handleAddSkill} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">اسم المهارة</label>
                <input
                  type="text"
                  required
                  value={skillName}
                  onChange={(e) => setSkillName(e.target.value)}
                  placeholder="مثال: صيانة مكيفات سبليت"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">عنوان الخدمة المعروضة</label>
                <input
                  type="text"
                  value={serviceTitle}
                  onChange={(e) => setServiceTitle(e.target.value)}
                  placeholder="مثال: فحص وإصلاح أعطال التكييف"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">وصف المهارة (اختياري)</label>
                <textarea
                  rows={3}
                  value={skillDesc}
                  onChange={(e) => setSkillDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>إضافة المهارة</span>
              </button>
            </form>
          </div>

          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">المهارات والخدمات المسجلة</h2>
            {skills.length === 0 ? (
              <p className="text-sm text-slate-500 py-6 text-center">لم تضف مهارات بعد.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {skills.map((sk) => (
                  <div key={sk.id} className="py-4 flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-900 text-sm">{sk.serviceTitle}</div>
                      <div className="text-xs text-teal-800 font-medium">المهارة: {sk.skillName}</div>
                      {sk.description && <p className="text-xs text-slate-600">{sk.description}</p>}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteSkill(sk.id)}
                      className="p-2 text-slate-400 hover:text-rose-700 cursor-pointer"
                      title="حذف"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Opportunities Tab */}
      {activeTab === 'opportunities' && (
        <div className="space-y-4">
          {opportunities.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              لا توجد فرص طلبات مطابقة لمهاراتك حالياً.
            </div>
          ) : (
            opportunities.map((opp) => (
              <div
                key={opp.matchId}
                className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-xs text-slate-500">
                      طالب الخدمة: <span className="font-semibold text-slate-800">{opp.seekerName}</span>
                    </div>
                    <h3 className="font-display text-lg font-bold text-slate-950">
                      {opp.extractedService || opp.rawDescription}
                    </h3>
                    <p className="text-sm text-slate-600">{opp.rawDescription}</p>
                  </div>
                  <div className="text-left">
                    <div className="font-mono text-2xl font-bold text-slate-950 tabular-nums">
                      {opp.matchScore}%
                    </div>
                    <div className="text-xs text-slate-500">توافقك مع الطلب</div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 border-t border-slate-100 pt-3">
                  <span>
                    الموقع: {opp.city}
                    {opp.area ? ` - ${opp.area}` : ''}
                  </span>
                  {opp.requestedDate && opp.requestedTime && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        الموعد: {opp.requestedDate} · {opp.requestedTime}
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>حالة الترشيح: {opp.isAvailable ? 'متاح' : 'غير متاح'}</span>
                  {opp.seekerContact && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-teal-800">
                        بيانات التواصل: <span className="font-mono">{opp.seekerContact}</span>
                      </span>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <div className="text-xs font-medium text-slate-700">
                    {opp.matchStatus === 'accepted'
                      ? 'تم تأكيد قبولك لهذا الطلب'
                      : opp.matchStatus === 'declined'
                        ? 'تم الاعتذار عن هذا الطلب'
                        : opp.matchStatus === 'selected'
                          ? 'اختارك العميل — بانتظار تأكيدك'
                          : 'مرشح للطلب'}
                  </div>

                  {opp.matchStatus !== 'accepted' && opp.matchStatus !== 'declined' && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={respondingMatchId === opp.matchId}
                        onClick={() => handleRespondOpportunity(opp.matchId, 'accepted')}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>{respondingMatchId === opp.matchId ? 'جارٍ التأكيد...' : 'قبول وتأكيد الموعد'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={respondingMatchId === opp.matchId}
                        onClick={() => handleRespondOpportunity(opp.matchId, 'declined')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>اعتذار</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Notifications Tab */}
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
                    window.dispatchEvent(new Event('bawsala:notifications-updated'));
                    await loadProviderDashboard();
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث الإشعارات');
                  }
                }}
                className="text-xs font-semibold text-teal-700 cursor-pointer"
              >
                تحديد الكل كمقروء
              </button>
            )}
          </div>
          {notifications.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">لا توجد إشعارات حالياً.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {notifications.map((n) => (
                <div key={n.id} className="py-4 flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-slate-900">{n.title}</div>
                    <p className="text-sm text-slate-600">{n.message}</p>
                    <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {new Date(n.createdAt).toLocaleString('ar-EG')}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {n.type === 'match' && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('opportunities')}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                      >
                        عرض الطلب
                      </button>
                    )}
                    {!n.isRead && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await apiRequest(`/api/notifications/${n.id}/read`, { method: 'PATCH' });
                            window.dispatchEvent(new Event('bawsala:notifications-updated'));
                            await loadProviderDashboard();
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث الإشعار');
                          }
                        }}
                        className="text-xs text-teal-700 cursor-pointer whitespace-nowrap"
                      >
                        تمت القراءة
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Profile Tab */}
      {activeTab === 'profile' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 max-w-2xl space-y-5">
          <h2 className="font-display text-lg font-bold text-slate-900">بيانات مقدم المهارة</h2>
          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">الاسم</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">المهنة الأساسية</label>
                <input
                  type="text"
                  required
                  value={primaryProfession}
                  onChange={(e) => setPrimaryProfession(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">سنوات الخبرة</label>
                <input
                  type="number"
                  min={0}
                  max={60}
                  required
                  value={yearsExperience}
                  onChange={(e) => setYearsExperience(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm tabular-nums focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">المدينة</label>
                <input
                  type="text"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">المنطقة</label>
                <input
                  type="text"
                  required
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">الحي (اختياري)</label>
                <input
                  type="text"
                  value={neighborhood}
                  onChange={(e) => setNeighborhood(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">وصف تفصيلي للمهارات</label>
              <textarea
                rows={4}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={savingProfile}
              className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {savingProfile ? 'جارٍ الحفظ...' : 'حفظ التحديثات'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
