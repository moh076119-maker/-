import {
  Check,
  Copy,
  MessageSquarePlus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, getGuestToken, setGuestToken } from '../lib/api.ts';
import type { ComplaintStatus, PublicComplaintItem, PublicComplaintMessage } from '../types.ts';

interface ComplaintsPageProps {
  initialTicketCode?: string;
  onNavigate: (path: string) => void;
}

const STATUS_META: Record<ComplaintStatus, { label: string; tone: string }> = {
  open: { label: 'مفتوحة', tone: 'text-amber-700' },
  in_progress: { label: 'قيد المتابعة', tone: 'text-sky-700' },
  resolved: { label: 'تم الحل', tone: 'text-emerald-700' },
  closed: { label: 'مغلقة', tone: 'text-slate-500' },
};

function mergeComplaintMessage(
  existing: PublicComplaintMessage[],
  incoming: PublicComplaintMessage
): PublicComplaintMessage[] {
  if (existing.some((m) => m.id === incoming.id)) {
    return existing;
  }
  return [...existing, incoming];
}

export function ComplaintsPage({ initialTicketCode, onNavigate }: ComplaintsPageProps) {
  const { profile } = useAuth();
  const [complaintsList, setComplaintsList] = useState<PublicComplaintItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedTicketCode, setSelectedTicketCode] = useState<string | null>(
    initialTicketCode ? initialTicketCode.toUpperCase() : null
  );
  const [viewMode, setViewMode] = useState<'chat' | 'new'>('new');

  // Lookup by ticket code
  const [trackInput, setTrackInput] = useState('');
  const [trackBusy, setTrackBusy] = useState(false);
  const [trackError, setTrackError] = useState<string | null>(null);

  // New complaint form
  const [reporterName, setReporterName] = useState('');
  const [reporterContact, setReporterContact] = useState('');
  const [subject, setSubject] = useState('');
  const [relatedRequestUuid, setRelatedRequestUuid] = useState('');
  const [initialMessage, setInitialMessage] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Chat reply input
  const [replyText, setReplyText] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (profile) {
      setReporterName((prev) => prev || profile.fullName);
      setReporterContact((prev) => prev || profile.phone || profile.email || '');
    }
  }, [profile]);

  useEffect(() => {
    if (initialTicketCode) {
      setSelectedTicketCode(initialTicketCode.toUpperCase());
      setViewMode('chat');
    }
  }, [initialTicketCode]);

  const loadComplaints = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ complaints: PublicComplaintItem[] }>('/api/public/complaints');
      setComplaintsList(res.complaints);
      if (res.complaints.length > 0) {
        setSelectedTicketCode((prev) => {
          if (prev && res.complaints.some((c) => c.ticketCode === prev)) {
            return prev;
          }
          return res.complaints[0]!.ticketCode;
        });
        setViewMode('chat');
      } else {
        setViewMode('new');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل الشكاوى');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadComplaints();
  }, [loadComplaints]);

  const selectedComplaint = useMemo(
    () => complaintsList.find((c) => c.ticketCode === selectedTicketCode) || null,
    [complaintsList, selectedTicketCode]
  );

  useEffect(() => {
    if (viewMode === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [selectedComplaint?.messages.length, viewMode]);

  // Real-time WebSocket subscription for the selected complaint ticket
  useEffect(() => {
    if (!selectedTicketCode || viewMode !== 'chat') return;

    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (!active) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws = socket;

      socket.onopen = () => {
        const guestToken = getGuestToken();
        socket.send(
          JSON.stringify({
            type: 'join_complaint',
            ticketCode: selectedTicketCode,
            guestToken: guestToken || undefined,
            trackingCode: selectedTicketCode,
          })
        );
      };

      socket.onmessage = (event) => {
        try {
          const payload = JSON.parse(String(event.data || '{}')) as {
            type?: string;
            ticketCode?: string;
            message?: PublicComplaintMessage;
            status?: ComplaintStatus;
            updatedAt?: string;
          };

          if (
            payload.type === 'complaint:message' &&
            payload.ticketCode === selectedTicketCode &&
            payload.message
          ) {
            const incoming = payload.message;
            setComplaintsList((prev) =>
              prev.map((c) =>
                c.ticketCode === selectedTicketCode
                  ? {
                      ...c,
                      updatedAt: incoming.createdAt,
                      messages: mergeComplaintMessage(c.messages, incoming),
                    }
                  : c
              )
            );
          } else if (
            payload.type === 'complaint:status' &&
            payload.ticketCode === selectedTicketCode &&
            payload.status
          ) {
            setComplaintsList((prev) =>
              prev.map((c) =>
                c.ticketCode === selectedTicketCode
                  ? {
                      ...c,
                      status: payload.status!,
                      updatedAt: payload.updatedAt || c.updatedAt,
                    }
                  : c
              )
            );
          }
        } catch {
          // Ignore malformed WS payloads
        }
      };

      socket.onclose = () => {
        if (active) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();

    return () => {
      active = false;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [selectedTicketCode, viewMode]);

  const handleTrackTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = trackInput.trim().toUpperCase();
    if (!clean) return;
    setTrackBusy(true);
    setTrackError(null);
    try {
      const res = await apiRequest<{ complaint: PublicComplaintItem }>(
        `/api/public/complaints?ticketCode=${encodeURIComponent(clean)}`
      );
      setComplaintsList((prev) => {
        const exists = prev.some((c) => c.ticketCode === res.complaint.ticketCode);
        if (exists) {
          return prev.map((c) =>
            c.ticketCode === res.complaint.ticketCode ? res.complaint : c
          );
        }
        return [res.complaint, ...prev];
      });
      setSelectedTicketCode(res.complaint.ticketCode);
      setViewMode('chat');
      setTrackInput('');
    } catch (err) {
      setTrackError(err instanceof Error ? err.message : 'تعذر العثور على الشكوى');
    } finally {
      setTrackBusy(false);
    }
  };

  const handleCreateComplaint = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setCreateBusy(true);
    try {
      const res = await apiRequest<{ complaint: PublicComplaintItem; guestToken?: string }>(
        '/api/public/complaints',
        {
          method: 'POST',
          body: JSON.stringify({
            reporterName: reporterName.trim(),
            reporterContact: reporterContact.trim() || undefined,
            subject: subject.trim(),
            message: initialMessage.trim(),
            relatedRequestUuid: relatedRequestUuid.trim() || undefined,
          }),
        }
      );

      if (res.guestToken) {
        setGuestToken(res.guestToken);
      }

      setComplaintsList((prev) => [res.complaint, ...prev]);
      setSelectedTicketCode(res.complaint.ticketCode);
      setViewMode('chat');
      setSubject('');
      setRelatedRequestUuid('');
      setInitialMessage('');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'تعذر إرسال الشكوى');
    } finally {
      setCreateBusy(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedComplaint) return;
    const clean = replyText.trim();
    if (!clean) return;

    setReplyError(null);
    setReplyBusy(true);
    try {
      const res = await apiRequest<{ message: PublicComplaintMessage; status: ComplaintStatus }>(
        `/api/public/complaints/${encodeURIComponent(selectedComplaint.ticketCode)}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            body: clean,
            trackingCode: selectedComplaint.ticketCode,
          }),
        }
      );

      setComplaintsList((prev) =>
        prev.map((c) =>
          c.ticketCode === selectedComplaint.ticketCode
            ? {
                ...c,
                status: res.status,
                updatedAt: res.message.createdAt,
                messages: mergeComplaintMessage(c.messages, res.message),
              }
            : c
        )
      );
      setReplyText('');
    } catch (err) {
      setReplyError(err instanceof Error ? err.message : 'تعذر إرسال الرسالة');
    } finally {
      setReplyBusy(false);
    }
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="bg-slate-50 text-slate-900 min-h-[calc(100vh-140px)]">
      {/* Page Header */}
      <section className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="space-y-2 max-w-2xl">
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-950 text-balance">
              الشكاوى والتواصل المباشر مع إدارة الموقع
            </h1>
            <p className="text-sm leading-relaxed text-slate-600">
              افتح محادثة شكوى خاصة لمتابعة أي ملاحظة حول طلبات الخدمة أو مقدمي المهارات، وستصلك ردود فريق الإدارة مباشرة في نفس المحادثة.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('new')}
              className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-teal-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MessageSquarePlus className="h-4 w-4" />
              <span>فتح شكوى جديدة</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              العودة للرئيسية
            </button>
          </div>
        </div>
      </section>

      {/* Main Split Workspace */}
      <section className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Sidebar: Track + Ticket List */}
          <aside className="lg:col-span-4 space-y-4">
            {/* Lookup by ticket code */}
            <form
              onSubmit={handleTrackTicket}
              className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5"
            >
              <label
                htmlFor="track-ticket-input"
                className="block text-xs font-semibold text-slate-800"
              >
                متابعة شكوى سابقة برمز التذكرة
              </label>
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Search className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    id="track-ticket-input"
                    type="text"
                    value={trackInput}
                    onChange={(e) => setTrackInput(e.target.value)}
                    placeholder="مثال: CMP-4A9F2C81D0"
                    className="w-full rounded-lg border border-slate-300 bg-white ps-9 pe-3 py-2 font-mono text-xs uppercase focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={trackBusy}
                  className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {trackBusy ? 'جارٍ البحث...' : 'متابعة'}
                </button>
              </div>
              {trackError && <p className="text-xs text-rose-700">{trackError}</p>}
            </form>

            {/* User Complaints List */}
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-4 py-3 flex items-center justify-between gap-2">
                <span className="font-display text-sm font-bold text-slate-900 tabular-nums">
                  شكاويك ({complaintsList.length})
                </span>
                <button
                  type="button"
                  onClick={loadComplaints}
                  className="text-xs font-medium text-slate-500 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>تحديث</span>
                </button>
              </div>

              {loading ? (
                <div className="p-4 space-y-3 animate-pulse">
                  <div className="h-12 rounded bg-slate-100" />
                  <div className="h-12 rounded bg-slate-100" />
                </div>
              ) : error ? (
                <div className="p-4 text-xs text-rose-700 space-y-2">
                  <p>{error}</p>
                  <button
                    type="button"
                    onClick={loadComplaints}
                    className="font-semibold text-slate-900 underline cursor-pointer"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              ) : complaintsList.length === 0 ? (
                <div className="p-6 text-center space-y-2">
                  <p className="text-xs text-slate-500">
                    لا توجد شكاوى مسجلة في هذه الجلسة بعد.
                  </p>
                  <button
                    type="button"
                    onClick={() => setViewMode('new')}
                    className="text-xs font-semibold text-teal-800 hover:underline cursor-pointer"
                  >
                    ابدأ أول شكوى الآن
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 max-h-[440px] overflow-y-auto">
                  {complaintsList.map((item) => {
                    const isSelected =
                      viewMode === 'chat' && item.ticketCode === selectedTicketCode;
                    const st = STATUS_META[item.status] || STATUS_META.open;
                    return (
                      <button
                        key={item.ticketCode}
                        type="button"
                        onClick={() => {
                          setSelectedTicketCode(item.ticketCode);
                          setViewMode('chat');
                        }}
                        className={`w-full text-start p-4 space-y-1.5 transition-colors cursor-pointer ${
                          isSelected ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-950 line-clamp-1">
                            {item.subject}
                          </span>
                          <span className={`text-xs font-semibold shrink-0 ${st.tone}`}>
                            {st.label}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
                          <span className="font-mono">{item.ticketCode}</span>
                          <span>{item.messages.length} رسائل</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>

          {/* Main Area: New Complaint Form OR Active Complaint Chat */}
          <div className="lg:col-span-8">
            {viewMode === 'new' || !selectedComplaint ? (
              <form
                onSubmit={handleCreateComplaint}
                className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
              >
                <div className="border-b border-slate-100 pb-4 space-y-1">
                  <h2 className="font-display text-lg font-bold text-slate-950">
                    فتح محادثة شكوى جديدة
                  </h2>
                  <p className="text-xs text-slate-500">
                    تصل شكواك مباشرة إلى إدارة الموقع، ويمكنك الاحتفاظ برمز التذكرة لمتابعة الردود في أي وقت.
                  </p>
                </div>

                {createError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800">
                    {createError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="complaint-name" className="block text-xs font-semibold text-slate-800">
                      الاسم الكامل
                    </label>
                    <input
                      id="complaint-name"
                      type="text"
                      required
                      value={reporterName}
                      onChange={(e) => setReporterName(e.target.value)}
                      placeholder="اكتب اسمك"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="complaint-contact" className="block text-xs font-semibold text-slate-800">
                      رقم الجوال أو البريد الإلكتروني (اختياري)
                    </label>
                    <input
                      id="complaint-contact"
                      type="text"
                      value={reporterContact}
                      onChange={(e) => setReporterContact(e.target.value)}
                      placeholder="05xxxxxxxx أو البريد"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="complaint-subject" className="block text-xs font-semibold text-slate-800">
                      عنوان الشكوى
                    </label>
                    <input
                      id="complaint-subject"
                      type="text"
                      required
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="مثال: تأخر مقدم الخدمة عن الموعد"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="complaint-req-ref" className="block text-xs font-semibold text-slate-800">
                      مرجع طلب الخدمة (اختياري)
                    </label>
                    <input
                      id="complaint-req-ref"
                      type="text"
                      value={relatedRequestUuid}
                      onChange={(e) => setRelatedRequestUuid(e.target.value)}
                      placeholder="إن وجد"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="complaint-body" className="block text-xs font-semibold text-slate-800">
                    تفاصيل الشكوى
                  </label>
                  <textarea
                    id="complaint-body"
                    required
                    rows={4}
                    value={initialMessage}
                    onChange={(e) => setInitialMessage(e.target.value)}
                    placeholder="اشرح تفاصيل المشكلة بوضوح لتتمكن إدارة الموقع من معالجتها والرد عليك..."
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm leading-relaxed focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <span className="text-xs text-slate-500">
                    سيتم الرد عليك مباشرة من قبل إدارة الموقع في هذه المحادثة.
                  </span>
                  <button
                    type="submit"
                    disabled={createBusy}
                    className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-6 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <Send className="h-4 w-4" />
                    <span>{createBusy ? 'جارٍ الإرسال...' : 'إرسال وبدء المحادثة'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col">
                {/* Conversation Header */}
                <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3 bg-white">
                  <div className="space-y-1 min-w-0">
                    <h2 className="font-display text-base sm:text-lg font-bold text-slate-950 truncate">
                      {selectedComplaint.subject}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 tabular-nums">
                      <span className="font-mono font-semibold text-slate-700">
                        {selectedComplaint.ticketCode}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyCode(selectedComplaint.ticketCode)}
                        className="inline-flex items-center gap-1 text-teal-800 hover:underline cursor-pointer"
                      >
                        {copiedCode ? (
                          <>
                            <Check className="h-3 w-3" />
                            <span>تم النسخ</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>نسخ الرمز</span>
                          </>
                        )}
                      </button>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`font-semibold ${
                          (STATUS_META[selectedComplaint.status] || STATUS_META.open).tone
                        }`}
                      >
                        {(STATUS_META[selectedComplaint.status] || STATUS_META.open).label}
                      </span>
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                    <ShieldCheck className="h-4 w-4 text-teal-700" />
                    <span>محادثة مباشرة مع إدارة الموقع</span>
                  </div>
                </div>

                {/* Messages Stream */}
                <div className="bg-slate-50/70 p-4 sm:p-5 space-y-4 min-h-[340px] max-h-[480px] overflow-y-auto">
                  {selectedComplaint.messages.map((msg) => {
                    const isStaff = msg.senderType === 'staff';
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isStaff ? 'items-start' : 'items-end'}`}
                      >
                        <div
                          className={`max-w-[85%] sm:max-w-[75%] rounded-xl px-4 py-3 text-sm leading-relaxed border ${
                            isStaff
                              ? 'bg-white border-slate-200 text-slate-900'
                              : 'bg-teal-700 border-teal-700 text-white'
                          }`}
                        >
                          <div
                            className={`flex items-center justify-between gap-4 text-[11px] mb-1.5 tabular-nums ${
                              isStaff ? 'text-teal-800 font-semibold' : 'text-teal-100'
                            }`}
                          >
                            <span>{isStaff ? 'إدارة الموقع' : msg.senderDisplayName}</span>
                            <span className="font-mono opacity-80">
                              {new Date(msg.createdAt).toLocaleTimeString('ar-EG', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>

                {/* Reply Composer */}
                {selectedComplaint.status === 'closed' ? (
                  <div className="border-t border-slate-200 bg-slate-50 px-5 py-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
                    <span>تم إغلاق هذه الشكوى. إذا احتجت لمتابعة جديدة يمكنك فتح شكوى جديدة.</span>
                    <button
                      type="button"
                      onClick={() => setViewMode('new')}
                      className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                    >
                      فتح شكوى جديدة
                    </button>
                  </div>
                ) : (
                  <form
                    onSubmit={handleSendReply}
                    className="border-t border-slate-200 bg-white p-4 space-y-2"
                  >
                    {replyError && <p className="text-xs text-rose-700">{replyError}</p>}
                    <div className="flex items-center gap-2.5">
                      <input
                        type="text"
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        placeholder="اكتب رسالتك أو استفسارك لإدارة الموقع..."
                        className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={replyBusy || !replyText.trim()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                      >
                        <Send className="h-4 w-4" />
                        <span>{replyBusy ? 'جارٍ الإرسال...' : 'إرسال'}</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
