import { Compass } from 'lucide-react';

interface SiteFooterProps {
  onNavigate: (path: string) => void;
}

export function SiteFooter({ onNavigate }: SiteFooterProps) {
  return (
    <footer className="border-t border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 py-7 sm:flex-row sm:px-6 lg:px-8">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <Compass className="h-4 w-4 text-teal-700" />
          <span className="font-display">بوصلة</span>
          <span className="font-normal text-xs text-slate-500">— مطابقة ذكية للخدمات والمهارات</span>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-5 text-xs text-slate-600">
          <button
            type="button"
            onClick={() => onNavigate('/complaints')}
            className="font-semibold text-teal-800 hover:text-teal-950 hover:underline cursor-pointer"
          >
            الشكاوى
          </button>
          <a
            href="/bawsala-explainer.mp4"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-slate-900 cursor-pointer"
          >
            فيديو توضيحي
          </a>
          <a
            href="/bawsala-user-guide.pdf"
            download="دليل-استخدام-بوصلة.pdf"
            className="hover:text-slate-900 cursor-pointer"
          >
            دليل الاستخدام (PDF)
          </a>
          <button
            type="button"
            onClick={() => onNavigate('/professions')}
            className="hover:text-slate-900 cursor-pointer"
          >
            المهن ومقدمو الخدمات
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/login')}
            className="hover:text-slate-900 cursor-pointer"
          >
            دخول مقدم المهارة
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/register?role=provider')}
            className="hover:text-slate-900 cursor-pointer"
          >
            تسجيل مقدم مهارة
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/admin')}
            className="hover:text-slate-900 cursor-pointer"
          >
            لوحة الإدارة
          </button>
        </div>
      </div>
    </footer>
  );
}
