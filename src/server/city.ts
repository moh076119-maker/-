import { z } from 'zod';

/**
 * Normalizes Arabic city names before any comparison:
 * - removes Arabic diacritics
 * - unifies Alef forms (أ إ آ -> ا)
 * - unifies Ta Marbuta (ة -> ه)
 * - unifies Alef Maksura / Ya (ى -> ي)
 * - strips standalone word "مدينة" / "مدينه"
 * - trims and collapses extra whitespace
 */
export function normalizeCityName(value: string | null | undefined): string {
  if (!value) return '';
  const trimmed = String(value).trim();
  if (!trimmed || trimmed === 'غير محدد') return '';

  return trimmed
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/(^|\s)مدين[هة](?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function citiesMatch(
  cityA: string | null | undefined,
  cityB: string | null | undefined
): boolean {
  const normA = normalizeCityName(cityA);
  const normB = normalizeCityName(cityB);
  if (!normA || !normB) return false;
  return normA === normB;
}

export const MAX_NEARBY_DISTANCE_KM = 100;

export function normalizeGovernorateName(value: string | null | undefined): string {
  if (!value) return '';
  return normalizeCityName(value)
    .replace(/(^|\s)محافظ[هة](?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function governoratesMatch(
  govA: string | null | undefined,
  govB: string | null | undefined
): boolean {
  const a = normalizeGovernorateName(govA);
  const b = normalizeGovernorateName(govB);
  if (!a || !b) return false;
  return a === b;
}

export interface NearbyCityCandidate {
  city: string;
  governorate?: string | null;
  distance_km: number;
}

export const nearbyCityItemSchema = z
  .object({
    city: z.string(),
    governorate: z.string().nullish(),
    distance_km: z.union([z.number(), z.string()]).transform((v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : Number.POSITIVE_INFINITY;
    }),
  })
  .passthrough();

export const n8nExtraResponseSchema = z
  .object({
    service: z.string().nullish(),
    required_skills: z.array(z.string()).nullish(),
    city: z.string().nullish(),
    governorate: z.string().nullish(),
    needs_clarification: z.boolean().nullish(),
    clarification_question: z.string().nullish(),
    nearby_cities: z.array(nearbyCityItemSchema).nullish(),
  })
  .passthrough();

export function parseNearbyCitiesFromN8nBody(
  rawBody: unknown,
  maxDistanceKm: number = MAX_NEARBY_DISTANCE_KM
): NearbyCityCandidate[] {
  if (!rawBody || typeof rawBody !== 'object') return [];
  const parsed = n8nExtraResponseSchema.safeParse(rawBody);
  if (!parsed.success || !Array.isArray(parsed.data.nearby_cities)) {
    return [];
  }

  const rootGov = parsed.data.governorate;

  return parsed.data.nearby_cities
    .filter((item) => {
      if (normalizeCityName(item.city).length === 0) return false;
      if (!Number.isFinite(item.distance_km) || item.distance_km < 0 || item.distance_km > maxDistanceKm) {
        return false;
      }
      if (normalizeGovernorateName(rootGov) && normalizeGovernorateName(item.governorate)) {
        return governoratesMatch(rootGov, item.governorate);
      }
      return true;
    })
    .map((item) => ({
      city: item.city.trim(),
      governorate: item.governorate ?? null,
      distance_km: item.distance_km,
    }))
    .sort((a, b) => a.distance_km - b.distance_km);
}
