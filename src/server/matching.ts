import crypto from 'crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  automationLogs,
  availability,
  notifications,
  profiles,
  providers,
  providerSkills,
  requestMatches,
  serviceRequests,
  skills,
  type MatchScoreBreakdown,
} from '../db/schema.ts';
import { evaluateProviderAvailability, findNextAvailableSlot } from './availability.ts';
import {
  citiesMatch,
  normalizeCityName,
  parseNearbyCitiesFromN8nBody,
  type NearbyCityCandidate,
} from './city.ts';
import { notifyProfile } from './notificationsService.ts';

export function normalizeArabic(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // remove tashkeel
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP_WORDS = new Set([
  'في',
  'من',
  'على',
  'الي',
  'عن',
  'مع',
  'احتاج',
  'اريد',
  'بغيت',
  'ابي',
  'مطلوب',
  'خدمه',
  'فني',
  'اليوم',
  'غدا',
  'بكره',
  'الساعه',
  'مساء',
  'صباحا',
  'ظهرا',
  'عصرا',
  'او',
  'و',
]);

const GENERIC_ACTION_STEMS = new Set([
  'اعمال',
  'عمل',
  'خدمات',
  'خدمه',
  'فني',
  'مهندس',
  'عامل',
  'متخصص',
  'مختص',
  'صيانه',
  'اصلاح',
  'تصليح',
  'اعطال',
  'عطل',
  'تركيب',
  'معطل',
  'معطله',
  'متعطل',
  'متعطله',
  'خربان',
  'خربانه',
  'مشكله',
  'مشاكل',
  'نزول',
  'ميداني',
  'اسرع',
  'عام',
  'عامه',
  'عادي',
  'عاديه',
  'شامل',
  'شامله',
]);

const AUTOMOTIVE_STEMS = new Set(['سياره', 'ميكانيك']);
const QUALIFIER_ONLY_STEMS = new Set(['منزل', 'عماره', 'سياره']);
const RESIDENTIAL_STEMS = new Set(['منزل', 'عماره']);

const AL_PREFIX_EXCEPTIONS = ['الواح', 'الوان', 'المان', 'اليات'];

export function canonicalizeArabicToken(rawToken: string): string {
  let t = normalizeArabic(rawToken);
  if (!t) return '';

  if (t.startsWith('لل') && t.length >= 5) {
    t = t.slice(2);
  }
  if (
    t.startsWith('ال') &&
    t.length >= 5 &&
    !AL_PREFIX_EXCEPTIONS.some((ex) => t.startsWith(ex))
  ) {
    t = t.slice(2);
  }

  if (t.startsWith('كهرب')) return 'كهربا';
  if (
    t.startsWith('سيار') ||
    t.startsWith('مركب') ||
    t === 'شاحنه' ||
    t === 'شاحنات' ||
    t === 'عربه' ||
    t === 'عربات' ||
    t === 'دباب' ||
    t === 'دبابات' ||
    t === 'موتور' ||
    t === 'اوتو' ||
    t === 'auto' ||
    t === 'car' ||
    t === 'cars' ||
    t === 'vehicle' ||
    t === 'vehicles'
  ) {
    return 'سياره';
  }
  if (t.startsWith('ميكانيك')) return 'ميكانيك';
  if (t.startsWith('سباك')) return 'سباك';
  if (t === 'تكييف' || t === 'تبريد' || t.startsWith('مكيف')) return 'تكييف';
  if (
    t === 'بيت' ||
    t === 'بيوت' ||
    t === 'منازل' ||
    t.startsWith('منزل') ||
    t === 'شقه' ||
    t === 'شقق' ||
    t.startsWith('سكني')
  ) {
    return 'منزل';
  }
  if (t === 'عماره' || t === 'عماير' || t === 'عمائر' || t === 'مبني' || t === 'مباني') {
    return 'عماره';
  }
  if (t.startsWith('تمديد') || t.startsWith('تسليك') || t.startsWith('تاسيس')) {
    return 'تمديد';
  }
  if (t.startsWith('نجار')) return 'نجار';
  if (t === 'دهان' || t === 'دهانات' || t === 'بويه' || t === 'صبغ' || t === 'صباغ') {
    return 'دهان';
  }
  if (t === 'تنظيف' || t === 'نظافه') return 'تنظيف';
  if (t === 'صيانه' || t === 'صيانته' || t === 'صيانتها') return 'صيانه';
  if (t === 'اصلاح' || t === 'تصليح') return 'اصلاح';
  if (t === 'عطل' || t === 'اعطال') return 'اعطال';
  if (t === 'متعطل' || t === 'متعطله' || t === 'معطل' || t === 'معطله') return 'معطل';
  if (t === 'خدمه' || t === 'خدمات') return 'خدمه';
  if (t === 'عمل' || t === 'اعمال') return 'اعمال';

  return t;
}

function tokenize(text: string): string[] {
  const norm = normalizeArabic(text);
  return norm
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function getStems(text: string): string[] {
  const stems = new Set<string>();
  for (const tok of tokenize(text)) {
    const stem = canonicalizeArabicToken(tok);
    if (stem.length >= 2) {
      stems.add(stem);
    }
  }
  return Array.from(stems);
}

export function hasAutomotiveContext(text: string): boolean {
  return getStems(text).some((st) => AUTOMOTIVE_STEMS.has(st));
}

interface ProviderSkillEntry {
  text: string;
  isProfession: boolean;
  isAutomotive: boolean;
}

export function evaluateProviderSkillMatch(params: {
  requestTerms: string[];
  rawDescription: string;
  primaryProfession: string;
  bio: string | null;
  skills: Array<{
    serviceTitle: string;
    description: string | null;
    skillName: string;
    aliases: string[];
  }>;
}): { score: number; matchedTerms: string[] } {
  const { requestTerms, rawDescription, primaryProfession, bio, skills: pSkills } = params;
  if (requestTerms.length === 0) return { score: 0, matchedTerms: [] };

  const requestIsAutomotive = hasAutomotiveContext([rawDescription, ...requestTerms].join(' '));
  const professionIsAutomotive = hasAutomotiveContext(primaryProfession);

  const entries: ProviderSkillEntry[] = [
    {
      text: primaryProfession,
      isProfession: true,
      isAutomotive: professionIsAutomotive,
    },
  ];

  for (const s of pSkills) {
    const headerText = [s.serviceTitle, s.skillName, ...s.aliases].join(' ');
    const fullText = [headerText, s.description || ''].join(' ');
    const explicitAuto = hasAutomotiveContext(fullText);
    const explicitResidential = getStems(fullText).some((st) => RESIDENTIAL_STEMS.has(st));
    entries.push({
      text: fullText,
      isProfession: false,
      isAutomotive: explicitAuto || (professionIsAutomotive && !explicitResidential),
    });
  }

  if (bio && bio.trim()) {
    entries.push({
      text: bio,
      isProfession: false,
      isAutomotive: professionIsAutomotive || hasAutomotiveContext(bio),
    });
  }

  const eligibleEntries = entries.filter((entry) =>
    requestIsAutomotive ? entry.isAutomotive : !entry.isAutomotive
  );

  if (eligibleEntries.length === 0) {
    return { score: 0, matchedTerms: [] };
  }

  const eligibleStems = new Set<string>();
  const professionStems = new Set<string>();
  for (const entry of eligibleEntries) {
    for (const st of getStems(entry.text)) {
      eligibleStems.add(st);
      if (entry.isProfession) {
        professionStems.add(st);
      }
    }
  }

  const matched = new Set<string>();
  let totalTermStrength = 0;
  let validTermsCount = 0;

  for (const term of requestTerms) {
    const termStems = getStems(term);
    const significantStems = termStems.filter((st) => !GENERIC_ACTION_STEMS.has(st));
    if (significantStems.length === 0) continue;

    validTermsCount += 1;

    const nonQualifierStems = significantStems.filter((st) => !QUALIFIER_ONLY_STEMS.has(st));
    const coreStems = nonQualifierStems.length > 0 ? nonQualifierStems : significantStems;

    const coreHits = coreStems.filter((st) => eligibleStems.has(st));
    if (coreHits.length === 0) {
      continue;
    }

    const totalHits = significantStems.filter((st) => eligibleStems.has(st)).length;
    const professionBonus = coreHits.some((st) => professionStems.has(st)) ? 0.15 : 0;
    const termStrength = Math.min(1.15, totalHits / significantStems.length + professionBonus);

    totalTermStrength += termStrength;
    matched.add(term);
  }

  if (matched.size === 0 || validTermsCount === 0) {
    return { score: 0, matchedTerms: [] };
  }

  const ratio = Math.min(1, totalTermStrength / validTermsCount);
  const score = Math.max(15, Math.round(ratio * 45));
  return { score, matchedTerms: Array.from(matched) };
}

function computeLocationScore(
  reqCity: string,
  reqArea: string | null | undefined,
  extractedLocation: string | null | undefined,
  provCity: string,
  provArea: string,
  provNeighborhood: string | null | undefined
): { score: number; reason: string } {
  const nReqCity = normalizeCityName(reqCity);
  const nReqArea = normalizeArabic(reqArea || '');
  const nExtLoc = normalizeCityName(extractedLocation);
  const nProvCity = normalizeCityName(provCity);
  const nProvArea = normalizeArabic(provArea || '');
  const nProvNeigh = normalizeArabic(provNeighborhood || '');

  const cityMatches =
    citiesMatch(reqCity, provCity) ||
    Boolean(nExtLoc && nProvCity && nExtLoc === nProvCity);

  const areaMatches =
    (nReqArea &&
      ((nProvArea && (nProvArea.includes(nReqArea) || nReqArea.includes(nProvArea))) ||
        (nProvNeigh && (nProvNeigh.includes(nReqArea) || nReqArea.includes(nProvNeigh))))) ||
    (nExtLoc &&
      ((nProvArea && nExtLoc.includes(nProvArea)) ||
        (nProvNeigh && nExtLoc.includes(nProvNeigh))));

  if (cityMatches && areaMatches) {
    return {
      score: 25,
      reason: `نفس المدينة والمنطقة (${provCity} - ${provArea})`,
    };
  }
  if (cityMatches) {
    return {
      score: 18,
      reason: `يتواجد في نفس المدينة (${provCity})`,
    };
  }
  return {
    score: nReqCity || nExtLoc ? 5 : 0,
    reason: `موقعه في ${provCity} - ${provArea}`,
  };
}

export interface MatchingRunResult {
  requestId: number;
  status: string;
  availableCount: number;
  unavailableCount: number;
}

export async function runMatchingForRequest(
  requestId: number,
  options?: { operationUuid?: string }
): Promise<MatchingRunResult> {
  const reqRows = await db
    .select()
    .from(serviceRequests)
    .where(eq(serviceRequests.id, requestId))
    .limit(1);

  const req = reqRows[0];
  if (!req) {
    throw new Error('SERVICE_REQUEST_NOT_FOUND');
  }

  // Step 1: Never search providers when clarification is still needed
  if (req.needsClarification) {
    return {
      requestId: req.id,
      status: 'needs_clarification',
      availableCount: 0,
      unavailableCount: 0,
    };
  }

  await db
    .update(serviceRequests)
    .set({ status: 'searching', updatedAt: new Date() })
    .where(eq(serviceRequests.id, requestId));

  // Clear previously suggested-only matches before re-evaluating
  await db
    .delete(requestMatches)
    .where(and(eq(requestMatches.requestId, requestId), eq(requestMatches.status, 'suggested')));

  // Fetch all active providers joined with their profile
  const providerRows = await db
    .select({
      provider: providers,
      profile: profiles,
    })
    .from(providers)
    .innerJoin(profiles, eq(providers.profileId, profiles.id))
    .where(and(eq(profiles.isActive, true), eq(profiles.role, 'provider')));

  const providerIds = providerRows.map((r) => r.provider.id);

  const allProviderSkills =
    providerIds.length > 0
      ? await db
          .select({
            ps: providerSkills,
            skill: skills,
          })
          .from(providerSkills)
          .innerJoin(skills, eq(providerSkills.skillId, skills.id))
          .where(inArray(providerSkills.providerId, providerIds))
      : [];

  const allAvailability =
    providerIds.length > 0
      ? await db.select().from(availability).where(inArray(availability.providerId, providerIds))
      : [];

  const confirmedBookings =
    providerIds.length > 0
      ? await db
          .select()
          .from(serviceRequests)
          .where(
            and(
              inArray(serviceRequests.confirmedProviderId, providerIds),
              eq(serviceRequests.status, 'confirmed')
            )
          )
      : [];

  const requestTerms = [
    ...(req.extractedService ? [req.extractedService] : []),
    ...(Array.isArray(req.extractedSkills) ? req.extractedSkills : []),
  ];
  if (requestTerms.length === 0) {
    requestTerms.push(...tokenize(req.rawDescription));
  }

  const targetCityNorm = normalizeCityName(req.city);
  const hasTargetCity = targetCityNorm.length > 0;

  let availableCount = 0;
  let unavailableCount = 0;

  const existingMatches = await db
    .select({ providerId: requestMatches.providerId })
    .from(requestMatches)
    .where(eq(requestMatches.requestId, requestId));
  const alreadyCountedProviders = new Set(existingMatches.map((m) => m.providerId));

  const buildCandidateMatch = (
    row: (typeof providerRows)[number],
    referenceCity: string,
    extraReason?: string
  ) => {
    const prov = row.provider;
    const prof = row.profile;
    const pSkills = allProviderSkills.filter((s) => s.ps.providerId === prov.id);
    const pAvail = allAvailability.filter((a) => a.providerId === prov.id);
    const pConfirmed = confirmedBookings.filter((b) => b.confirmedProviderId === prov.id);

    const skillEval = evaluateProviderSkillMatch({
      requestTerms,
      rawDescription: req.rawDescription,
      primaryProfession: prov.primaryProfession,
      bio: prov.bio,
      skills: pSkills.map((s) => ({
        serviceTitle: s.ps.serviceTitle,
        description: s.ps.description,
        skillName: s.skill.name,
        aliases: Array.isArray(s.skill.aliases) ? s.skill.aliases : [],
      })),
    });
    const isSkillMatch = skillEval.matchedTerms.length > 0 && skillEval.score >= 12;
    if (!isSkillMatch) {
      return null;
    }

    const expScore =
      prov.yearsExperience <= 0
        ? 2
        : Math.min(20, Math.max(4, Math.round((prov.yearsExperience / 10) * 20)));

    const locEval = computeLocationScore(
      referenceCity,
      req.area,
      req.extractedLocation,
      prov.city,
      prov.area,
      prov.neighborhood
    );

    const availEval = evaluateProviderAvailability({
      acceptingRequests: prov.acceptingRequests,
      scheduleRows: pAvail,
      confirmedRequests: pConfirmed,
      targetDate: req.requestedDate,
      targetTime: req.requestedTime,
    });

    const availScore = availEval.isAvailable ? 10 : 0;
    const totalScore = Math.min(100, skillEval.score + expScore + locEval.score + availScore);

    const nextSlot = !availEval.isAvailable
      ? findNextAvailableSlot({
          acceptingRequests: prov.acceptingRequests,
          scheduleRows: pAvail,
          confirmedRequests: pConfirmed,
          fromDate: req.requestedDate,
          fromTime: req.requestedTime,
        })
      : null;

    const matchReasons: string[] = [];
    if (skillEval.matchedTerms.length > 0) {
      matchReasons.push(`يمتلك المهارة المطلوبة (${skillEval.matchedTerms.slice(0, 3).join('، ')})`);
    } else {
      matchReasons.push(`التخصص المهني متوافق (${prov.primaryProfession})`);
    }
    matchReasons.push(`خبرة عملية ${prov.yearsExperience} سنوات`);
    matchReasons.push(extraReason || locEval.reason);
    if (availEval.isAvailable) {
      matchReasons.push(
        req.requestedDate && req.requestedTime
          ? 'متاح في الوقت والتاريخ المحدد'
          : 'متاح لاستقبال الطلبات حسب جدوله'
      );
    }

    return {
      providerId: prov.id,
      profileId: prof.id,
      fullName: prof.fullName,
      matchScore: totalScore,
      isAvailable: availEval.isAvailable,
      unavailabilityReason: availEval.reason,
      nextAvailableDate: nextSlot?.date || null,
      nextAvailableTime: nextSlot?.startTime || null,
      nextAvailableEndTime: nextSlot?.endTime || null,
      matchReasons,
      scoreBreakdown: {
        skill: skillEval.score,
        experience: expScore,
        location: locEval.score,
        availability: availScore,
      },
    };
  };

  type CandidateMatch = NonNullable<ReturnType<typeof buildCandidateMatch>>;
  const candidateMatches: CandidateMatch[] = [];

  // Step 2: Search for providers matching service or required_skills in customer's city
  for (const row of providerRows) {
    if (hasTargetCity && !citiesMatch(req.city, row.provider.city)) {
      continue;
    }
    const candidate = buildCandidateMatch(row, req.city);
    if (!candidate) continue;
    if (candidate.isAvailable) availableCount += 1;
    else unavailableCount += 1;
    candidateMatches.push(candidate);
  }

  candidateMatches.sort((a, b) => {
    if (a.isAvailable !== b.isAvailable) return a.isAvailable ? -1 : 1;
    return b.matchScore - a.matchScore;
  });

  // Step 3: If providers were found in customer's city, keep existing behavior
  if (candidateMatches.length > 0) {
    for (const m of candidateMatches) {
      await db
        .insert(requestMatches)
        .values({
          requestId: req.id,
          providerId: m.providerId,
          matchScore: m.matchScore,
          isAvailable: m.isAvailable,
          unavailabilityReason: m.unavailabilityReason,
          nextAvailableDate: m.nextAvailableDate,
          nextAvailableTime: m.nextAvailableTime,
          nextAvailableEndTime: m.nextAvailableEndTime,
          matchReasons: m.matchReasons,
          scoreBreakdown: m.scoreBreakdown,
          status: 'suggested',
        })
        .onConflictDoUpdate({
          target: [requestMatches.requestId, requestMatches.providerId],
          set: {
            matchScore: m.matchScore,
            isAvailable: m.isAvailable,
            unavailabilityReason: m.unavailabilityReason,
            nextAvailableDate: m.nextAvailableDate,
            nextAvailableTime: m.nextAvailableTime,
            nextAvailableEndTime: m.nextAvailableEndTime,
            matchReasons: m.matchReasons,
            scoreBreakdown: m.scoreBreakdown,
          },
        });

      if (!alreadyCountedProviders.has(m.providerId)) {
        await db
          .update(providers)
          .set({
            matchAppearancesCount: sql`${providers.matchAppearancesCount} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(providers.id, m.providerId));

        if (m.isAvailable) {
          const whenText =
            req.requestedDate && req.requestedTime
              ? ` بتاريخ ${req.requestedDate} الساعة ${req.requestedTime}`
              : '';
          await notifyProfile({
            profileId: m.profileId,
            title: 'إشعار طلب خدمة جديدة',
            message: `طلب خدمة جديد "${req.extractedService || req.rawDescription.slice(0, 60)}" في ${req.city}${whenText}.`,
            type: 'match',
            relatedRequestId: req.id,
            refreshOpportunities: true,
          });
        }
      }
    }

    const nextStatus = availableCount > 0 ? 'matched' : 'no_available_provider';

    await db
      .update(serviceRequests)
      .set({ status: nextStatus, errorMessage: null, updatedAt: new Date() })
      .where(eq(serviceRequests.id, req.id));

    if (req.seekerProfileId) {
      await notifyProfile({
        profileId: req.seekerProfileId,
        title:
          availableCount > 0
            ? 'تم العثور على مقدمي خدمات متاحين'
            : 'نتائج المطابقة ومواعيد التوفر القادمة',
        message:
          availableCount > 0
            ? `تم ترشيح ${availableCount} مقدم خدمة متاح لطلبك "${req.extractedService || ''}".`
            : `لم يتوفر مقدم خدمة في الوقت المحدد، ولكن يوجد ${unavailableCount} مقدم خدمة مناسب مع عرض أقرب مواعيد توفرهم.`,
        type: availableCount > 0 ? 'match' : 'info',
        relatedRequestId: req.id,
      });
    }

    const opUuid = options?.operationUuid || crypto.randomUUID();
    await db
      .insert(automationLogs)
      .values({
        operationUuid: opUuid,
        requestId: req.id,
        source: 'matching_engine',
        eventType: 'match_completed',
        status: 'success',
        payload: { requestUuid: req.requestUuid, terms: requestTerms },
        responseSummary: {
          status: nextStatus,
          availableCount,
          unavailableCount,
        },
      })
      .onConflictDoNothing();

    return {
      requestId: req.id,
      status: nextStatus,
      availableCount,
      unavailableCount,
    };
  }

  // No matching provider in customer's city
  await db
    .update(serviceRequests)
    .set({ status: 'no_suitable_provider', errorMessage: null, updatedAt: new Date() })
    .where(eq(serviceRequests.id, req.id));

  // If called outside n8n (e.g., Gemini fallback with no nearby_cities), notify seeker immediately
  if (req.seekerProfileId && req.analysisSource !== 'n8n') {
    const serviceLabel = req.extractedService || 'المطلوبة';
    const cityLabel = hasTargetCity ? req.city : 'مدينتك';
    await notifyProfile({
      profileId: req.seekerProfileId,
      title: 'نتيجة البحث عن مقدم خدمة',
      message: `لا يوجد حالياً مقدّم خدمة "${serviceLabel}" في ${cityLabel} أو المدن القريبة منها. سنبلغك عند توفر مقدّم.`,
      type: 'info',
      relatedRequestId: req.id,
    });
  }

  const opUuid = options?.operationUuid || crypto.randomUUID();
  await db
    .insert(automationLogs)
    .values({
      operationUuid: opUuid,
      requestId: req.id,
      source: 'matching_engine',
      eventType: 'match_completed',
      status: 'success',
      payload: { requestUuid: req.requestUuid, terms: requestTerms },
      responseSummary: {
        status: 'no_suitable_provider',
        availableCount: 0,
        unavailableCount: 0,
      },
    })
    .onConflictDoNothing();

  return {
    requestId: req.id,
    status: 'no_suitable_provider',
    availableCount: 0,
    unavailableCount: 0,
  };
}

/**
 * Step 4 & Step 5:
 * Runs after n8n response is saved in automation_logs (without touching src/server/n8n.ts).
 * When no provider was found in the customer's city, traverses nearby_cities in order,
 * stops at the first city with a matching available provider, and stores a pending nearby suggestion.
 */
export async function resolveNearbyCityMatching(requestId: number): Promise<MatchingRunResult> {
  const reqRows = await db
    .select()
    .from(serviceRequests)
    .where(eq(serviceRequests.id, requestId))
    .limit(1);

  const req = reqRows[0];
  if (!req) {
    throw new Error('SERVICE_REQUEST_NOT_FOUND');
  }

  if (req.needsClarification || req.status !== 'no_suitable_provider') {
    return {
      requestId: req.id,
      status: req.status,
      availableCount: 0,
      unavailableCount: 0,
    };
  }

  const dispatchLogs = await db
    .select()
    .from(automationLogs)
    .where(
      and(
        eq(automationLogs.requestId, req.id),
        eq(automationLogs.source, 'n8n'),
        eq(automationLogs.eventType, 'dispatch_webhook')
      )
    )
    .orderBy(desc(automationLogs.createdAt))
    .limit(1);

  const rawBody = (dispatchLogs[0]?.responseSummary as { body?: unknown } | null)?.body;
  const nearbyCities: NearbyCityCandidate[] = parseNearbyCitiesFromN8nBody(rawBody);

  const requestTerms = [
    ...(req.extractedService ? [req.extractedService] : []),
    ...(Array.isArray(req.extractedSkills) ? req.extractedSkills : []),
  ];
  if (requestTerms.length === 0) {
    requestTerms.push(...tokenize(req.rawDescription));
  }

  const serviceLabel = req.extractedService || 'المطلوبة';
  const customerCityLabel = normalizeCityName(req.city) ? req.city : 'مدينتك';

  if (nearbyCities.length > 0) {
    const providerRows = await db
      .select({
        provider: providers,
        profile: profiles,
      })
      .from(providers)
      .innerJoin(profiles, eq(providers.profileId, profiles.id))
      .where(and(eq(profiles.isActive, true), eq(profiles.role, 'provider')));

    const providerIds = providerRows.map((r) => r.provider.id);

    const allProviderSkills =
      providerIds.length > 0
        ? await db
            .select({ ps: providerSkills, skill: skills })
            .from(providerSkills)
            .innerJoin(skills, eq(providerSkills.skillId, skills.id))
            .where(inArray(providerSkills.providerId, providerIds))
        : [];

    const allAvailability =
      providerIds.length > 0
        ? await db.select().from(availability).where(inArray(availability.providerId, providerIds))
        : [];

    const confirmedBookings =
      providerIds.length > 0
        ? await db
            .select()
            .from(serviceRequests)
            .where(
              and(
                inArray(serviceRequests.confirmedProviderId, providerIds),
                eq(serviceRequests.status, 'confirmed')
              )
            )
        : [];

    for (const nearby of nearbyCities) {
      if (citiesMatch(nearby.city, req.city)) {
        continue;
      }

      const cityCandidates: Array<{
        providerId: number;
        profileId: number;
        fullName: string;
        matchScore: number;
        isAvailable: boolean;
        unavailabilityReason: string | null;
        nextAvailableDate: string | null;
        nextAvailableTime: string | null;
        nextAvailableEndTime: string | null;
        matchReasons: string[];
        scoreBreakdown: MatchScoreBreakdown;
      }> = [];

      for (const row of providerRows) {
        if (!citiesMatch(nearby.city, row.provider.city)) {
          continue;
        }

        const prov = row.provider;
        const prof = row.profile;
        const pSkills = allProviderSkills.filter((s) => s.ps.providerId === prov.id);
        const pAvail = allAvailability.filter((a) => a.providerId === prov.id);
        const pConfirmed = confirmedBookings.filter((b) => b.confirmedProviderId === prov.id);

        const skillEval = evaluateProviderSkillMatch({
          requestTerms,
          rawDescription: req.rawDescription,
          primaryProfession: prov.primaryProfession,
          bio: prov.bio,
          skills: pSkills.map((s) => ({
            serviceTitle: s.ps.serviceTitle,
            description: s.ps.description,
            skillName: s.skill.name,
            aliases: Array.isArray(s.skill.aliases) ? s.skill.aliases : [],
          })),
        });
        const isSkillMatch = skillEval.matchedTerms.length > 0 && skillEval.score >= 12;
        if (!isSkillMatch) {
          continue;
        }

        const availEval = evaluateProviderAvailability({
          acceptingRequests: prov.acceptingRequests,
          scheduleRows: pAvail,
          confirmedRequests: pConfirmed,
          targetDate: req.requestedDate,
          targetTime: req.requestedTime,
        });

        if (!availEval.isAvailable) {
          continue;
        }

        const expScore =
          prov.yearsExperience <= 0
            ? 2
            : Math.min(20, Math.max(4, Math.round((prov.yearsExperience / 10) * 20)));

        const locEval = computeLocationScore(
          nearby.city,
          null,
          null,
          prov.city,
          prov.area,
          prov.neighborhood
        );

        const totalScore = Math.min(100, skillEval.score + expScore + locEval.score + 10);

        const distanceText = Number.isInteger(nearby.distance_km)
          ? String(nearby.distance_km)
          : String(Number(nearby.distance_km.toFixed(1)));

        const matchReasons: string[] = [];
        if (skillEval.matchedTerms.length > 0) {
          matchReasons.push(`يمتلك المهارة المطلوبة (${skillEval.matchedTerms.slice(0, 3).join('، ')})`);
        } else {
          matchReasons.push(`التخصص المهني متوافق (${prov.primaryProfession})`);
        }
        matchReasons.push(`خبرة عملية ${prov.yearsExperience} سنوات`);
        matchReasons.push(`يتواجد في ${prov.city} (على بعد ${distanceText} كم تقريباً)`);

        cityCandidates.push({
          providerId: prov.id,
          profileId: prof.id,
          fullName: prof.fullName,
          matchScore: totalScore,
          isAvailable: true,
          unavailabilityReason: null,
          nextAvailableDate: null,
          nextAvailableTime: null,
          nextAvailableEndTime: null,
          matchReasons,
          scoreBreakdown: {
            skill: skillEval.score,
            experience: expScore,
            location: locEval.score,
            availability: 10,
          },
        });
      }

      if (cityCandidates.length > 0) {
        cityCandidates.sort((a, b) => b.matchScore - a.matchScore);
        const best = cityCandidates[0]!;

        await db
          .insert(requestMatches)
          .values({
            requestId: req.id,
            providerId: best.providerId,
            matchScore: best.matchScore,
            isAvailable: true,
            unavailabilityReason: null,
            nextAvailableDate: null,
            nextAvailableTime: null,
            nextAvailableEndTime: null,
            matchReasons: best.matchReasons,
            scoreBreakdown: best.scoreBreakdown,
            status: 'suggested',
          })
          .onConflictDoUpdate({
            target: [requestMatches.requestId, requestMatches.providerId],
            set: {
              matchScore: best.matchScore,
              isAvailable: true,
              unavailabilityReason: null,
              matchReasons: best.matchReasons,
              scoreBreakdown: best.scoreBreakdown,
              status: 'suggested',
            },
          });

        await db
          .update(serviceRequests)
          .set({ status: 'nearby_city_suggested', errorMessage: null, updatedAt: new Date() })
          .where(eq(serviceRequests.id, req.id));

        await db.insert(automationLogs).values({
          operationUuid: crypto.randomUUID(),
          requestId: req.id,
          source: 'matching_engine',
          eventType: 'nearby_city_suggestion',
          status: 'success',
          responseSummary: {
            nearbyCity: nearby.city,
            distanceKm: nearby.distance_km,
            providerId: best.providerId,
            serviceName: serviceLabel,
            customerCity: customerCityLabel,
          },
        });

        return {
          requestId: req.id,
          status: 'nearby_city_suggested',
          availableCount: 1,
          unavailableCount: 0,
        };
      }
    }
  }

  // Step 5: Neither customer city nor any nearby city has a matching provider
  if (req.seekerProfileId) {
    await notifyProfile({
      profileId: req.seekerProfileId,
      title: 'نتيجة البحث عن مقدم خدمة',
      message: `لا يوجد حالياً مقدّم خدمة "${serviceLabel}" في ${customerCityLabel} أو المدن القريبة منها. سنبلغك عند توفر مقدّم.`,
      type: 'info',
      relatedRequestId: req.id,
    });
  }

  return {
    requestId: req.id,
    status: 'no_suitable_provider',
    availableCount: 0,
    unavailableCount: 0,
  };
}

