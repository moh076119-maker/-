import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { canInstall, showIOSPrompt, setShowIOSPrompt, install } = usePWAInstall();

  if (!canInstall) return null;

  return (
    <>
      <button
        type="button"
        onClick={install}
        className={
          compact
            ? 'inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer'
            : 'inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer'
        }
        title="تثبيت تطبيق بوصلة على الجوال"
      >
        <Download className="h-3.5 w-3.5 text-teal-700 shrink-0" />
        <span>تثبيت التطبيق</span>
      </button>

      {showIOSPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display text-base font-bold text-slate-950">
                تثبيت بوصلة على الآيفون لتفعيل الإشعارات
              </h3>
              <button
                type="button"
                onClick={() => setShowIOSPrompt(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed list-decimal list-inside">
              <li>
                اضغط على زر المشاركة{' '}
                <Share className="inline h-3.5 w-3.5 text-teal-700 mx-0.5" /> أسفل متصفح Safari.
              </li>
              <li>اختر «إضافة إلى الصفحة الرئيسية» (Add to Home Screen).</li>
              <li>افتح تطبيق «بوصلة» من الشاشة الرئيسية واضغط «تفعيل إشعارات الجوال».</li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIOSPrompt(false)}
              className="w-full rounded-lg bg-slate-900 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              فهمت
            </button>
          </div>
        </div>
      )}
    </>
  );
}
