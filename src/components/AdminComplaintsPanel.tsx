import { Search, Send } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AdminComplaintItem, AdminRole, ComplaintStatus } from '../types.ts';

interface AdminComplaintsPanelProps {
  complaints: AdminComplaintItem[];
  canReply: boolean;
  roleLabels: Record<AdminRole, { label: string; tone: string }>;
  focusTicketCode?: string | null;
  onClearFocusTicket?: () => void;
  onSendReply: (complaintId: number, body: string) => Promise<void>;
  onChangeStatus: (complaintId: number, status: ComplaintStatus) => Promise<void>;
}

const COMPLAINT_STATUS_OPTIONS: Array<{ value: ComplaintStatus; label: string; tone: string }> = [
  { value: 'open', label: 'مفتوحة', tone: 'text-amber-700' },
  { value: 'in_progress', label: 'قيد المتابعة', tone: 'text-sky-700' },
  { value: 'resolved', label: 'تم الحل', tone: 'text-emerald-700' },
  { value: 'closed', label: 'مغلقة', tone: 'text-slate-500' },
];

export function AdminComplaintsPanel({
  complaints,
  canReply,
  roleLabels,
  focusTicketCode,
  onClearFocusTicket,
  onSendReply,
  onChangeStatus,
}: AdminComplaintsPanelProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | ComplaintStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(() => complaints[0]?.id ?? null);
  const [replyBody, setReplyBody] = useState('');
  const [sending, setSending] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const filteredComplaints = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return complaints.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.subject.toLowerCase().includes(q) ||
        c.ticketCode.toLowerCase().includes(q) ||
        c.reporterName.toLowerCase().includes(q) ||
        (c.reporterContact || '').toLowerCase().includes(q)
      );
    });
  }, [complaints, statusFilter, searchQuery]);

  useEffect(() => {
    if (!focusTicketCode) return;
    const target = complaints.find((c) => c.ticketCode === focusTicketCode);
    if (target) {
      setStatusFilter('all');
      setSearchQuery('');
      setSelectedId(target.id);
      onClearFocusTicket?.();
    }
  }, [focusTicketCode, complaints, onClearFocusTicket]);

  useEffect(() => {
    if (filteredComplaints.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !filteredComplaints.some((c) => c.id === selectedId)) {
      setSelectedId(filteredComplaints[0]!.id);
    }
  }, [filteredComplaints, selectedId]);

  const selected = useMemo(
    () => complaints.find((c) => c.id === selectedId) || null,
    [complaints, selectedId]
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [selected?.messages.length, selected?.id]);

  const handleSubmitReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !replyBody.trim() || !canReply) return;
    setLocalError(null);
    setSending(true);
    try {
      await onSendReply(selected.id, replyBody.trim());
      setReplyBody('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'تعذر إرسال الرد');
    } finally {
      setSending(false);
    }
  };

  const handleStatusSelect = async (nextStatus: ComplaintStatus) => {
    if (!selected || !canReply) return;
    setLocalError(null);
    setUpdatingStatus(true);
    try {
      await onChangeStatus(selected.id, nextStatus);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'تعذر تحديث الحالة');
    } finally {
      setUpdatingStatus(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950">
            شكاوى المستخدمين والرد المباشر
          </h2>
          <p className="text-xs text-slate-500">
            يمكن للمالك والمدير والمشرف متابعة الشكاوى والرد عليها؛ وتظهر ردودكم للمستخدم باسم «إدارة الموقع».
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 w-full lg:w-auto">
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث برمز التذكرة أو العنوان..."
              className="w-full rounded-lg border border-slate-300 bg-white ps-9 pe-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 overflow-x-auto max-w-full">
            {[
              { id: 'all' as const, label: 'الكل' },
              ...COMPLAINT_STATUS_OPTIONS.map((o) => ({ id: o.value, label: o.label })),
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setStatusFilter(item.id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                  statusFilter === item.id
                    ? 'bg-white text-slate-950 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {complaints.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          لا توجد شكاوى مسجلة من المستخدمين حتى الآن.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Ticket Queue */}
          <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 max-h-64 lg:max-h-[560px] overflow-y-auto">
            {filteredComplaints.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                لا توجد شكاوى مطابقة للتصفية الحالية.
              </div>
            ) : (
              filteredComplaints.map((c) => {
                const stMeta =
                  COMPLAINT_STATUS_OPTIONS.find((o) => o.value === c.status) ||
                  COMPLAINT_STATUS_OPTIONS[0]!;
                const isSelected = c.id === selected?.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedId(c.id)}
                    className={`w-full text-start p-4 space-y-1.5 transition-colors cursor-pointer ${
                      isSelected ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-bold text-slate-950 line-clamp-1">
                        {c.subject}
                      </span>
                      <span className={`text-xs font-semibold shrink-0 ${stMeta.tone}`}>
                        {stMeta.label}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600">
                      {c.reporterName}
                      {c.reporterContact ? ` · ${c.reporterContact}` : ''}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                      <span className="font-mono">{c.ticketCode}</span>
                      <span>{c.messages.length} رسائل</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Active Complaint Thread */}
          <div className="lg:col-span-8">
            {!selected ? (
              <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
                اختر شكوى من القائمة لعرض المحادثة والرد عليها.
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col">
                <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <h3 className="font-display text-base font-bold text-slate-950 truncate">
                      {selected.subject}
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
                      <span className="font-mono font-semibold text-slate-700">
                        {selected.ticketCode}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>المشتكي: {selected.reporterName}</span>
                      {selected.reporterContact && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{selected.reporterContact}</span>
                        </>
                      )}
                      {selected.relatedRequestUuid && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">طلب: {selected.relatedRequestUuid}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {canReply && (
                    <select
                      value={selected.status}
                      disabled={updatingStatus}
                      onChange={(e) => handleStatusSelect(e.target.value as ComplaintStatus)}
                      aria-label="حالة الشكوى"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-teal-600 focus:outline-none"
                    >
                      {COMPLAINT_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="bg-slate-50/70 p-4 sm:p-5 space-y-4 min-h-[320px] max-h-[420px] overflow-y-auto">
                  {selected.messages.map((m) => {
                    const isStaff = m.senderType === 'staff';
                    const roleInfo = m.senderRole ? roleLabels[m.senderRole] : null;
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isStaff ? 'items-end' : 'items-start'}`}
                      >
                        <div
                          className={`max-w-[85%] sm:max-w-[75%] rounded-xl px-4 py-3 text-sm leading-relaxed border ${
                            isStaff
                              ? 'bg-slate-900 border-slate-900 text-white'
                              : 'bg-white border-slate-200 text-slate-900'
                          }`}
                        >
                          <div
                            className={`flex flex-wrap items-center justify-between gap-3 text-[11px] mb-1.5 tabular-nums ${
                              isStaff ? 'text-slate-300' : 'text-slate-500'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 font-semibold">
                              <span>{m.senderDisplayName}</span>
                              {isStaff && roleInfo && (
                                <span className={`rounded px-1.5 py-0.5 text-[10px] ${roleInfo.tone}`}>
                                  {roleInfo.label}
                                </span>
                              )}
                            </div>
                            <span className="font-mono opacity-80">
                              {new Date(m.createdAt).toLocaleString('ar-EG', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap break-words">{m.body}</p>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>

                {canReply && (
                  <form
                    onSubmit={handleSubmitReply}
                    className="border-t border-slate-200 bg-white p-4 space-y-2"
                  >
                    {localError && <p className="text-xs text-rose-700">{localError}</p>}
                    {selected.status === 'closed' ? (
                      <p className="text-xs text-slate-500">
                        الشكوى مغلقة حالياً. غيّر الحالة من القائمة أعلاه لإرسال رد جديد.
                      </p>
                    ) : (
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                        <input
                          type="text"
                          value={replyBody}
                          onChange={(e) => setReplyBody(e.target.value)}
                          placeholder="اكتب رد الإدارة على الشكوى (سيظهر باسم إدارة الموقع)..."
                          className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={sending || !replyBody.trim()}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          <Send className="h-4 w-4" />
                          <span>{sending ? 'جارٍ الإرسال...' : 'إرسال الرد'}</span>
                        </button>
                      </div>
                    )}
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
