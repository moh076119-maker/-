import { ArrowRight, Briefcase, CheckCircle2, Compass, KeyRound, Mail, User } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';

interface AuthPageProps {
  mode: 'login' | 'register' | 'forgot-password' | 'reset-password';
  initialRole?: 'seeker' | 'provider';
  resetToken?: string;
  onNavigate: (path: string) => void;
}

export function AuthPage({ mode, initialRole = 'provider', resetToken = '', onNavigate }: AuthPageProps) {
  const {
    profile,
    pendingGoogleUser,
    loginWithEmail,
    registerWithEmail,
    signInWithGoogle,
    completeGoogleOnboarding,
    clearPendingGoogleUser,
  } = useAuth();

  const [role, setRole] = useState<'seeker' | 'provider'>(initialRole);
  const [showRoleSwitcher, setShowRoleSwitcher] = useState(initialRole === 'seeker');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [city, setCity] = useState('');
  const [area, setArea] = useState('');
  const [phone, setPhone] = useState('');
  const [primaryProfession, setPrimaryProfession] = useState('');
  const [yearsExperience, setYearsExperience] = useState('1');
  const [skillsList, setSkillsList] = useState('');
  const [bio, setBio] = useState('');

  // Forgot / Reset state
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [tokenInput, setTokenInput] = useState(resetToken);

  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setRole(initialRole);
    if (initialRole === 'seeker') setShowRoleSwitcher(true);
  }, [initialRole]);

  useEffect(() => {
    setError(null);
    setSuccessMsg(null);
  }, [mode]);

  useEffect(() => {
    setTokenInput(resetToken);
  }, [resetToken]);

  useEffect(() => {
    if (pendingGoogleUser?.suggestedName) {
      setFullName((prev) => prev || pendingGoogleUser.suggestedName);
    }
  }, [pendingGoogleUser]);

  useEffect(() => {
    if (profile) {
      if (profile.role === 'admin') onNavigate('/admin');
      else if (profile.role === 'provider') onNavigate('/provider');
      else onNavigate('/dashboard');
    }
  }, [profile, onNavigate]);

  const redirectForRole = (r: string) => {
    if (r === 'admin') onNavigate('/admin');
    else if (r === 'provider') onNavigate('/provider');
    else onNavigate('/dashboard');
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const p = await loginWithEmail(email, password);
      redirectForRole(p.role);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const p = await registerWithEmail({
        role,
        fullName,
        email,
        password,
        city,
        area,
        phone,
        primaryProfession: role === 'provider' ? primaryProfession : undefined,
        yearsExperience: role === 'provider' ? Number(yearsExperience) || 0 : undefined,
        skillsList: role === 'provider' ? skillsList : undefined,
        bio: role === 'provider' ? bio : undefined,
      });
      redirectForRole(p.role);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الحساب');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const result = await signInWithGoogle();
      if (!result.needsOnboarding && result.profile) {
        redirectForRole(result.profile.role);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول عبر Google');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleOnboarding = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const p = await completeGoogleOnboarding({
        role,
        fullName,
        city,
        area,
        phone,
        primaryProfession: role === 'provider' ? primaryProfession : undefined,
        yearsExperience: role === 'provider' ? Number(yearsExperience) || 0 : undefined,
        skillsList: role === 'provider' ? skillsList : undefined,
        bio: role === 'provider' ? bio : undefined,
      });
      redirectForRole(p.role);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إكمال بيانات الحساب');
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setSuccessMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال طلب استعادة كلمة المرور');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: tokenInput, newPassword: resetNewPassword }),
      });
      setSuccessMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إعادة تعيين كلمة المرور');
    } finally {
      setSubmitting(false);
    }
  };

  // Google Onboarding Completion View
  if (pendingGoogleUser) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
        <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 space-y-6">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-bold text-slate-900">
              إكمال إعداد حسابك في بوصلة
            </h1>
            <p className="text-sm text-slate-600">
              تم التحقق من بريدك عبر Google ({pendingGoogleUser.email}). اختر نوع الحساب وأكمل البيانات المطلوبة.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 p-1 rounded-lg bg-slate-100">
            <button
              type="button"
              onClick={() => setRole('seeker')}
              className={`flex items-center justify-center gap-2 rounded-md py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                role === 'seeker' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <User className="h-4 w-4" />
              <span>طالب خدمة</span>
            </button>
            <button
              type="button"
              onClick={() => setRole('provider')}
              className={`flex items-center justify-center gap-2 rounded-md py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                role === 'provider' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Briefcase className="h-4 w-4" />
              <span>مقدم مهارة</span>
            </button>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {error}
            </div>
          )}

          <form onSubmit={handleGoogleOnboarding} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">الاسم الكامل</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">رقم الهاتف (اختياري)</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">المدينة</label>
                <input
                  type="text"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="مثال: المنصورة"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">المنطقة / الحي</label>
                <input
                  type="text"
                  required
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  placeholder="مثال: حي الجامعة"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>

            {role === 'provider' && (
              <div className="space-y-4 border-t border-slate-200 pt-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">المهنة الأساسية</label>
                    <input
                      type="text"
                      required
                      value={primaryProfession}
                      onChange={(e) => setPrimaryProfession(e.target.value)}
                      placeholder="مثال: فني تكييف وتبريد"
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
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none tabular-nums"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    المهارات (افصل بينها بفاصلة)
                  </label>
                  <input
                    type="text"
                    required
                    value={skillsList}
                    onChange={(e) => setSkillsList(e.target.value)}
                    placeholder="مثال: صيانة تكييف، شحن فريون، تشخيص أعطال"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">وصف مختصر للخدمات</label>
                  <textarea
                    rows={3}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={clearPendingGoogleUser}
                className="text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-teal-700 px-6 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جارٍ حفظ الحساب...' : 'حفظ ومتابعة'}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-teal-400">
              <Compass className="h-5 w-5" />
            </span>
            <div>
              <h1 className="font-display text-2xl font-bold text-slate-950">
                {mode === 'login' && 'تسجيل الدخول إلى بوصلة'}
                {mode === 'register' &&
                  (role === 'provider' ? 'تسجيل حساب مقدم مهارة' : 'إنشاء حساب في بوصلة')}
                {mode === 'forgot-password' && 'استعادة كلمة المرور'}
                {mode === 'reset-password' && 'تعيين كلمة مرور جديدة'}
              </h1>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
          >
            <ArrowRight className="h-3.5 w-3.5" />
            <span>الرئيسية</span>
          </button>
        </div>

        {(mode === 'login' || mode === 'register') && (
          <div className="rounded-lg border border-teal-200 bg-teal-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-teal-950">
            <span>تبحث عن خدمة؟ لا تحتاج إلى تسجيل دخول — اطلب خدمتك مباشرة من المحادثة.</span>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="font-bold text-teal-800 hover:underline cursor-pointer"
            >
              الانتقال للمحادثة
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {error}
          </div>
        )}

        {successMsg && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-700" />
            <span>{successMsg}</span>
          </div>
        )}

        {mode === 'login' && (
          <>
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  البريد الإلكتروني
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-sm font-medium text-slate-700">كلمة المرور</label>
                  <button
                    type="button"
                    onClick={() => onNavigate('/forgot-password')}
                    className="text-xs font-medium text-teal-700 hover:text-teal-800 cursor-pointer"
                  >
                    نسيت كلمة المرور؟
                  </button>
                </div>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جارٍ التحقق...' : 'تسجيل الدخول'}
              </button>
            </form>

            <div className="relative py-2">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-200" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-white px-3 text-slate-500">أو المتابعة باستخدام</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={submitting}
              className="w-full rounded-lg border border-slate-300 bg-white py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              الدخول بحساب Google
            </button>

            <div className="border-t border-slate-100 pt-4 text-center text-sm text-slate-600">
              ليس لديك حساب؟{' '}
              <button
                type="button"
                onClick={() => onNavigate('/register')}
                className="font-semibold text-teal-700 hover:text-teal-800 cursor-pointer"
              >
                أنشئ حساباً جديداً
              </button>
            </div>
          </>
        )}

        {mode === 'register' && (
          <>
            {showRoleSwitcher ? (
              <div className="space-y-2">
                <label className="block text-sm font-medium text-slate-700">نوع الحساب</label>
                <div className="grid grid-cols-2 gap-3 p-1 rounded-lg bg-slate-100">
                  <button
                    type="button"
                    onClick={() => setRole('seeker')}
                    className={`flex items-center justify-center gap-2 rounded-md py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                      role === 'seeker'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <User className="h-4 w-4" />
                    <span>طالب خدمة</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRole('provider')}
                    className={`flex items-center justify-center gap-2 rounded-md py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                      role === 'provider'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Briefcase className="h-4 w-4" />
                    <span>مقدم مهارة</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>التسجيل مخصص لمقدمي المهارات والخدمات</span>
                <button
                  type="button"
                  onClick={() => setShowRoleSwitcher(true)}
                  className="text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  تغيير نوع الحساب
                </button>
              </div>
            )}

            <form onSubmit={handleRegister} className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">الاسم الكامل</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="الاسم الكامل"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">البريد الإلكتروني</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">كلمة المرور (8 أحرف فأكثر)</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">رقم الهاتف (اختياري)</label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">المدينة</label>
                  <input
                    type="text"
                    required
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="مثال: المنصورة"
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
                    placeholder="مثال: حي الجامعة"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              {role === 'provider' && (
                <div className="space-y-4 border-t border-slate-200 pt-4">
                  <div className="text-sm font-semibold text-slate-900">بيانات المهارة والخبرة</div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1.5">المهنة الأساسية</label>
                      <input
                        type="text"
                        required
                        value={primaryProfession}
                        onChange={(e) => setPrimaryProfession(e.target.value)}
                        placeholder="مثال: فني تكييف"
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
                        className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none tabular-nums"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">
                      المهارات (افصل بينها بفاصلة، يمكنك إضافة المزيد لاحقاً)
                    </label>
                    <input
                      type="text"
                      required
                      value={skillsList}
                      onChange={(e) => setSkillsList(e.target.value)}
                      placeholder="صيانة تكييف، تشخيص أعطال، تركيب سبليت"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">وصف مختصر للخدمات</label>
                    <textarea
                      rows={3}
                      value={bio}
                      onChange={(e) => setBio(e.target.value)}
                      placeholder="اشرح طبيعة الخدمات التي تقدمها وجودة عملك..."
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-teal-700 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جارٍ إنشاء الحساب...' : 'إنشاء الحساب'}
              </button>
            </form>

            <div className="relative py-2">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-200" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-white px-3 text-slate-500">أو التسجيل عبر Google</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={submitting}
              className="w-full rounded-lg border border-slate-300 bg-white py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              إنشاء حساب باستخدام Google
            </button>

            <div className="border-t border-slate-100 pt-4 text-center text-sm text-slate-600">
              لديك حساب بالفعل؟{' '}
              <button
                type="button"
                onClick={() => onNavigate('/login')}
                className="font-semibold text-teal-700 hover:text-teal-800 cursor-pointer"
              >
                تسجيل الدخول
              </button>
            </div>
          </>
        )}

        {mode === 'forgot-password' && (
          <form onSubmit={handleForgotPassword} className="space-y-4">
            <p className="text-sm text-slate-600">
              أدخل بريدك الإلكتروني المسجل لاستلام طلب استعادة كلمة المرور.
            </p>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">البريد الإلكتروني</label>
              <div className="relative">
                <Mail className="h-4 w-4 text-slate-400 absolute right-3 top-3" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 pr-10 pl-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'جارٍ الإرسال...' : 'إرسال طلب الاستعادة'}
            </button>
            <div className="flex items-center justify-between text-xs pt-2">
              <button
                type="button"
                onClick={() => onNavigate('/login')}
                className="text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                العودة لتسجيل الدخول
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/reset-password')}
                className="text-teal-700 hover:text-teal-800 cursor-pointer"
              >
                لدي رمز استعادة
              </button>
            </div>
          </form>
        )}

        {mode === 'reset-password' && (
          <form onSubmit={handleResetPassword} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">رمز الاستعادة</label>
              <div className="relative">
                <KeyRound className="h-4 w-4 text-slate-400 absolute right-3 top-3" />
                <input
                  type="text"
                  required
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 pr-10 pl-3.5 py-2.5 text-sm font-mono focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">كلمة المرور الجديدة</label>
              <input
                type="password"
                required
                minLength={8}
                value={resetNewPassword}
                onChange={(e) => setResetNewPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-teal-700 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'جارٍ التحديث...' : 'حفظ كلمة المرور الجديدة'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
