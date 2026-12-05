import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Compass,
  Loader2,
  RefreshCw,
  Send,
  SlidersHorizontal,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, setGuestToken } from '../lib/api.ts';
import type { MatchCandidate, ServiceRequestItem } from '../types.ts';

interface ServiceChatProps {
  initialPrefill?: string;
  onNavigate?: (path: string) => void;
}

const STATUS_LABELS: Record<string, { label: string; tone: string }> = {
  new: { label: 'جديد', tone: 'text-slate-600' },
  analyzing: { label: 'قيد التحليل', tone: 'text-sky-700' },
  searching: { label: 'جارٍ البحث عن مقدم خدمة', tone: 'text-sky-700' },
  matched: { label: 'تم العثور على مطابقات', tone: 'text-emerald-700' },
  confirmed: { label: 'تم تأكيد الموعد', tone: 'text-emerald-800' },
  no_available_provider: { label: 'لا يوجد مقدم متاح في الوقت المطلوب', tone: 'text-amber-700' },
  nearby_city_suggested: { label: 'اقتراح أقرب مقدم في مدينة قريبة', tone: 'text-amber-700' },
  no_suitable_provider: { label: 'بانتظار توفر مقدم خدمة', tone: 'text-slate-600' },
  needs_clarification: { label: 'يحتاج إلى توضيح إضافي', tone: 'text-amber-700' },
  analysis_failed: { label: 'تعذر إكمال التحليل', tone: 'text-rose-700' },
  closed: { label: 'مغلق', tone: 'text-slate-600' },
};

