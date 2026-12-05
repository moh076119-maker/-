import { Send, Users } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import type { AdminRole, StaffChatMemberSummary, StaffChatMessageItem } from '../types.ts';

interface AdminStaffChatPanelProps {
  currentStaffId: string;
  members: StaffChatMemberSummary[];
  messages: StaffChatMessageItem[];
  onlineStaffIds: string[];
  wsConnected: boolean;
  roleLabels: Record<AdminRole, { label: string; tone: string }>;
  onSendMessage: (body: string) => Promise<void>;
}

export function AdminStaffChatPanel({
  currentStaffId,
  members,
  messages,
  onlineStaffIds,
  wsConnected,
  roleLabels,
  onSendMessage,
}: AdminStaffChatPanelProps) {
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = body.trim();
    if (!clean) return;
    setSendError(null);
    setSending(true);
    try {
      await onSendMessage(clean);
      setBody('');
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'تعذر إرسال الرسالة');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950">
            غرفة المحادثة الداخلية لفريق الإدارة
          </h2>
          <p className="text-xs text-slate-500">
            مساحة محادثة جماعية حصرية تجمع المالك والمدير والمشرف للتنسيق الفوري حول الشكاوى والطلبات.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
            wsConnected ? 'text-emerald-700' : 'text-amber-700'
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              wsConnected ? 'bg-emerald-600' : 'bg-amber-500'
            }`}
          />
          <span>{wsConnected ? 'اتصال فوري نشط' : 'جارٍ إعادة الاتصال...'}</span>
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Roster */}
        <aside className="lg:col-span-4 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-slate-900">
              <Users className="h-4 w-4 text-teal-700" />
              <span>أعضاء الفريق ({members.length})</span>
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              {onlineStaffIds.length} متصل الآن
            </span>
          </div>
          <div className="divide-y divide-slate-100 max-h-52 lg:max-h-[460px] overflow-y-auto">
            {members.map((m) => {
              const roleMeta = roleLabels[m.role] || roleLabels.supervisor;
              const isOnline = onlineStaffIds.includes(m.id);
              const isMe = m.id === currentStaffId;
              return (
                <div key={m.id} className="px-4 py-3 flex items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 truncate">
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          isOnline ? 'bg-emerald-600' : 'bg-slate-300'
                        }`}
                        title={isOnline ? 'متصل الآن' : 'غير متصل'}
                      />
                      <span className="truncate">
                        {m.displayName}
                        {isMe ? ' (أنت)' : ''}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {m.status === 'suspended'
                        ? 'حساب معلق'
                        : isOnline
                          ? 'متصل داخل لوحة الإدارة'
                          : 'غير متصل حالياً'}
                    </div>
                  </div>
                  <span className={`rounded px-2 py-0.5 text-[11px] font-bold shrink-0 ${roleMeta.tone}`}>
                    {roleMeta.label}
                  </span>
                </div>
              );
            })}
          </div>
        </aside>

        {/* Group Chat Room */}
        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col">
          <div className="bg-slate-50/70 p-4 sm:p-5 space-y-4 min-h-[360px] max-h-[460px] overflow-y-auto">
            {messages.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-500">
                لا توجد رسائل بعد في غرفة الإدارة. ابدأ أول رسالة للتنسيق مع المالك والمدير والمشرف.
              </div>
            ) : (
              messages.map((msg) => {
                const isMe = msg.staffMemberId === currentStaffId;
                const roleMeta = roleLabels[msg.senderRole] || roleLabels.supervisor;
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[85%] sm:max-w-[75%] rounded-xl px-4 py-3 text-sm leading-relaxed border ${
                        isMe
                          ? 'bg-teal-700 border-teal-700 text-white'
                          : 'bg-white border-slate-200 text-slate-900'
                      }`}
                    >
                      <div
                        className={`flex flex-wrap items-center justify-between gap-3 text-[11px] mb-1.5 tabular-nums ${
                          isMe ? 'text-teal-100' : 'text-slate-500'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-semibold">
                          <span>{isMe ? `${msg.senderName} (أنت)` : msg.senderName}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              isMe ? 'bg-white/20 text-white' : roleMeta.tone
                            }`}
                          >
                            {roleMeta.label}
                          </span>
                        </div>
                        <span className="font-mono opacity-80">
                          {new Date(msg.createdAt).toLocaleString('ar-EG', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={endRef} />
          </div>

          <form onSubmit={handleSubmit} className="border-t border-slate-200 bg-white p-4 space-y-2">
            {sendError && <p className="text-xs text-rose-700">{sendError}</p>}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <input
                type="text"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="اكتب رسالة لفريق الإدارة (المالك، المدير، المشرف)..."
                className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !body.trim()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <Send className="h-4 w-4" />
                <span>{sending ? 'جارٍ الإرسال...' : 'إرسال'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
