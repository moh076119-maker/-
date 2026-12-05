import {
  ArrowUpLeft,
  Briefcase,
  CheckCircle2,
  Clock,
  Compass,
  RefreshCw,
  Search,
  UserPlus,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../lib/api.ts';
import type { ProfessionGroupItem, PublicProfessionProviderItem } from '../types.ts';

interface ProfessionsDirectoryPageProps {
  initialProfession?: string;
  onNavigate: (path: string) => void;
}

interface ProfessionsDirectoryResponse {
  professions: ProfessionGroupItem[];
  totalProfessions: number;
  totalProviders: number;
  totalAvailable: number;
  cities: string[];
}

function normalizeSearch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

function stripArabicDefinite(token: string): string {
  let t = normalizeSearch(token);
  if (t.startsWith('لل') && t.length >= 5) t = t.slice(2);
  if (
    t.startsWith('ال') &&
    t.length >= 5 &&
    !['الواح', 'الوان', 'المان', 'اليات'].some((ex) => t.startsWith(ex))
  ) {
    t = t.slice(2);
  }
  return t;
}

function tokenizeSearch(text: string): string[] {
  return normalizeSearch(text)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((t) => stripArabicDefinite(t))
    .filter((t) => t.length >= 2);
}

function isAutomotiveText(text: string): boolean {
  return tokenizeSearch(text).some(
    (t) =>
      t.startsWith('سيار') ||
      t.startsWith('مركب') ||
      t.startsWith('ميكانيك') ||
      t === 'شاحنه' ||
      t === 'شاحنات' ||
      t === 'دباب' ||
      t === 'دبابات'
  );
}

function canonicalSearchStem(token: string): string {
  const t = stripArabicDefinite(token);
  if (t.startsWith('كهرب')) return 'كهربا';
  if (t.startsWith('سباك')) return 'سباك';
  if (t === 'تكييف' || t === 'تبريد' || t.startsWith('مكيف')) return 'تكييف';
  if (t.startsWith('سيار') || t.startsWith('مركب')) return 'سياره';
  if (t.startsWith('ميكانيك')) return 'ميكانيك';
  if (t === 'بيت' || t === 'بيوت' || t === 'منازل' || t.startsWith('منزل')) return 'منزل';
  return t;
}

function matchesProfessionSearch(text: string, query: string): boolean {
  const queryTokens = tokenizeSearch(query);
  if (queryTokens.length === 0) return true;
  const textTokens = tokenizeSearch(text);
  if (textTokens.length === 0) return false;
  const textStems = textTokens.map(canonicalSearchStem);

  return queryTokens.every((qt) => {
    const qStem = canonicalSearchStem(qt);
    return (
      textStems.includes(qStem) ||
      textTokens.some((tt) => tt.startsWith(qt))
    );
  });
}

export function ProfessionsDirectoryPage({
  initialProfession = '',
  onNavigate,
}: ProfessionsDirectoryPageProps) {
  const [data, setData] = useState<ProfessionsDirectoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProfession, setSelectedProfession] = useState(initialProfession);
  const [selectedCity, setSelectedCity] = useState('all');
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | 'available'>('all');

  useEffect(() => {
    setSelectedProfession(initialProfession);
  }, [initialProfession]);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<ProfessionsDirectoryResponse>('/api/public/professions');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل المهن ومقدمي الخدمات');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDirectory();
  }, [loadDirectory]);

  const filteredGroups = useMemo(() => {
    if (!data) return [];
    const normQuery = normalizeSearch(searchQuery);
    const normSelectedProf = normalizeSearch(selectedProfession);
    const queryIsAutomotive = normQuery ? isAutomotiveText(normQuery) : false;

    return data.professions
      .filter((group) => {
        if (!normSelectedProf) return true;
        return normalizeSearch(group.profession) === normSelectedProf;
      })
      .map((group) => {
        const groupIsAuto = isAutomotiveText(group.profession);
        const profMatchesQuery = normQuery
          ? (queryIsAutomotive || !groupIsAuto) && matchesProfessionSearch(group.profession, normQuery)
          : false;

        const matchingProviders = group.providers.filter((prov) => {
          if (availabilityFilter === 'available' && !prov.acceptingRequests) {
            return false;
          }
          if (selectedCity !== 'all' && prov.city.trim() !== selectedCity) {
            return false;
          }
          if (!normQuery || profMatchesQuery) {
            return true;
          }

          // Direct match on provider name or location
          const identityFields = [
            prov.fullName,
            prov.city,
            prov.area,
            prov.neighborhood || '',
          ];
          if (identityFields.some((f) => normalizeSearch(f).includes(normQuery))) {
            return true;
          }

          // Match on profession/bio/skills with automotive-domain isolation
          const provIsAuto = isAutomotiveText(prov.primaryProfession);
          const tradeTexts: string[] = [];

          if (queryIsAutomotive || !provIsAuto) {
            tradeTexts.push(prov.primaryProfession);
          }
          if (prov.bio && (queryIsAutomotive || (!provIsAuto && !isAutomotiveText(prov.bio)))) {
            tradeTexts.push(prov.bio);
          }
          for (const s of prov.skills) {
            const skillFull = [s.skillName, s.serviceTitle, s.description || ''].join(' ');
            const skillIsAuto = isAutomotiveText(skillFull) || provIsAuto;
            if (queryIsAutomotive ? skillIsAuto : !skillIsAuto) {
              tradeTexts.push(skillFull);
            }
          }

          return tradeTexts.some((t) => matchesProfessionSearch(t, normQuery));
        });

        return {
          ...group,
          providers: matchingProviders,
        };
      })
      .filter((group) => group.providers.length > 0);
  }, [data, searchQuery, selectedProfession, selectedCity, availabilityFilter]);

  const visibleProvidersCount = useMemo(
    () => filteredGroups.reduce((acc, g) => acc + g.providers.length, 0),
    [filteredGroups]
  );

  const handleRequestProvider = (provider: PublicProfessionProviderItem) => {
    const mainService = provider.skills[0]?.serviceTitle || provider.primaryProfession;
    const cleanArea = provider.area.trim();
    const areaPart = cleanArea
      ? cleanArea.startsWith('حي ')
        ? ` ${cleanArea}`
        : ` حي ${cleanArea}`
      : '';
    const prefillText = `أحتاج ${mainService} في ${provider.city}${areaPart}`;
    onNavigate(`/?prefill=${encodeURIComponent(prefillText)}#service-chat`);
  };

  const handleRequestProfession = (professionName: string) => {
    const prefillText = `أحتاج ${professionName}`;
    onNavigate(`/?prefill=${encodeURIComponent(prefillText)}#service-chat`);
  };

  const resetFilters = () => {
    setSearchQuery('');
    setSelectedProfession('');
    setSelectedCity('all');
    setAvailabilityFilter('all');
  };

  return (
    <div className="bg-slate-50 text-slate-900 min-h-[calc(100vh-72px)]">
      {/* Page Header */}
      <section className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8 space-y-6">
          <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
            <div className="space-y-2.5 max-w-2xl">
              <h1 className="font-display text-3xl font-bold leading-snug text-slate-950 sm:text-4xl text-balance">
                المهن ومقدمو الخدمات
              </h1>
              <p className="text-sm leading-relaxed text-slate-600 sm:text-base">
                تصفح جميع المهن والتخصصات المسجلة في منصة بوصلة، واطّلع تحت كل مهنة على المختصين والخدمات التي يقدمونها ومدن تواجدهم.
              </p>
              {data && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs font-medium text-slate-600 tabular-nums">
                  <span>{data.totalProfessions} مهنة متخصصة</span>
                  <span aria-hidden="true">·</span>
                  <span>{data.totalProviders} مقدم خدمة مسجل</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-teal-800">{data.totalAvailable} متاح لاستقبال الطلبات</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => onNavigate('/#service-chat')}
                className="inline-flex items-center gap-2 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Compass className="h-4 w-4" />
                <span>اطلب خدمة عبر المحادثة</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/register?role=provider')}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <UserPlus className="h-4 w-4 text-teal-700" />
                <span>انضم كمقدم خدمة</span>
              </button>
            </div>
          </div>

          {/* Interactive Filters & Profession Switcher */}
          {data && data.professions.length > 0 && (
            <div className="space-y-4 pt-2 border-t border-slate-100">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                <div className="relative md:col-span-6">
                  <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ابحث باسم المهنة، الخدمة، مقدم الخدمة، أو الحي..."
                    className="w-full rounded-xl border border-slate-300 bg-white ps-10 pe-4 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div className="md:col-span-3">
                  <select
                    value={selectedCity}
                    onChange={(e) => setSelectedCity(e.target.value)}
                    aria-label="تصفية حسب المدينة"
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
                  >
                    <option value="all">جميع المدن</option>
                    {data.cities.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-3 flex items-center gap-1 rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setAvailabilityFilter('all')}
                    className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      availabilityFilter === 'all'
                        ? 'bg-white text-slate-950 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    الكل
                  </button>
                  <button
                    type="button"
                    onClick={() => setAvailabilityFilter('available')}
                    className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      availabilityFilter === 'available'
                        ? 'bg-white text-slate-950 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    المتاحون الآن
                  </button>
                </div>
              </div>

              {/* Profession Quick-Filter Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedProfession('')}
                  className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    !selectedProfession
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  جميع المهن ({data.totalProfessions})
                </button>
                {data.professions.map((group) => {
                  const isActive =
                    normalizeSearch(selectedProfession) === normalizeSearch(group.profession);
                  return (
                    <button
                      key={group.profession}
                      type="button"
                      onClick={() =>
                        setSelectedProfession(isActive ? '' : group.profession)
                      }
                      className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                        isActive
                          ? 'bg-teal-700 text-white font-semibold'
                          : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                      }`}
                    >
                      {group.profession} ({group.providersCount})
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Main Directory Content */}
      <section className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8 space-y-12">
        {loading ? (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map((idx) => (
              <div
                key={idx}
                className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 animate-pulse"
              >
                <div className="h-5 w-1/2 rounded bg-slate-200" />
                <div className="h-4 w-2/3 rounded bg-slate-100" />
                <div className="h-14 w-full rounded bg-slate-100" />
                <div className="h-9 w-full rounded bg-slate-100" />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="rounded-xl border border-rose-200 bg-white p-8 text-center space-y-4">
            <p className="text-sm font-medium text-rose-800">{error}</p>
            <button
              type="button"
              onClick={loadDirectory}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        ) : !data || data.professions.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-12 text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
              <Briefcase className="h-6 w-6" />
            </div>
            <h2 className="font-display text-xl font-bold text-slate-900">
              لا توجد مهن مسجلة حالياً
            </h2>
            <p className="mx-auto max-w-md text-sm text-slate-600">
              سيظهر هنا كل تخصص ومقدمي الخدمات التابعين له فور تسجيل مقدمي المهارات في المنصة.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('/register?role=provider')}
              className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 cursor-pointer"
            >
              <UserPlus className="h-4 w-4" />
              <span>سجّل أول مهنة في بوصلة</span>
            </button>
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">
              لا توجد نتائج مطابقة لخيارات التصفية
            </h2>
            <p className="text-sm text-slate-600">
              جرّب تغيير كلمة البحث أو اختيار مدينة أخرى لعرض المهن ومقدمي الخدمات المتاحين.
            </p>
            <button
              type="button"
              onClick={resetFilters}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              عرض جميع المهن
            </button>
          </div>
        ) : (
          <>
            {(searchQuery || selectedProfession || selectedCity !== 'all' || availabilityFilter === 'available') && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <span className="tabular-nums">
                  عرض {visibleProvidersCount} مقدم خدمة ضمن {filteredGroups.length}{' '}
                  {filteredGroups.length === 1 ? 'مهنة' : 'مهن'}
                </span>
                <button
                  type="button"
                  onClick={resetFilters}
                  className="font-semibold text-teal-800 hover:underline cursor-pointer"
                >
                  إعادة ضبط الفلاتر
                </button>
              </div>
            )}

            <div className="space-y-12">
              {filteredGroups.map((group, idx) => {
                const sectionNumber = String(idx + 1).padStart(2, '0');
                const availableInGroup = group.providers.filter((p) => p.acceptingRequests).length;

                return (
                  <div key={group.profession} className="space-y-5">
                    {/* Profession Section Header */}
                    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 pb-3.5">
                      <div className="space-y-1">
                        <div className="flex items-baseline gap-2.5">
                          <span className="font-mono text-sm font-semibold text-teal-700 tabular-nums">
                            {sectionNumber}.
                          </span>
                          <h2 className="font-display text-2xl font-bold text-slate-950">
                            {group.profession}
                          </h2>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
                          <span>{group.providers.length} مقدم خدمة</span>
                          <span aria-hidden="true">·</span>
                          <span>{availableInGroup} متاح لاستقبال الطلبات</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleRequestProfession(group.profession)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-800 hover:text-teal-950 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>اطلب خدمة {group.profession}</span>
                        <ArrowUpLeft className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Providers Grid Under This Profession */}
                    <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
                      {group.providers.map((provider) => (
                        <article
                          key={provider.providerId}
                          className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
                        >
                          <div className="space-y-3">
                            {/* Name & Explicit Availability */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="space-y-0.5 min-w-0">
                                <h3 className="font-display text-lg font-bold text-slate-950 truncate">
                                  {provider.fullName}
                                </h3>
                                <p className="text-xs font-medium text-slate-600 truncate">
                                  {provider.primaryProfession}
                                </p>
                              </div>

                              <span
                                className={`inline-flex items-center gap-1 text-xs font-semibold shrink-0 whitespace-nowrap ${
                                  provider.acceptingRequests
                                    ? 'text-emerald-700'
                                    : 'text-slate-500'
                                }`}
                              >
                                {provider.acceptingRequests ? (
                                  <>
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    <span>متاح</span>
                                  </>
                                ) : (
                                  <>
                                    <Clock className="h-3.5 w-3.5" />
                                    <span>متوقف مؤقتاً</span>
                                  </>
                                )}
                              </span>
                            </div>

                            {/* Unboxed Metadata */}
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
                              <span>خبرة {provider.yearsExperience} سنوات</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {provider.city}
                                {provider.area ? ` - ${provider.area}` : ''}
                                {provider.neighborhood ? ` (${provider.neighborhood})` : ''}
                              </span>
                            </div>

                            {provider.bio && (
                              <p className="text-sm leading-relaxed text-slate-700 line-clamp-2">
                                {provider.bio}
                              </p>
                            )}

                            {/* Skills / Services Provided */}
                            {provider.skills.length > 0 && (
                              <div className="pt-1 text-xs leading-relaxed text-slate-600">
                                <span className="font-semibold text-slate-800">الخدمات والمهارات: </span>
                                <span>
                                  {provider.skills
                                    .map((s) =>
                                      s.serviceTitle && s.serviceTitle !== s.skillName
                                        ? `${s.serviceTitle} (${s.skillName})`
                                        : s.skillName
                                    )
                                    .join(' · ')}
                                </span>
                              </div>
                            )}
                          </div>

                          <div className="border-t border-slate-100 pt-3.5">
                            <button
                              type="button"
                              onClick={() => handleRequestProvider(provider)}
                              className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                            >
                              اطلب هذه الخدمة
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
