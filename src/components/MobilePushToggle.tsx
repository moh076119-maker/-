import { BellRing, CheckCircle2, ShieldAlert, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  getMobilePushStatus,
  subscribeStaffToMobilePush,
  subscribeUserToMobilePush,
  type MobilePushStatus,
} from '../lib/pushClient.ts';

interface MobilePushToggleProps {
  mode: 'user' | 'staff';
  getStaffToken?: () => Promise<string | null>;
  variant?: 'banner' | 'compact';
  title?: string;
  description?: string;
}

export function MobilePushToggle({
  mode,
  getStaffToken,
  variant = 'banner',
  title = 'إشعارات شريط الجوال الفورية',
  description = 'فعّل التنبيهات لتظهر على شريط الإشعارات في جوالك مثل واتساب حتى عند إغلاق الصفحة.',
}: MobilePushToggleProps) {
  const [status, setStatus] = useState<MobilePushStatus>('default');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    const next = await getMobilePushStatus();
    setStatus(next);
  }, []);

  useEffect(() => {
    refreshStatus();
    const handleChanged = () => {
      refreshStatus();
    };
    window.addEventListener('bawsala:push-status-changed', handleChanged);
    return () => window.removeEventListener('bawsala:push-status-changed', handleChanged);
  }, [refreshStatus]);

  const handleEnable = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (mode === 'staff') {
        if (!getStaffToken) throw new Error('تعذر التحقق من جلسة الإدارة');
        await subscribeStaffToMobilePush(getStaffToken);
      } else {
        await subscribeUserToMobilePush();
      }
      await refreshStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تفعيل إشعارات الجوال');
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  };

  if (status === 'unsupported') {
    return null;
  }

  if (variant === 'compact') {
    if (status === 'subscribed') {
      return (
        <div className="flex items-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-800 border border-emerald-200">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
          <span>إشعارات الجوال مفعّلة على هذا الجهاز</span>
        </div>
      );
    }

    if (status === 'ios-needs-install') {
      return (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 leading-relaxed">
          على الآيفون: اضغط مشاركة ثم «إضافة إلى الصفحة الرئيسية» ثم فعّل إشعارات الجوال من التطبيق المثبّت.
        </div>
      );
    }

    if (status === 'denied') {
      return (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800">
          الإشعارات محظورة في إعدادات المتصفح. اسمح بها للموقع من علامة القفل بجانب الرابط.
        </div>
      );
    }

    return (
      <div className="space-y-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={handleEnable}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
        >
          <BellRing className="h-3.5 w-3.5 shrink-0" />
          <span>{busy ? 'جارٍ التفعيل...' : 'تفعيل إشعارات شريط الجوال'}</span>
        </button>
        {errorMsg && <p className="text-[11px] text-rose-700">{errorMsg}</p>}
      </div>
    );
  }

  if (status === 'subscribed') {
    return (
      <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 whitespace-nowrap shrink-0">
        <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
        <span>إشعارات الجوال مفعّلة</span>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-start gap-3 min-w-0">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-700 text-white shrink-0">
          <Smartphone className="h-4 w-4" />
        </span>
        <div className="space-y-0.5 min-w-0">
          <div className="text-sm font-bold text-slate-900">{title}</div>
          <p className="text-xs text-slate-700 leading-relaxed">
            {status === 'ios-needs-install'
              ? 'لتصل الإشعارات إلى شريط جوالك على iPhone/iPad: اضغط زر المشاركة في Safari ثم «إضافة إلى الصفحة الرئيسية»، وافتح التطبيق من الشاشة الرئيسية.'
              : status === 'denied'
                ? 'تم حظر الإشعارات في المتصفح؛ فعّل «الإشعارات» من إعدادات الموقع بجانب شريط العنوان.'
                : description}
          </p>
          {errorMsg && (
            <p className="text-xs font-medium text-rose-700 flex items-center gap-1 pt-0.5">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </p>
          )}
        </div>
      </div>

      {status !== 'ios-needs-install' && status !== 'denied' && (
        <button
          type="button"
          disabled={busy}
          onClick={handleEnable}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
        >
          <BellRing className="h-4 w-4 text-teal-400 shrink-0" />
          <span>{busy ? 'جارٍ التفعيل...' : 'تفعيل إشعارات الجوال'}</span>
        </button>
      )}
    </div>
  );
}
