import { CalendarClock, CheckCircle2, MapPin, Sparkles } from 'lucide-react';
import { ServiceChat } from '../components/ServiceChat.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface LandingPageProps {
  initialPrefill?: string;
  onNavigate: (path: string) => void;
}

export function LandingPage({ initialPrefill, onNavigate }: LandingPageProps) {
  const { profile } = useAuth();

  const scrollToChat = () => {
    document.getElementById('service-chat')?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleJoinProvider = () => {
    if (profile?.role === 'provider') {
      onNavigate('/provider');
    } else {
      onNavigate('/register?role=provider');
    }
  };

  return (
    <div className="bg-slate-50 text-slate-900">
      {/* 1. Compact Hero + Direct Service Seeker Chat (No Login Required) */}
      <section className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-4xl px-4 pt-10 pb-14 sm:px-6 space-y-8">
          <div className="text-center space-y-3">
            <h1 className="font-display text-3xl font-bold leading-snug text-slate-950 sm:text-4xl text-balance">
              اعثر على المهارة المناسبة في الوقت المناسب
            </h1>
            <p className="mx-auto max-w-2xl text-sm leading-relaxed text-slate-600 sm:text-base">
              اكتب الخدمة التي تحتاجها في المحادثة أدناه مباشرة دون تسجيل دخول، وسنرشح لك الأنسب حسب المهارة والموقع ووقت التوفر.
            </p>
          </div>

          <ServiceChat initialPrefill={initialPrefill} onNavigate={onNavigate} />
        </div>
      </section>

      {/* 2. How It Works — Simple 3 Steps */}
      <section id="how-it-works" className="mx-auto max-w-5xl px-4 py-14 sm:px-6">
        <h2 className="font-display text-center text-2xl font-bold text-slate-950 mb-8">
          كيف تعمل المنصة؟
        </h2>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-2">
            <div className="font-mono text-sm font-semibold text-teal-700 tabular-nums">01</div>
            <h3 className="font-display text-base font-bold text-slate-900">اكتب طلبك في المحادثة</h3>
            <p className="text-sm leading-relaxed text-slate-600">
              صف الخدمة التي تحتاجها بلغة عادية مباشرة دون إنشاء حساب، مع ذكر المدينة والوقت المناسبين.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-2">
            <div className="font-mono text-sm font-semibold text-teal-700 tabular-nums">02</div>
            <h3 className="font-display text-base font-bold text-slate-900">مطابقة دقيقة تلقائية</h3>
            <p className="text-sm leading-relaxed text-slate-600">
              تفهم المنصة طلبك وتقارنه بالمهارات والخبرة والموقع وجداول التوفر الفعلية.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-2">
            <div className="font-mono text-sm font-semibold text-teal-700 tabular-nums">03</div>
            <h3 className="font-display text-base font-bold text-slate-900">اختيار واضح وسريع</h3>
            <p className="text-sm leading-relaxed text-slate-600">
              تظهر لك أفضل الترشيحات مع أسباب الاختيار، أو أقرب موعد متاح إن لم يتوفر أحد فوراً.
            </p>
          </div>
        </div>
      </section>

      {/* 3. Features — Clean & Light */}
      <section id="features" className="border-y border-slate-200 bg-white py-14">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          <h2 className="font-display text-center text-2xl font-bold text-slate-950 mb-8">
            مميزات بوصلة
          </h2>
          <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
            <div className="space-y-2.5 text-center px-2">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-900">
                <Sparkles className="h-5 w-5" />
              </div>
              <h3 className="font-display text-base font-bold text-slate-900">فهم الطلب باللغة الطبيعية</h3>
              <p className="text-sm leading-relaxed text-slate-600">
                فقط اكتب ما تحتاجه في المحادثة الفورية وسنصل بك للمتخصص الأنسب دون قيود أو تسجيل.
              </p>
            </div>

            <div className="space-y-2.5 text-center px-2">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-teal-700">
                <MapPin className="h-5 w-5" />
              </div>
              <h3 className="font-display text-base font-bold text-slate-900">ترشيح حسب الموقع والخبرة</h3>
              <p className="text-sm leading-relaxed text-slate-600">
                أولوية لمقدمي المهارات الأقرب لمنطقتك والأكثر ملاءمة لمتطلبات خدمتك.
              </p>
            </div>

            <div className="space-y-2.5 text-center px-2">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-900">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <h3 className="font-display text-base font-bold text-slate-900">شفافية في أسباب الترشيح</h3>
              <p className="text-sm leading-relaxed text-slate-600">
                تعرض كل نتيجة سبب ترشيحها ونسبة التوافق الحقيقية دون أي أرقام عشوائية.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Smart Matching Highlight — Concise & Direct */}
      <section id="smart-matching" className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center space-y-4">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
            <CalendarClock className="h-6 w-6" />
          </div>
          <h2 className="font-display text-2xl font-bold text-slate-950">
            المطابقة الذكية ومعرفة أقرب موعد متاح
          </h2>
          <p className="mx-auto max-w-2xl text-sm leading-relaxed text-slate-600 sm:text-base">
            عندما لا يتوفر مقدم خدمة في الساعة التي حددتها، تعرض لك المنصة مقدمي المهارات المناسبين مع أقرب يوم ووقت متاح لكل منهم من جدولهم الفعلي.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={scrollToChat}
              className="rounded-lg bg-teal-700 px-6 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 transition-colors cursor-pointer"
            >
              اكتب طلبك في المحادثة
            </button>
            <button
              type="button"
              onClick={handleJoinProvider}
              className="rounded-lg border border-slate-300 bg-white px-6 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              انضم كمقدم مهارة
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