export function ServiceChat({ initialPrefill, onNavigate }: ServiceChatProps) {
  const [requests, setRequests] = useState<ServiceRequestItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [message, setMessage] = useState(initialPrefill || '');
  const [sending, setSending] = useState(false);
  const [pendingBubble, setPendingBubble] = useState<{ text: string } | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [hiddenRequestUuids, setHiddenRequestUuids] = useState<Set<string>>(new Set());

  // Optional precise location & time controls
  const [showOptions, setShowOptions] = useState(false);
  const [city, setCity] = useState('');
  const [area, setArea] = useState('');
  const [requestedDate, setRequestedDate] = useState('');
  const [requestedTime, setRequestedTime] = useState('');

  // Inline clarification inputs per request uuid
  const [clarifyInputs, setClarifyInputs] = useState<Record<string, string>>({});
  const [busyUuid, setBusyUuid] = useState<string | null>(null);

  // Inline guest contact form when selecting an available provider
  const [selectingKey, setSelectingKey] = useState<string | null>(null);
  const [guestName, setGuestName] = useState('');
  const [guestContact, setGuestContact] = useState('');
  const [selectionError, setSelectionError] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const loadConversations = useCallback(async () => {
    try {
      const res = await apiRequest<{ requests: ServiceRequestItem[]; guestToken?: string }>(
        '/api/public/requests'
      );
      if (res.guestToken) {
        setGuestToken(res.guestToken);
      }
      // Reverse to display chronologically (oldest -> newest) inside chat stream
      setRequests([...res.requests].reverse());
    } catch {
      // Keep UI usable even if initial fetch fails
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (initialPrefill && initialPrefill.trim()) {
      setMessage(initialPrefill.trim());
    }
  }, [initialPrefill]);

  const hasInProgressRequests = requests.some(
    (r) =>
      !hiddenRequestUuids.has(r.requestUuid) &&
      (r.status === 'analyzing' || r.status === 'searching')
  );

  useEffect(() => {
    if (!hasInProgressRequests) return;
    const timer = window.setInterval(() => {
      loadConversations();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasInProgressRequests, loadConversations]);

  const scrollToBottom = () => {
    setTimeout(() => {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 80);
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = message.trim();
    if (text.length < 4 || sending) return;

    const effectiveDate = showOptions && requestedDate.trim() ? requestedDate.trim() : '';
    const effectiveTime = showOptions && requestedTime.trim() ? requestedTime.trim() : '';
    const effectiveCity = showOptions && city.trim() ? city.trim() : '';
    const effectiveArea = showOptions && area.trim() ? area.trim() : '';

    setChatError(null);
    setSending(true);
    setMessage('');
    setPendingBubble({ text });
    scrollToBottom();

    try {
      const res = await apiRequest<{ request: ServiceRequestItem; guestToken?: string }>(
        '/api/public/requests',
        {
          method: 'POST',
          body: JSON.stringify({
            rawDescription: text,
            city: effectiveCity || undefined,
            area: effectiveArea || undefined,
            requestedDate: effectiveDate,
            requestedTime: effectiveTime,
          }),
        }
      );
      if (res.guestToken) {
        setGuestToken(res.guestToken);
      }
      setRequests((prev) => [...prev, res.request]);
      setPendingBubble(null);
      scrollToBottom();
    } catch (err) {
      setPendingBubble(null);
      setMessage(text);
      setChatError(err instanceof Error && err.message ? err.message : 'تعذّر تحليل طلبك الآن، حاول مرة أخرى');
    } finally {
      setSending(false);
    }
  };

  const handleClarify = async (requestUuid: string) => {
    const clarification = (clarifyInputs[requestUuid] || '').trim();
    if (clarification.length < 2 || busyUuid) return;

    setBusyUuid(requestUuid);
    setChatError(null);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>(
        `/api/public/requests/${encodeURIComponent(requestUuid)}/clarify`,
        {
          method: 'POST',
          body: JSON.stringify({ clarification }),
        }
      );
      setRequests((prev) =>
        prev.map((r) => (r.requestUuid === requestUuid ? res.request : r))
      );
      setClarifyInputs((prev) => ({ ...prev, [requestUuid]: '' }));
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'تعذر إرسال التوضيح');
    } finally {
      setBusyUuid(null);
    }
  };

  const handleRetry = async (requestUuid: string) => {
    if (busyUuid) return;
    setBusyUuid(requestUuid);
    setChatError(null);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>(
        `/api/public/requests/${encodeURIComponent(requestUuid)}/retry`,
        { method: 'POST' }
      );
      setRequests((prev) =>
        prev.map((r) => (r.requestUuid === requestUuid ? res.request : r))
      );
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'تعذر إعادة المحاولة');
    } finally {
      setBusyUuid(null);
    }
  };

  const handleConfirmSelection = async (requestUuid: string, providerId: number) => {
    if (busyUuid) return;
    setBusyUuid(requestUuid);
    setChatError(null);
    setSelectionError(null);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>(
        `/api/public/requests/${encodeURIComponent(requestUuid)}/select-provider`,
        {
          method: 'POST',
          body: JSON.stringify({
            providerId,
            guestName: guestName.trim() || undefined,
            guestContact: guestContact.trim() || undefined,
          }),
        }
      );
      setRequests((prev) =>
        prev.map((r) => (r.requestUuid === requestUuid ? res.request : r))
      );
      setSelectingKey(null);
      setSelectionError(null);
      setGuestName('');
      setGuestContact('');
    } catch (err) {
      setSelectionError(
        err instanceof Error ? err.message : 'تعذر تأكيد اختيار مقدم الخدمة'
      );
    } finally {
      setBusyUuid(null);
    }
  };

  const handleNearbyDecision = async (requestUuid: string, decision: 'accept' | 'reject') => {
    if (busyUuid) return;
    setBusyUuid(requestUuid);
    setChatError(null);
    try {
      const res = await apiRequest<{ request: ServiceRequestItem }>(
        `/api/public/requests/${encodeURIComponent(requestUuid)}/nearby-decision`,
        {
          method: 'POST',
          body: JSON.stringify({ decision }),
        }
      );
      setRequests((prev) =>
        prev.map((r) => (r.requestUuid === requestUuid ? res.request : r))
      );
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'تعذر حفظ قرارك حالياً');
    } finally {
      setBusyUuid(null);
    }
  };

  const renderCandidateCard = (
    m: MatchCandidate,
    reqItem: ServiceRequestItem,
    isAvailableSection: boolean
  ) => {
    const key = `${reqItem.requestUuid}-${m.providerId}`;
    const isSelecting = selectingKey === key;

    return (
      <div
        key={m.id}
        className="chat-card-safe rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="font-display text-base font-bold text-slate-950">{m.providerName}</div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
              <span>{m.primaryProfession}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">خبرة {m.yearsExperience} سنوات</span>
              <span aria-hidden="true">·</span>
              <span>
                {m.city}
                {m.area ? ` - ${m.area}` : ''}
              </span>
            </div>
          </div>

          <div className="text-end shrink-0">
            <div className="font-mono text-xl font-bold text-slate-950 tabular-nums">
              {m.matchScore}%
            </div>
            <div className="text-[11px] text-slate-500">نسبة التوافق</div>
          </div>
        </div>

        {m.matchReasons.length > 0 && (
          <ul className="space-y-1 text-xs text-slate-700">
            {m.matchReasons.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-teal-700 mt-0.5" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        )}

        {isAvailableSection ? (
          <div className="border-t border-slate-200/80 pt-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>متاح في الموعد المطلوب</span>
              </span>

              {m.status === 'accepted' || reqItem.confirmedProviderId === m.providerId ? (
                <span className="text-xs font-semibold text-emerald-800">تم تأكيد الموعد</span>
              ) : m.status === 'selected' ? (
                <span className="text-xs font-semibold text-teal-800">
                  تم إرسال طلبك لمقدم الخدمة
                </span>
              ) : !isSelecting ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectionError(null);
                    setSelectingKey(key);
                  }}
                  className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  اختيار مقدم الخدمة
                </button>
              ) : null}
            </div>

            {isSelecting && (
              <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2.5">
                <div className="text-xs font-semibold text-slate-800">
                  بيانات التواصل لإرسالها لمقدم الخدمة (اختياري):
                </div>
                {selectionError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                    {selectionError}
                  </div>
                )}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="الاسم (اختياري)"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={guestContact}
                    onChange={(e) => setGuestContact(e.target.value)}
                    placeholder="رقم الهاتف أو واتساب للتواصل"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectingKey(null);
                      setSelectionError(null);
                    }}
                    className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    إلغاء
                  </button>
                  <button
                    type="button"
                    disabled={busyUuid === reqItem.requestUuid}
                    onClick={() => handleConfirmSelection(reqItem.requestUuid, m.providerId)}
                    className="rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                  >
                    {busyUuid === reqItem.requestUuid ? 'جارٍ الإرسال...' : 'تأكيد الاختيار'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="border-t border-slate-200/80 pt-3 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-amber-800">
              <CalendarClock className="h-3.5 w-3.5 shrink-0" />
              <span>غير متاح في الوقت المطلوب</span>
              {m.unavailabilityReason && (
                <span className="font-normal text-slate-600">— {m.unavailabilityReason}</span>
              )}
            </div>
            {m.nextAvailableDate && m.nextAvailableTime ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold">أقرب وقت متاح:</span>
                <span className="font-mono tabular-nums">{m.nextAvailableDate}</span>
                <span className="font-mono tabular-nums">
                  من {m.nextAvailableTime}
                  {m.nextAvailableEndTime ? ` إلى ${m.nextAvailableEndTime}` : ''}
                </span>
              </div>
            ) : (
              <div className="rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-600">
                لا توجد مواعيد متاحة مجدولة خلال الأيام القادمة.
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      id="service-chat"
      className="chat-card-safe mx-auto max-w-full sm:max-w-4xl rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden flex flex-col"
    >
      {/* Chat Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-900 p-4 sm:px-5 sm:py-4 text-white">
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-teal-600/20 text-teal-400">
            <Compass className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-base font-bold text-white">
              مساعد بوصلة لطلب الخدمات
            </h2>
            <p className="text-xs text-slate-300">
              اطلب الخدمة التي تحتاجها فوراً في المحادثة دون الحاجة لتسجيل الدخول
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {requests.some((r) => !hiddenRequestUuids.has(r.requestUuid)) && (
            <button
              type="button"
              onClick={() => setHiddenRequestUuids(new Set(requests.map((r) => r.requestUuid)))}
              className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
            >
              محادثة جديدة
            </button>
          )}
          {hiddenRequestUuids.size > 0 && requests.length > 0 && (
            <button
              type="button"
              onClick={() => setHiddenRequestUuids(new Set())}
              className="text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              عرض السجل
            </button>
          )}
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('/register?role=provider')}
              className="text-xs font-medium text-teal-300 hover:text-teal-200 transition-colors cursor-pointer"
            >
              مقدم مهارة؟ سجّل هنا
            </button>
          )}
        </div>
      </div>

      {/* Chat Thread */}
      <div className="flex-1 space-y-5 bg-slate-50/60 p-4 sm:p-6 max-h-[540px] min-h-[300px] overflow-y-auto overflow-x-hidden">
        {/* Welcome Assistant Bubble */}
        <div className="flex items-start gap-2.5 sm:gap-3 w-full max-w-full min-w-0">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-teal-400">
            <Compass className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0 sm:max-w-2xl">
            <div className="chat-card-safe rounded-2xl rounded-ts-sm border border-slate-200 bg-white p-4 text-sm leading-relaxed text-slate-800 space-y-2">
              <p className="font-medium text-slate-950">
                أهلاً بك في بوصلة. اكتب الخدمة التي تحتاجها بطريقتك الطبيعية مع ذكر المدينة والوقت المناسبين لك، وسأرشح لك أنسب مقدمي المهارات المتاحين أو أقرب موعد متاح لهم.
              </p>
              <p className="text-xs text-slate-500">
                مثال: «أحتاج فني تكييف اليوم الساعة 8 مساءً في المنصورة حي الجامعة»
              </p>
            </div>
          </div>
        </div>

        {loadingHistory && (
          <div className="flex items-center justify-center py-4 text-xs text-slate-500 gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>جارٍ تحميل محادثتك...</span>
          </div>
        )}

        {requests
          .filter((r) => !hiddenRequestUuids.has(r.requestUuid))
          .map((reqItem) => {
          const statusMeta = STATUS_LABELS[reqItem.status] || {
            label: reqItem.status,
            tone: 'text-slate-700',
          };

          return (
            <div key={reqItem.requestUuid} className="space-y-4 w-full max-w-full min-w-0">
              {/* User Request Bubble */}
              <div className="flex justify-start w-full max-w-full min-w-0">
                <div className="sm:max-w-xl w-full sm:w-auto min-w-0">
                  <div className="chat-card-safe rounded-2xl rounded-te-sm bg-slate-900 p-4 text-sm text-white">
                    <p className="leading-relaxed">{reqItem.rawDescription}</p>
                  </div>
                </div>
              </div>

              {/* Assistant Response Bubble */}
              <div className="flex items-start gap-2.5 sm:gap-3 w-full max-w-full min-w-0">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-teal-400">
                  <Compass className="h-4 w-4" />
                </span>
                <div className="flex-1 min-w-0 sm:max-w-3xl">
                  <div className="chat-card-safe rounded-2xl rounded-ts-sm border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
                    {/* Status + Extracted Understanding */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <span className={`text-xs font-bold ${statusMeta.tone}`}>
                        {statusMeta.label}
                      </span>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                        {reqItem.extractedService && (
                          <span>الخدمة: {reqItem.extractedService}</span>
                        )}
                        {reqItem.city && reqItem.city !== 'غير محدد' && (
                          <>
                            {reqItem.extractedService && <span aria-hidden="true">·</span>}
                            <span>
                              المدينة: {reqItem.city}
                              {reqItem.area ? ` - ${reqItem.area}` : ''}
                            </span>
                          </>
                        )}
                        {reqItem.requestedDate?.trim() && reqItem.requestedTime?.trim() && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              الموعد: {reqItem.requestedDate} · {reqItem.requestedTime}
                            </span>
                          </>
                        )}
                        {reqItem.extractedSkills && reqItem.extractedSkills.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>المهارات: {reqItem.extractedSkills.join('، ')}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Needs Clarification */}
                    {reqItem.status === 'needs_clarification' && (
                      <div className="chat-card-safe rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
                        <p className="text-sm font-medium text-amber-950">
                          {reqItem.clarificationQuestion ||
                            'هل يمكنك إضافة تفاصيل أكثر حول الخدمة المطلوبة أو المدينة؟'}
                        </p>
                        <div className="flex flex-col sm:flex-row gap-2 w-full max-w-full box-border">
                          <input
                            type="text"
                            value={clarifyInputs[reqItem.requestUuid] || ''}
                            onChange={(e) =>
                              setClarifyInputs((prev) => ({
                                ...prev,
                                [reqItem.requestUuid]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleClarify(reqItem.requestUuid);
                              }
                            }}
                            placeholder="اكتب توضيحك هنا..."
                            className="w-full sm:flex-1 min-w-0 box-border rounded-lg border border-amber-300 bg-white px-3 py-2.5 sm:py-2 text-xs focus:border-teal-600 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={busyUuid === reqItem.requestUuid}
                            onClick={() => handleClarify(reqItem.requestUuid)}
                            className="w-full sm:w-auto shrink-0 rounded-lg bg-amber-700 px-4 py-2.5 sm:py-2 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
                          >
                            {busyUuid === reqItem.requestUuid ? 'جارٍ التحليل...' : 'إرسال'}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Analysis Failed */}
                    {reqItem.status === 'analysis_failed' && (
                      <div className="chat-card-safe rounded-xl border border-rose-200 bg-rose-50 p-4 space-y-2.5">
                        <div className="flex items-start gap-2 text-xs text-rose-900">
                          <AlertCircle className="h-4 w-4 shrink-0 text-rose-700 mt-0.5" />
                          <span>تعذّر تحليل طلبك الآن، حاول مرة أخرى</span>
                        </div>
                        <button
                          type="button"
                          disabled={busyUuid === reqItem.requestUuid}
                          onClick={() => handleRetry(reqItem.requestUuid)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>إعادة المحاولة</span>
                        </button>
                      </div>
                    )}

                  {/* Analyzing / Searching */}
                  {(reqItem.status === 'analyzing' || reqItem.status === 'searching') && (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
                      <span>الطلب قيد المعالجة والبحث عن أفضل المطابقات...</span>
                      <button
                        type="button"
                        onClick={loadConversations}
                        className="inline-flex items-center gap-1 font-semibold text-sky-800 hover:underline cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>تحديث</span>
                      </button>
                    </div>
                  )}

                  {/* Nearby City Suggestion */}
                  {reqItem.status === 'nearby_city_suggested' && reqItem.nearbySuggestion && (
                    <div className="chat-card-safe rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
                      <p className="text-sm font-medium leading-relaxed text-amber-950">
                        {`لا يوجد حالياً مقدّم خدمة "${reqItem.nearbySuggestion.service}" في ${reqItem.city && reqItem.city !== 'غير محدد' ? reqItem.city : 'مدينتك'}. أقرب مقدّم متاح في ${reqItem.nearbySuggestion.city} على بعد ${Number.isInteger(reqItem.nearbySuggestion.distanceKm) ? reqItem.nearbySuggestion.distanceKm : Number(reqItem.nearbySuggestion.distanceKm.toFixed(1))} كم تقريباً. هل تريد المتابعة معه؟`}
                      </p>
                      <div className="rounded-lg border border-amber-200/80 bg-white px-3.5 py-2.5 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-950">
                          {reqItem.nearbySuggestion.providerName}
                        </span>
                        <span className="text-slate-600">
                          {reqItem.nearbySuggestion.primaryProfession} · {reqItem.nearbySuggestion.city}
                        </span>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2 w-full max-w-full box-border">
                        <button
                          type="button"
                          disabled={busyUuid === reqItem.requestUuid}
                          onClick={() => handleNearbyDecision(reqItem.requestUuid, 'accept')}
                          className="w-full sm:w-auto rounded-lg bg-teal-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                        >
                          {busyUuid === reqItem.requestUuid ? 'جارٍ التأكيد...' : 'نعم، تابع'}
                        </button>
                        <button
                          type="button"
                          disabled={busyUuid === reqItem.requestUuid}
                          onClick={() => handleNearbyDecision(reqItem.requestUuid, 'reject')}
                          className="w-full sm:w-auto rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                        >
                          لا، انتظر مقدّماً في مدينتي
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Matches Sections */}
                  {reqItem.status !== 'needs_clarification' &&
                    reqItem.status !== 'analysis_failed' &&
                    reqItem.status !== 'analyzing' &&
                    reqItem.status !== 'searching' &&
                    reqItem.status !== 'nearby_city_suggested' && (
                      <div className="space-y-4">
                        {reqItem.status === 'no_suitable_provider' &&
                        reqItem.availableMatches.length === 0 &&
                        reqItem.unavailableMatches.length === 0 ? (
                          <div className="chat-card-safe rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-relaxed text-slate-700">
                            {`لا يوجد حالياً مقدّم خدمة "${reqItem.extractedService || 'المطلوبة'}" في ${reqItem.city && reqItem.city !== 'غير محدد' ? reqItem.city : 'مدينتك'} أو المدن القريبة منها. سنبلغك عند توفر مقدّم.`}
                          </div>
                        ) : (
                          <>
                            {/* Available Providers */}
                            <div className="space-y-2.5">
                              <h3 className="font-display text-sm font-bold text-slate-900">
                                مقدمو الخدمات المتاحون ({reqItem.availableMatches.length})
                              </h3>
                              {reqItem.availableMatches.length === 0 ? (
                                <p className="text-xs text-slate-600 rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5">
                                  لا يوجد مقدم خدمة متاح في الوقت المطلوب حالياً.
                                </p>
                              ) : (
                                <div className="space-y-2.5">
                                  {reqItem.availableMatches.map((m) =>
                                    renderCandidateCard(m, reqItem, true)
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Unavailable Suitable Providers with Next Available Time */}
                            {reqItem.unavailableMatches.length > 0 && (
                              <div className="space-y-2.5 pt-1">
                                <h3 className="font-display text-sm font-bold text-slate-900">
                                  مناسبون لكن غير متاحين في هذا الوقت — أقرب موعد متاح (
                                  {reqItem.unavailableMatches.length})
                                </h3>
                                <div className="space-y-2.5">
                                  {reqItem.unavailableMatches.map((m) =>
                                    renderCandidateCard(m, reqItem, false)
                                  )}
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}

        {sending && pendingBubble && (
          <div className="space-y-4 w-full max-w-full min-w-0">
            <div className="flex justify-start w-full max-w-full min-w-0">
              <div className="sm:max-w-xl w-full sm:w-auto min-w-0">
                <div className="chat-card-safe rounded-2xl rounded-te-sm bg-slate-900 p-4 text-sm text-white">
                  <p className="leading-relaxed">{pendingBubble.text}</p>
                </div>
              </div>
            </div>
            <div className="flex items-start gap-2.5 sm:gap-3 w-full max-w-full min-w-0">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-teal-400">
                <Compass className="h-4 w-4" />
              </span>
              <div className="flex-1 min-w-0 sm:max-w-2xl">
                <div className="chat-card-safe rounded-2xl rounded-ts-sm border border-slate-200 bg-white p-4 text-xs text-slate-600 flex items-center gap-2">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-teal-700" />
                  <span>جارٍ فهم طلبك والبحث عن أنسب مقدمي المهارات وجداول توفرهم...</span>
                </div>
              </div>
            </div>
          </div>
        )}

        <div ref={threadEndRef} />
      </div>

      {/* Chat Composer */}
      <form
        onSubmit={handleSendMessage}
        className="border-t border-slate-200 bg-white p-4 space-y-3 w-full max-w-full box-border"
      >
        {chatError && (
          <div className="chat-card-safe rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
            {chatError}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowOptions((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            <span>
              {showOptions
                ? 'إخفاء تحديد الموقع والوقت يدوياً'
                : 'تحديد المدينة أو التاريخ والوقت يدوياً (اختياري)'}
            </span>
          </button>
        </div>

        {showOptions && (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-4 rounded-xl border border-slate-200 bg-slate-50 p-3 w-full max-w-full box-border">
            <input
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="المدينة (مثال: المنصورة)"
              className="w-full min-w-0 box-border rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
            />
            <input
              type="text"
              value={area}
              onChange={(e) => setArea(e.target.value)}
              placeholder="المنطقة / الحي"
              className="w-full min-w-0 box-border rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
            />
            <input
              type="date"
              value={requestedDate}
              onChange={(e) => setRequestedDate(e.target.value)}
              className="w-full min-w-0 box-border rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono tabular-nums focus:border-teal-600 focus:outline-none"
            />
            <input
              type="time"
              value={requestedTime}
              onChange={(e) => setRequestedTime(e.target.value)}
              className="w-full min-w-0 box-border rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono tabular-nums focus:border-teal-600 focus:outline-none"
            />
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-end gap-2.5 w-full max-w-full box-border">
          <textarea
            rows={2}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSendMessage(e);
              }
            }}
            placeholder="اكتب طلب الخدمة هنا... (مثال: أحتاج فني تكييف اليوم الساعة 8 مساءً في المنصورة)"
            className="w-full sm:flex-1 min-w-0 box-border resize-none rounded-xl border border-slate-300 px-4 py-3 text-sm leading-relaxed focus:border-teal-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || message.trim().length < 4}
            className="inline-flex w-full sm:w-auto h-[48px] sm:h-[52px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
          >
            <Send className="h-4 w-4" />
            <span>إرسال</span>
          </button>
        </div>
      </form>
    </div>
  );
}
