import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  automationLogs,
  availability,
  complaintMessages,
  complaints,
  integrationSettings,
  notifications,
  passwordResetTokens,
  profiles,
  providers,
  providerSkills,
  requestMatches,
  serviceRequests,
  skills,
  staffChatMessages,
  staffMembers,
  staffNotifications,
} from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  recordAuditLog,
  requirePermission,
  requireStaffAuth,
  type StaffAuthenticatedRequest,
} from './adminAuth.ts';
import {
  type AuthenticatedRequest,
  clearSessionCookie,
  hashPassword,
  hashToken,
  parseCookies,
  requireAuth,
  requireN8nSecret,
  requireRole,
  resolveGuestId,
  resolveOptionalAuth,
  SESSION_COOKIE_NAME,
  setGuestCookie,
  setSessionCookie,
  signGuestId,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './auth.ts';
import { evaluateProviderAvailability, findNextAvailableSlot, isValidIsoDate } from './availability.ts';
import { standardizeSkillAliasesWithGemini } from './gemini.ts';
import { hasAutomotiveContext, normalizeArabic, runMatchingForRequest } from './matching.ts';
import {
  applyN8nAnalysisResult,
  getIntegrationConfig,
  validateExternalWebhookUrl,
} from './n8n.ts';
import { notifyAllActiveStaff, notifyProfile } from './notificationsService.ts';
import { getPermissionsForRole, isAdminRole } from './permissions.ts';
import { processServiceRequestPipeline } from './pipeline.ts';
import {
  getVapidPublicKey,
  isValidPushEndpoint,
  parsePushSubscriptionInput,
  removeProfilePushSubscription,
  removeStaffPushSubscription,
  sendPushToProfile,
  upsertProfilePushSubscription,
  upsertStaffPushSubscription,
} from './webPushService.ts';
import {
  broadcastComplaintCreatedToStaff,
  broadcastComplaintMessage,
  broadcastComplaintStatus,
  broadcastStaffChatMessage,
  broadcastUserNotification,
  getOnlineStaffIds,
} from './wsHub.ts';

function sanitizeProfile(profile: typeof profiles.$inferSelect) {
  return {
    id: profile.id,
    uid: profile.uid,
    email: profile.email,
    fullName: profile.fullName,
    role: profile.role,
    city: profile.city,
    area: profile.area,
    phone: profile.phone,
    isActive: profile.isActive,
    authProvider: profile.authProvider,
    createdAt: profile.createdAt,
  };
}

async function upsertSkill(name: string, category?: string): Promise<typeof skills.$inferSelect> {
  const cleanName = name.trim();
  const existing = await db
    .select()
    .from(skills)
    .where(eq(skills.name, cleanName))
    .limit(1);

  if (existing[0]) return existing[0];

  const aliases = category
    ? await standardizeSkillAliasesWithGemini(cleanName, category)
    : [];

  const inserted = await db
    .insert(skills)
    .values({
      name: cleanName,
      category: category || null,
      aliases,
    })
    .onConflictDoUpdate({
      target: skills.name,
      set: { category: category || null },
    })
    .returning();

  return inserted[0]!;
}

async function attachMatchesToRequests(
  reqList: Array<typeof serviceRequests.$inferSelect>
) {
  if (reqList.length === 0) return [];
  const reqIds = reqList.map((r) => r.id);

  const matchRows = await db
    .select({
      match: requestMatches,
      provider: providers,
      profile: profiles,
    })
    .from(requestMatches)
    .innerJoin(providers, eq(requestMatches.providerId, providers.id))
    .innerJoin(profiles, eq(providers.profileId, profiles.id))
    .where(inArray(requestMatches.requestId, reqIds))
    .orderBy(desc(requestMatches.isAvailable), desc(requestMatches.matchScore));

  const grouped = new Map<number, Array<{
    id: number;
    providerId: number;
    providerName: string;
    primaryProfession: string;
    yearsExperience: number;
    city: string;
    area: string;
    bio: string | null;
    matchScore: number;
    isAvailable: boolean;
    unavailabilityReason: string | null;
    nextAvailableDate: string | null;
    nextAvailableTime: string | null;
    nextAvailableEndTime: string | null;
    matchReasons: string[];
    scoreBreakdown: unknown;
    status: string;
  }>>();

  for (const row of matchRows) {
    const reqId = row.match.requestId;
    const list = grouped.get(reqId) || [];
    list.push({
      id: row.match.id,
      providerId: row.provider.id,
      providerName: row.profile.fullName,
      primaryProfession: row.provider.primaryProfession,
      yearsExperience: row.provider.yearsExperience,
      city: row.provider.city,
      area: row.provider.area,
      bio: row.provider.bio,
      matchScore: row.match.matchScore,
      isAvailable: row.match.isAvailable,
      unavailabilityReason: row.match.unavailabilityReason,
      nextAvailableDate: row.match.nextAvailableDate,
      nextAvailableTime: row.match.nextAvailableTime,
      nextAvailableEndTime: row.match.nextAvailableEndTime,
      matchReasons: row.match.matchReasons,
      scoreBreakdown: row.match.scoreBreakdown,
      status: row.match.status,
    });
    grouped.set(reqId, list);
  }

  const nearbyLogs = await db
    .select({
      requestId: automationLogs.requestId,
      eventType: automationLogs.eventType,
      responseSummary: automationLogs.responseSummary,
    })
    .from(automationLogs)
    .where(
      and(
        inArray(automationLogs.requestId, reqIds),
        inArray(automationLogs.eventType, ['nearby_city_suggestion', 'nearby_city_decision'])
      )
    )
    .orderBy(desc(automationLogs.createdAt));

  const latestNearbySuggestion = new Map<
    number,
    { nearbyCity: string; distanceKm: number; providerId: number; serviceName: string }
  >();
  const latestNearbyDecision = new Map<number, 'accepted' | 'rejected'>();

  for (const nl of nearbyLogs) {
    if (!nl.requestId) continue;
    const summary = (nl.responseSummary || {}) as Record<string, unknown>;
    if (nl.eventType === 'nearby_city_decision' && !latestNearbyDecision.has(nl.requestId)) {
      const dec = summary.decision;
      if (dec === 'accepted' || dec === 'rejected') {
        latestNearbyDecision.set(nl.requestId, dec);
      }
    } else if (
      nl.eventType === 'nearby_city_suggestion' &&
      !latestNearbySuggestion.has(nl.requestId)
    ) {
      const nearbyCity = String(summary.nearbyCity || '').trim();
      const providerId = Number(summary.providerId);
      const distanceKm = Number(summary.distanceKm) || 0;
      const serviceName = String(summary.serviceName || '').trim();
      if (nearbyCity && Number.isInteger(providerId)) {
        latestNearbySuggestion.set(nl.requestId, {
          nearbyCity,
          distanceKm,
          providerId,
          serviceName,
        });
      }
    }
  }

  return reqList.map((req) => {
    const formattedMatches = grouped.get(req.id) || [];
    const suggestionMeta = latestNearbySuggestion.get(req.id);
    const decision = latestNearbyDecision.get(req.id) || null;
    const matchedProv = suggestionMeta
      ? formattedMatches.find((m) => m.providerId === suggestionMeta.providerId) || null
      : null;

    const nearbySuggestion =
      req.status === 'nearby_city_suggested' && suggestionMeta && matchedProv
        ? {
            city: suggestionMeta.nearbyCity,
            distanceKm: suggestionMeta.distanceKm,
            service: suggestionMeta.serviceName || req.extractedService || 'المطلوبة',
            providerId: matchedProv.providerId,
            providerName: matchedProv.providerName,
            primaryProfession: matchedProv.primaryProfession,
          }
        : null;

    return {
      ...req,
      availableMatches: formattedMatches.filter((m) => m.isAvailable),
      unavailableMatches: formattedMatches.filter((m) => !m.isAvailable),
      nearbySuggestion,
      nearbyDecision: decision,
    };
  });
}

async function getFormattedRequestWithMatches(requestId: number) {
  const reqRows = await db
    .select()
    .from(serviceRequests)
    .where(eq(serviceRequests.id, requestId))
    .limit(1);

  const req = reqRows[0];
  if (!req) return null;

  const [formatted] = await attachMatchesToRequests([req]);
  return formatted || null;
}

export function registerApiRoutes(app: Express): void {
  // Health check
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'bawsala' });
  });

  // ==================== AUTH ROUTES ====================

  app.get('/api/auth/me', async (req: Request, res: Response) => {
    try {
      const resolved = await resolveOptionalAuth(req);
      if (!resolved) {
        res.json({ authenticated: false, profile: null, provider: null });
        return;
      }
      const { profile } = resolved;
      let providerRecord = null;
      if (profile.role === 'provider') {
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.profileId, profile.id))
          .limit(1);
        providerRecord = provRows[0] || null;
      }
      res.json({
        authenticated: true,
        profile: sanitizeProfile(profile),
        provider: providerRecord,
      });
    } catch (err) {
      console.error('GET /api/auth/me error:', err);
      res.status(500).json({ error: 'تعذر تحميل بيانات الحساب' });
    }
  });

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    try {
      const {
        role,
        fullName,
        email,
        password,
        city,
        area,
        phone,
        primaryProfession,
        yearsExperience,
        skillsList,
        bio,
      } = req.body as Record<string, unknown>;

      if (role !== 'seeker' && role !== 'provider') {
        res.status(403).json({ error: 'نوع الحساب غير مسموح به عبر التسجيل العام' });
        return;
      }

      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanName = String(fullName || '').trim();
      const cleanPassword = String(password || '');
      const cleanCity = String(city || '').trim();
      const cleanArea = String(area || '').trim();

      if (!cleanName || cleanName.length < 2) {
        res.status(400).json({ error: 'يرجى إدخال الاسم الكامل' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'صيغة البريد الإلكتروني غير صحيحة' });
        return;
      }
      if (cleanPassword.length < 8) {
        res.status(400).json({ error: 'كلمة المرور يجب أن تكون 8 أحرف على الأقل' });
        return;
      }
      if (!cleanCity || !cleanArea) {
        res.status(400).json({ error: 'يرجى تحديد المدينة والمنطقة' });
        return;
      }

      if (role === 'provider') {
        const cleanProf = String(primaryProfession || '').trim();
        if (!cleanProf) {
          res.status(400).json({ error: 'يرجى تحديد المهنة الأساسية لمقدم المهارة' });
          return;
        }
      }

      const existing = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.email, cleanEmail))
        .limit(1);

      if (existing[0]) {
        res.status(409).json({ error: 'البريد الإلكتروني مسجل مسبقاً' });
        return;
      }

      const uid = `local_${crypto.randomUUID()}`;
      const passwordHash = hashPassword(cleanPassword);

      const createdProfile = await db.transaction(async (tx) => {
        const [insertedProfile] = await tx
          .insert(profiles)
          .values({
            uid,
            email: cleanEmail,
            passwordHash,
            fullName: cleanName,
            role,
            city: cleanCity,
            area: cleanArea,
            phone: phone ? String(phone).trim() : null,
            isActive: true,
            authProvider: 'password',
          })
          .returning();

        if (role === 'provider') {
          const cleanProf = String(primaryProfession || '').trim();
          const expNum = Math.max(0, Math.min(60, Number(yearsExperience) || 0));
          const [insertedProvider] = await tx
            .insert(providers)
            .values({
              profileId: insertedProfile!.id,
              primaryProfession: cleanProf,
              bio: bio ? String(bio).trim() : '',
              yearsExperience: expNum,
              city: cleanCity,
              area: cleanArea,
              acceptingRequests: true,
            })
            .returning();

          const rawSkills: string[] = Array.isArray(skillsList)
            ? skillsList.map((s) => String(s).trim()).filter(Boolean)
            : String(skillsList || '')
                .split(/[،,\n]/)
                .map((s) => s.trim())
                .filter(Boolean);

          const uniqueSkills = Array.from(new Set(rawSkills));
          for (const skillName of uniqueSkills) {
            const existingSkill = await tx
              .select()
              .from(skills)
              .where(eq(skills.name, skillName))
              .limit(1);
            let skillId = existingSkill[0]?.id;
            if (!skillId) {
              const [newSkill] = await tx
                .insert(skills)
                .values({ name: skillName, category: cleanProf, aliases: [] })
                .returning();
              skillId = newSkill!.id;
            }
            await tx
              .insert(providerSkills)
              .values({
                providerId: insertedProvider!.id,
                skillId,
                serviceTitle: skillName,
                description: bio ? String(bio).trim() : null,
                yearsExperience: expNum,
              })
              .onConflictDoNothing();
          }
        }

        return insertedProfile!;
      });

      const token = signSessionToken(createdProfile.uid, createdProfile.role);
      setSessionCookie(req, res, token);
      res.status(201).json({
        profile: sanitizeProfile(createdProfile),
        token,
      });
    } catch (err) {
      console.error('Register error:', err);
      res.status(500).json({ error: 'حدث خطأ أثناء إنشاء الحساب' });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      const cleanEmail = String(email || '').trim().toLowerCase();
      const rawPassword = String(password || '');

      if (!cleanEmail || !rawPassword) {
        res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور' });
        return;
      }

      const found = await db
        .select()
        .from(profiles)
        .where(eq(profiles.email, cleanEmail))
        .limit(1);

      const profile = found[0];
      if (!profile || !profile.passwordHash || !verifyPassword(rawPassword, profile.passwordHash)) {
        res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
        return;
      }

      if (!profile.isActive) {
        res.status(403).json({ error: 'هذا الحساب موقوف مؤقتاً من قبل إدارة المنصة' });
        return;
      }

      const token = signSessionToken(profile.uid, profile.role);
      setSessionCookie(req, res, token);
      res.json({
        profile: sanitizeProfile(profile),
        token,
      });
    } catch (err) {
      console.error('Login error:', err);
      res.status(500).json({ error: 'تعذر إتمام تسجيل الدخول' });
    }
  });

  app.post('/api/auth/firebase', async (req: Request, res: Response) => {
    try {
      const {
        idToken,
        onboarding,
      } = req.body as {
        idToken?: string;
        onboarding?: {
          role: 'seeker' | 'provider';
          fullName?: string;
          city: string;
          area: string;
          phone?: string;
          primaryProfession?: string;
          yearsExperience?: number;
          skillsList?: string[] | string;
          bio?: string;
        };
      };

      if (!idToken) {
        res.status(400).json({ error: 'رمز التحقق مفقود' });
        return;
      }

      const decoded = await adminAuth.verifyIdToken(idToken);
      const email = (decoded.email || '').toLowerCase();
      if (!email) {
        res.status(400).json({ error: 'الحساب لا يحتوي على بريد إلكتروني موثق' });
        return;
      }

      let existing = await db
        .select()
        .from(profiles)
        .where(eq(profiles.uid, decoded.uid))
        .limit(1);

      if (!existing[0] && decoded.email_verified === true) {
        existing = await db
          .select()
          .from(profiles)
          .where(eq(profiles.email, email))
          .limit(1);
      }

      if (existing[0]) {
        if (!existing[0].isActive) {
          res.status(403).json({ error: 'هذا الحساب موقوف مؤقتاً من قبل إدارة المنصة' });
          return;
        }
        // Sync uid if matched by email
        if (existing[0].uid !== decoded.uid) {
          await db
            .update(profiles)
            .set({ uid: decoded.uid, updatedAt: new Date() })
            .where(eq(profiles.id, existing[0].id));
        }
        const effectiveUid = decoded.uid || existing[0].uid;
        const sessionToken = signSessionToken(effectiveUid, existing[0].role);
        setSessionCookie(req, res, sessionToken);
        res.json({
          needsOnboarding: false,
          profile: sanitizeProfile({ ...existing[0], uid: effectiveUid }),
          token: sessionToken,
        });
        return;
      }

      if (!onboarding) {
        res.json({
          needsOnboarding: true,
          suggestedName: decoded.name || '',
          email,
        });
        return;
      }

      if (onboarding.role !== 'seeker' && onboarding.role !== 'provider') {
        res.status(403).json({ error: 'نوع الحساب غير مصرح به' });
        return;
      }

      const cleanCity = String(onboarding.city || '').trim();
      const cleanArea = String(onboarding.area || '').trim();
      const cleanName = String(onboarding.fullName || decoded.name || '').trim();
      if (!cleanName || !cleanCity || !cleanArea) {
        res.status(400).json({ error: 'يرجى إكمال الاسم والمدينة والمنطقة' });
        return;
      }

      const created = await db.transaction(async (tx) => {
        const [insertedProfile] = await tx
          .insert(profiles)
          .values({
            uid: decoded.uid,
            email,
            passwordHash: null,
            fullName: cleanName,
            role: onboarding.role,
            city: cleanCity,
            area: cleanArea,
            phone: onboarding.phone ? String(onboarding.phone).trim() : null,
            isActive: true,
            authProvider: 'google',
          })
          .returning();

        if (onboarding.role === 'provider') {
          const cleanProf = String(onboarding.primaryProfession || '').trim();
          if (!cleanProf) {
            throw new Error('MISSING_PROFESSION');
          }
          const expNum = Math.max(0, Math.min(60, Number(onboarding.yearsExperience) || 0));
          const [insertedProvider] = await tx
            .insert(providers)
            .values({
              profileId: insertedProfile!.id,
              primaryProfession: cleanProf,
              bio: onboarding.bio ? String(onboarding.bio).trim() : '',
              yearsExperience: expNum,
              city: cleanCity,
              area: cleanArea,
              acceptingRequests: true,
            })
            .returning();

          const rawSkills = Array.isArray(onboarding.skillsList)
            ? onboarding.skillsList.map((s) => String(s).trim()).filter(Boolean)
            : String(onboarding.skillsList || '')
                .split(/[،,\n]/)
                .map((s) => s.trim())
                .filter(Boolean);

          for (const skillName of Array.from(new Set(rawSkills))) {
            const exSkill = await tx
              .select()
              .from(skills)
              .where(eq(skills.name, skillName))
              .limit(1);
            let skillId = exSkill[0]?.id;
            if (!skillId) {
              const [newSkill] = await tx
                .insert(skills)
                .values({ name: skillName, category: cleanProf, aliases: [] })
                .returning();
              skillId = newSkill!.id;
            }
            await tx
              .insert(providerSkills)
              .values({
                providerId: insertedProvider!.id,
                skillId,
                serviceTitle: skillName,
                description: onboarding.bio ? String(onboarding.bio).trim() : null,
                yearsExperience: expNum,
              })
              .onConflictDoNothing();
          }
        }
        return insertedProfile!;
      });

      const sessionToken = signSessionToken(created.uid, created.role);
      setSessionCookie(req, res, sessionToken);
      res.status(201).json({
        needsOnboarding: false,
        profile: sanitizeProfile(created),
        token: sessionToken,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'MISSING_PROFESSION') {
        res.status(400).json({ error: 'يرجى تحديد المهنة الأساسية لمقدم المهارة' });
        return;
      }
      console.error('Firebase auth error:', err);
      res.status(401).json({ error: 'تعذر التحقق من حساب Google' });
    }
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/forgot-password', async (req: Request, res: Response) => {
    try {
      const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
      if (!cleanEmail) {
        res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني' });
        return;
      }

      const found = await db
        .select()
        .from(profiles)
        .where(eq(profiles.email, cleanEmail))
        .limit(1);

      const profile = found[0];
      if (!profile) {
        // Uniform message to prevent account enumeration
        res.json({
          message:
            'إذا كان البريد الإلكتروني مسجلاً لدينا، فقد تم إنشاء طلب استعادة كلمة المرور.',
        });
        return;
      }

      if (profile.authProvider === 'google') {
        res.json({
          message:
            'هذا الحساب مسجل عبر Google؛ يمكنك تسجيل الدخول مباشرة عبر زر Google دون كلمة مرور.',
        });
        return;
      }

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + 1000 * 60 * 30);

      await db.insert(passwordResetTokens).values({
        profileId: profile.id,
        tokenHash,
        expiresAt,
      });

      const cfg = await getIntegrationConfig();
      if (cfg.n8nWebhookUrl) {
        const urlCheck = validateExternalWebhookUrl(cfg.n8nWebhookUrl);
        if (urlCheck.valid) {
          try {
            await fetch(cfg.n8nWebhookUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(process.env.N8N_WEBHOOK_SECRET
                  ? { 'x-bawsala-secret': process.env.N8N_WEBHOOK_SECRET }
                  : {}),
              },
              body: JSON.stringify({
                event: 'password_reset_requested',
                email: profile.email,
                fullName: profile.fullName,
                resetUrl: `${process.env.APP_URL || ''}/reset-password?token=${rawToken}`,
              }),
              signal: AbortSignal.timeout(5000),
            });
          } catch {
            // Do not fail request if external mailer webhook times out
          }
        }
      }

      res.json({
        message:
          'تم تسجيل طلب استعادة كلمة المرور في النظام. في حال ربط بريد الإرسال عبر n8n سيصلك رابط إعادة التعيين على بريدك.',
      });
    } catch (err) {
      console.error('Forgot password error:', err);
      res.status(500).json({ error: 'تعذر معالجة طلب استعادة كلمة المرور' });
    }
  });

  app.post('/api/auth/reset-password', async (req: Request, res: Response) => {
    try {
      const { token, newPassword } = req.body as { token?: string; newPassword?: string };
      if (!token || !newPassword || newPassword.length < 8) {
        res.status(400).json({ error: 'الرمز غير صالح أو كلمة المرور أقل من 8 أحرف' });
        return;
      }

      const tokenHash = hashToken(token.trim());
      const rows = await db
        .select()
        .from(passwordResetTokens)
        .where(eq(passwordResetTokens.tokenHash, tokenHash))
        .limit(1);

      const record = rows[0];
      if (!record || record.usedAt || record.expiresAt.getTime() < Date.now()) {
        res.status(400).json({ error: 'رابط الاستعادة منتهي الصلاحية أو غير صالح' });
        return;
      }

      await db.transaction(async (tx) => {
        await tx
          .update(profiles)
          .set({ passwordHash: hashPassword(newPassword), updatedAt: new Date() })
          .where(eq(profiles.id, record.profileId));
        await tx
          .update(passwordResetTokens)
          .set({ usedAt: new Date() })
          .where(eq(passwordResetTokens.id, record.id));
      });

      res.json({ message: 'تم تحديث كلمة المرور بنجاح، يمكنك تسجيل الدخول الآن' });
    } catch (err) {
      console.error('Reset password error:', err);
      res.status(500).json({ error: 'تعذر إعادة تعيين كلمة المرور' });
    }
  });

  app.post('/api/auth/change-password', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const profile = req.profile!;
      if (profile.authProvider !== 'password' || !profile.passwordHash) {
        res.status(400).json({ error: 'الحسابات المسجلة عبر Google لا تستخدم كلمة مرور محلية' });
        return;
      }
      const { currentPassword, newPassword } = req.body as {
        currentPassword?: string;
        newPassword?: string;
      };
      if (!currentPassword || !newPassword || newPassword.length < 8) {
        res.status(400).json({ error: 'يرجى إدخال كلمة المرور الحالية وكلمة مرور جديدة (8 أحرف فأكثر)' });
        return;
      }
      if (!verifyPassword(currentPassword, profile.passwordHash)) {
        res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' });
        return;
      }
      await db
        .update(profiles)
        .set({ passwordHash: hashPassword(newPassword), updatedAt: new Date() })
        .where(eq(profiles.id, profile.id));
      res.json({ message: 'تم تغيير كلمة المرور بنجاح' });
    } catch (err) {
      console.error('Change password error:', err);
      res.status(500).json({ error: 'تعذر تغيير كلمة المرور' });
    }
  });

  // ==================== USER PROFILE ====================

  app.patch('/api/profile', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const profile = req.profile!;
      const { fullName, city, area, phone } = req.body as {
        fullName?: string;
        city?: string;
        area?: string;
        phone?: string;
      };

      const cleanName = String(fullName ?? profile.fullName).trim();
      if (cleanName.length < 2) {
        res.status(400).json({ error: 'الاسم غير صالح' });
        return;
      }

      const nextCity = city !== undefined ? String(city).trim() : profile.city;
      const nextArea = area !== undefined ? String(area).trim() : profile.area;
      if (profile.role === 'provider' && (!nextCity || !nextArea)) {
        res.status(400).json({ error: 'يرجى تحديد المدينة والمنطقة لمقدم الخدمة' });
        return;
      }

      const [updated] = await db
        .update(profiles)
        .set({
          fullName: cleanName,
          city: nextCity,
          area: nextArea,
          phone: phone !== undefined ? String(phone).trim() || null : profile.phone,
          updatedAt: new Date(),
        })
        .where(eq(profiles.id, profile.id))
        .returning();

      res.json({ profile: sanitizeProfile(updated!) });
    } catch (err) {
      console.error('PATCH /api/profile error:', err);
      res.status(500).json({ error: 'تعذر تحديث الملف الشخصي' });
    }
  });

  // ==================== NOTIFICATIONS ====================

  app.get('/api/notifications', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rows = await db
        .select()
        .from(notifications)
        .where(eq(notifications.profileId, req.profile!.id))
        .orderBy(desc(notifications.createdAt))
        .limit(40);
      res.json({ notifications: rows });
    } catch (err) {
      console.error('GET /api/notifications error:', err);
      res.status(500).json({ error: 'تعذر تحميل الإشعارات' });
    }
  });

  app.patch('/api/notifications/:id/read', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'معرف الإشعار غير صالح' });
        return;
      }
      await db
        .update(notifications)
        .set({ isRead: true })
        .where(and(eq(notifications.id, id), eq(notifications.profileId, req.profile!.id)));
      res.json({ ok: true });
    } catch (err) {
      console.error('PATCH /api/notifications error:', err);
      res.status(500).json({ error: 'تعذر تحديث الإشعار' });
    }
  });

  app.post('/api/notifications/read-all', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await db
        .update(notifications)
        .set({ isRead: true })
        .where(eq(notifications.profileId, req.profile!.id));
      res.json({ ok: true });
    } catch (err) {
      console.error('POST /api/notifications/read-all error:', err);
      res.status(500).json({ error: 'تعذر تحديث الإشعارات' });
    }
  });

  // ==================== WEB PUSH NOTIFICATIONS ====================

  app.get('/api/push/vapid-public-key', async (_req: Request, res: Response) => {
    try {
      const publicKey = await getVapidPublicKey();
      res.json({ publicKey });
    } catch (err) {
      console.error('GET /api/push/vapid-public-key error:', err);
      res.status(500).json({ error: 'تعذر إعداد خدمة إشعارات الجوال' });
    }
  });

  app.post('/api/push/subscribe', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = parsePushSubscriptionInput(req.body);
      if (!parsed) {
        res.status(400).json({ error: 'بيانات اشتراك إشعارات الجوال غير صالحة' });
        return;
      }
      await upsertProfilePushSubscription(
        req.profile!.id,
        parsed,
        typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null
      );
      res.json({ ok: true });
    } catch (err) {
      console.error('POST /api/push/subscribe error:', err);
      res.status(500).json({ error: 'تعذر حفظ اشتراك الإشعارات' });
    }
  });

  app.post('/api/push/unsubscribe', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
      if (!isValidPushEndpoint(endpoint)) {
        res.status(400).json({ error: 'رابط الاشتراك غير صالح' });
        return;
      }
      await removeProfilePushSubscription(req.profile!.id, endpoint);
      res.json({ ok: true });
    } catch (err) {
      console.error('POST /api/push/unsubscribe error:', err);
      res.status(500).json({ error: 'تعذر إلغاء اشتراك الإشعارات' });
    }
  });

  app.post(
    '/api/admin/push/subscribe',
    requireStaffAuth,
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const parsed = parsePushSubscriptionInput(req.body);
        if (!parsed) {
          res.status(400).json({ error: 'بيانات اشتراك إشعارات الجوال غير صالحة' });
          return;
        }
        await upsertStaffPushSubscription(
          req.staffMember!.id,
          parsed,
          typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null
        );
        res.json({ ok: true });
      } catch (err) {
        console.error('POST /api/admin/push/subscribe error:', err);
        res.status(500).json({ error: 'تعذر حفظ اشتراك إشعارات الإدارة' });
      }
    }
  );

  app.post(
    '/api/admin/push/unsubscribe',
    requireStaffAuth,
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
        if (!isValidPushEndpoint(endpoint)) {
          res.status(400).json({ error: 'رابط الاشتراك غير صالح' });
          return;
        }
        await removeStaffPushSubscription(req.staffMember!.id, endpoint);
        res.json({ ok: true });
      } catch (err) {
        console.error('POST /api/admin/push/unsubscribe error:', err);
        res.status(500).json({ error: 'تعذر إلغاء اشتراك الإشعارات' });
      }
    }
  );

  // ==================== PUBLIC GUEST CHAT REQUESTS (NO LOGIN REQUIRED) ====================

  async function resolveOptionalSeekerProfileId(req: Request): Promise<number | null> {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const s = verifySessionToken(token);
      if (s) {
        const p = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.uid, s.uid)).limit(1);
        return p[0]?.id ?? null;
      }
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        const p = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.uid, decoded.uid)).limit(1);
        return p[0]?.id ?? null;
      } catch {
        return null;
      }
    }
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME];
    if (cookieToken) {
      const s = verifySessionToken(cookieToken);
      if (s) {
        const p = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.uid, s.uid)).limit(1);
        return p[0]?.id ?? null;
      }
    }
    return null;
  }

  app.get('/api/public/requests', async (req: Request, res: Response) => {
    try {
      const guestId = resolveGuestId(req);
      const seekerId = await resolveOptionalSeekerProfileId(req);

      if (!guestId && !seekerId) {
        res.json({ requests: [] });
        return;
      }

      const condition =
        seekerId && guestId
          ? or(eq(serviceRequests.seekerProfileId, seekerId), eq(serviceRequests.guestSessionId, guestId))
          : seekerId
            ? eq(serviceRequests.seekerProfileId, seekerId)
            : eq(serviceRequests.guestSessionId, guestId!);

      const reqs = await db
        .select()
        .from(serviceRequests)
        .where(condition)
        .orderBy(desc(serviceRequests.createdAt))
        .limit(15);

      const detailed = await attachMatchesToRequests(reqs);
      res.json({
        requests: detailed,
        ...(guestId ? { guestToken: signGuestId(guestId) } : {}),
      });
    } catch (err) {
      console.error('GET /api/public/requests error:', err);
      res.status(500).json({ error: 'تعذر تحميل المحادثات السابقة' });
    }
  });

  app.get('/api/public/professions', async (_req: Request, res: Response) => {
    try {
      const providerRows = await db
        .select({
          providerId: providers.id,
          fullName: profiles.fullName,
          primaryProfession: providers.primaryProfession,
          bio: providers.bio,
          yearsExperience: providers.yearsExperience,
          city: providers.city,
          area: providers.area,
          neighborhood: providers.neighborhood,
          acceptingRequests: providers.acceptingRequests,
        })
        .from(providers)
        .innerJoin(profiles, eq(providers.profileId, profiles.id))
        .where(and(eq(profiles.isActive, true), eq(profiles.role, 'provider')));

      const providerIds = providerRows.map((p) => p.providerId);
      const skillsByProvider = new Map<
        number,
        Array<{ skillName: string; serviceTitle: string; description: string | null }>
      >();

      if (providerIds.length > 0) {
        const skillRows = await db
          .select({
            providerId: providerSkills.providerId,
            skillName: skills.name,
            serviceTitle: providerSkills.serviceTitle,
            description: providerSkills.description,
          })
          .from(providerSkills)
          .innerJoin(skills, eq(providerSkills.skillId, skills.id))
          .where(inArray(providerSkills.providerId, providerIds));

        for (const s of skillRows) {
          const list = skillsByProvider.get(s.providerId) || [];
          list.push({
            skillName: s.skillName,
            serviceTitle: s.serviceTitle,
            description: s.description,
          });
          skillsByProvider.set(s.providerId, list);
        }
      }

      const groupsMap = new Map<
        string,
        {
          profession: string;
          providers: Array<{
            providerId: number;
            fullName: string;
            primaryProfession: string;
            bio: string | null;
            yearsExperience: number;
            city: string;
            area: string;
            neighborhood: string | null;
            acceptingRequests: boolean;
            skills: Array<{ skillName: string; serviceTitle: string; description: string | null }>;
          }>;
        }
      >();

      const citiesSet = new Set<string>();

      for (const row of providerRows) {
        const cleanProf = row.primaryProfession.trim() || 'مهنة عامة';
        const groupKey = normalizeArabic(cleanProf) || cleanProf;
        const cleanCity = row.city.trim();
        if (cleanCity) {
          citiesSet.add(cleanCity);
        }

        const existingGroup = groupsMap.get(groupKey);
        const providerItem = {
          providerId: row.providerId,
          fullName: row.fullName,
          primaryProfession: cleanProf,
          bio: row.bio,
          yearsExperience: row.yearsExperience,
          city: row.city,
          area: row.area,
          neighborhood: row.neighborhood,
          acceptingRequests: row.acceptingRequests,
          skills: skillsByProvider.get(row.providerId) || [],
        };

        if (existingGroup) {
          existingGroup.providers.push(providerItem);
        } else {
          groupsMap.set(groupKey, {
            profession: cleanProf,
            providers: [providerItem],
          });
        }
      }

      const professions = Array.from(groupsMap.values())
        .map((group) => {
          group.providers.sort((a, b) => {
            if (a.acceptingRequests !== b.acceptingRequests) {
              return a.acceptingRequests ? -1 : 1;
            }
            if (b.yearsExperience !== a.yearsExperience) {
              return b.yearsExperience - a.yearsExperience;
            }
            return a.fullName.localeCompare(b.fullName, 'ar');
          });

          const availableCount = group.providers.filter((p) => p.acceptingRequests).length;
          return {
            profession: group.profession,
            providersCount: group.providers.length,
            availableCount,
            providers: group.providers,
          };
        })
        .sort((a, b) => {
          if (b.providersCount !== a.providersCount) {
            return b.providersCount - a.providersCount;
          }
          return a.profession.localeCompare(b.profession, 'ar');
        });

      const totalProviders = providerRows.length;
      const totalAvailable = providerRows.filter((p) => p.acceptingRequests).length;
      const cities = Array.from(citiesSet).sort((a, b) => a.localeCompare(b, 'ar'));

      res.json({
        professions,
        totalProfessions: professions.length,
        totalProviders,
        totalAvailable,
        cities,
      });
    } catch (err) {
      console.error('GET /api/public/professions error:', err);
      res.status(500).json({ error: 'تعذر تحميل قائمة المهن ومقدمي الخدمات' });
    }
  });

  app.post('/api/public/requests', async (req: Request, res: Response) => {
    try {
      const {
        rawDescription,
        city,
        area,
        requestedDate,
        requestedTime,
        additionalDetails,
        guestName,
        guestContact,
      } = req.body as {
        rawDescription?: string;
        city?: string;
        area?: string;
        requestedDate?: string;
        requestedTime?: string;
        additionalDetails?: string;
        guestName?: string;
        guestContact?: string;
      };

      const descText = String(rawDescription || '').trim();
      if (descText.length < 4) {
        res.status(400).json({ error: 'يرجى كتابة وصف الخدمة المطلوبة في المحادثة' });
        return;
      }

      const rawDate = String(requestedDate || '').trim();
      const rawTime = String(requestedTime || '').trim();
      if (rawDate && !isValidIsoDate(rawDate)) {
        res.status(400).json({ error: 'يرجى تحديد تاريخ الخدمة المطلوب بشكل صحيح' });
        return;
      }
      if (rawTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime)) {
        res.status(400).json({ error: 'يرجى تحديد وقت الخدمة المطلوب بشكل صحيح' });
        return;
      }
      const cleanDate = rawDate;
      const cleanTime = rawTime;

      let guestId = resolveGuestId(req);
      if (!guestId) {
        guestId = `guest_${crypto.randomUUID()}`;
      }
      setGuestCookie(req, res, guestId);

      const seekerId = await resolveOptionalSeekerProfileId(req);

      const [created] = await db
        .insert(serviceRequests)
        .values({
          requestUuid: crypto.randomUUID(),
          seekerProfileId: seekerId,
          guestSessionId: guestId,
          guestName: guestName ? String(guestName).trim().slice(0, 120) : null,
          guestContact: guestContact ? String(guestContact).trim().slice(0, 160) : null,
          rawDescription: descText,
          city: String(city || '').trim() || 'غير محدد',
          area: area ? String(area).trim() || null : null,
          requestedDate: cleanDate,
          requestedTime: cleanTime,
          additionalDetails: additionalDetails ? String(additionalDetails).trim() : null,
          status: 'new',
        })
        .returning();

      const pipelineResult = await processServiceRequestPipeline(created!.id);
      const fullRequest = await getFormattedRequestWithMatches(created!.id);

      res.status(201).json({
        request: fullRequest,
        pipeline: pipelineResult,
        guestToken: signGuestId(guestId),
      });
    } catch (err) {
      console.error('POST /api/public/requests error:', err);
      res.status(500).json({ error: 'تعذر إرسال طلب الخدمة حالياً' });
    }
  });

  app.post('/api/public/requests/:uuid/clarify', async (req: Request, res: Response) => {
    try {
      const requestUuid = String(req.params.uuid || '').trim();
      const clarification = String(req.body?.clarification || '').trim();
      if (clarification.length < 2) {
        res.status(400).json({ error: 'يرجى كتابة التوضيح المطلوب' });
        return;
      }

      const guestId = resolveGuestId(req);
      const seekerId = await resolveOptionalSeekerProfileId(req);

      const existing = await db
        .select()
        .from(serviceRequests)
        .where(eq(serviceRequests.requestUuid, requestUuid))
        .limit(1);

      const record = existing[0];
      if (!record) {
        res.status(404).json({ error: 'الطلب غير موجود' });
        return;
      }

      const ownsRecord =
        (guestId && record.guestSessionId === guestId) ||
        (seekerId && record.seekerProfileId === seekerId);
      if (!ownsRecord) {
        res.status(403).json({ error: 'غير مصرح بتعديل هذا الطلب' });
        return;
      }

      await db
        .update(serviceRequests)
        .set({
          rawDescription: `${record.rawDescription} — ${clarification}`,
          needsClarification: false,
          clarificationQuestion: null,
          updatedAt: new Date(),
        })
        .where(eq(serviceRequests.id, record.id));

      const pipelineResult = await processServiceRequestPipeline(record.id);
      const fullRequest = await getFormattedRequestWithMatches(record.id);
      res.json({ request: fullRequest, pipeline: pipelineResult });
    } catch (err) {
      console.error('Public clarify error:', err);
      res.status(500).json({ error: 'تعذر إرسال التوضيح' });
    }
  });

  app.post('/api/public/requests/:uuid/retry', async (req: Request, res: Response) => {
    try {
      const requestUuid = String(req.params.uuid || '').trim();
      const guestId = resolveGuestId(req);
      const seekerId = await resolveOptionalSeekerProfileId(req);

      const existing = await db
        .select()
        .from(serviceRequests)
        .where(eq(serviceRequests.requestUuid, requestUuid))
        .limit(1);

      const record = existing[0];
      if (!record) {
        res.status(404).json({ error: 'الطلب غير موجود' });
        return;
      }

      const ownsRecord =
        (guestId && record.guestSessionId === guestId) ||
        (seekerId && record.seekerProfileId === seekerId);
      if (!ownsRecord) {
        res.status(403).json({ error: 'غير مصرح بإعادة تشغيل هذا الطلب' });
        return;
      }

      const pipelineResult = await processServiceRequestPipeline(record.id);
      const fullRequest = await getFormattedRequestWithMatches(record.id);
      res.json({ request: fullRequest, pipeline: pipelineResult });
    } catch (err) {
      console.error('Public retry error:', err);
      res.status(500).json({ error: 'تعذر إعادة المحاولة' });
    }
  });

  app.post('/api/public/requests/:uuid/select-provider', async (req: Request, res: Response) => {
    try {
      const requestUuid = String(req.params.uuid || '').trim();
      const providerId = Number(req.body?.providerId);
      const guestName = String(req.body?.guestName || '').trim().slice(0, 120);
      const guestContact = String(req.body?.guestContact || '').trim().slice(0, 160);

      if (!Number.isInteger(providerId) || providerId <= 0) {
        res.status(400).json({ error: 'معرف مقدم الخدمة غير صالح' });
        return;
      }

      const guestId = resolveGuestId(req);
      const seekerId = await resolveOptionalSeekerProfileId(req);

      const reqRows = await db
        .select()
        .from(serviceRequests)
        .where(eq(serviceRequests.requestUuid, requestUuid))
        .limit(1);

      const record = reqRows[0];
      if (!record) {
        res.status(404).json({ error: 'الطلب غير موجود' });
        return;
      }

      const ownsRecord =
        (guestId && record.guestSessionId === guestId) ||
        (seekerId && record.seekerProfileId === seekerId);
      if (!ownsRecord) {
        res.status(403).json({ error: 'غير مصرح بتعديل هذا الطلب' });
        return;
      }

      if (record.status === 'closed') {
        res.status(409).json({ error: 'هذا الطلب مغلق ولا يمكن تعديله' });
        return;
      }
      if (record.status === 'confirmed' || record.confirmedProviderId !== null) {
        res.status(409).json({ error: 'تم تأكيد مقدم خدمة لهذا الطلب بالفعل' });
        return;
      }

      const matchRows = await db
        .select()
        .from(requestMatches)
        .where(and(eq(requestMatches.requestId, record.id), eq(requestMatches.providerId, providerId)))
        .limit(1);

      if (!matchRows[0]) {
        res.status(404).json({ error: 'مقدم الخدمة غير مدرج ضمن نتائج هذا الطلب' });
        return;
      }
      if (!matchRows[0].isAvailable) {
        res.status(400).json({ error: 'مقدم الخدمة غير متاح في الوقت المطلوب حالياً' });
        return;
      }
      if (matchRows[0].status === 'declined') {
        res.status(400).json({ error: 'اعتذر مقدم الخدمة عن هذا الطلب مسبقاً' });
        return;
      }

      const effectiveName = guestName || record.guestName || '';
      const effectiveContact = guestContact || record.guestContact || '';
      const alreadySelected = matchRows[0].status === 'selected';

      if (guestName || guestContact) {
        await db
          .update(serviceRequests)
          .set({
            guestName: effectiveName || null,
            guestContact: effectiveContact || null,
            updatedAt: new Date(),
          })
          .where(eq(serviceRequests.id, record.id));
      }

      if (!alreadySelected) {
        await db
          .update(requestMatches)
          .set({ status: 'selected' })
          .where(eq(requestMatches.id, matchRows[0].id));

        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.id, providerId))
          .limit(1);

        if (provRows[0]) {
          const contactInfo = effectiveContact ? ` (للتواصل: ${effectiveContact})` : '';
          const whenText =
            record.requestedDate && record.requestedTime
              ? ` بتاريخ ${record.requestedDate} الساعة ${record.requestedTime}`
              : '';
          await notifyProfile({
            profileId: provRows[0].profileId,
            title: 'إشعار طلب خدمة: اختارك طالب خدمة',
            message: `اختارك العميل ${effectiveName || 'زائر بوصلة'}${contactInfo} لتنفيذ طلب "${record.extractedService || record.rawDescription.slice(0, 50)}"${whenText}.`,
            type: 'match',
            relatedRequestId: record.id,
            refreshOpportunities: true,
          });
        }
      }

      const fullRequest = await getFormattedRequestWithMatches(record.id);
      res.json({ request: fullRequest });
    } catch (err) {
      console.error('Public select provider error:', err);
      res.status(500).json({ error: 'تعذر تأكيد اختيار مقدم الخدمة' });
    }
  });

  app.post('/api/public/requests/:uuid/nearby-decision', async (req: Request, res: Response) => {
    try {
      const requestUuid = String(req.params.uuid || '').trim();
      const decision = String(req.body?.decision || '').trim();
      const guestName = String(req.body?.guestName || '').trim().slice(0, 120);
      const guestContact = String(req.body?.guestContact || '').trim().slice(0, 160);

      if (decision !== 'accept' && decision !== 'reject') {
        res.status(400).json({ error: 'يرجى تحديد اختيار صالح' });
        return;
      }

      const guestId = resolveGuestId(req);
      const seekerId = await resolveOptionalSeekerProfileId(req);

      const reqRows = await db
        .select()
        .from(serviceRequests)
        .where(eq(serviceRequests.requestUuid, requestUuid))
        .limit(1);

      const record = reqRows[0];
      if (!record) {
        res.status(404).json({ error: 'الطلب غير موجود' });
        return;
      }

      const ownsRecord =
        (guestId && record.guestSessionId === guestId) ||
        (seekerId && record.seekerProfileId === seekerId);
      if (!ownsRecord) {
        res.status(403).json({ error: 'غير مصرح بتعديل هذا الطلب' });
        return;
      }

      if (record.status !== 'nearby_city_suggested') {
        res.status(409).json({ error: 'لم يعد هذا الطلب بانتظار قرار المدينة القريبة' });
        return;
      }

      if (decision === 'accept') {
        const matchRows = await db
          .select()
          .from(requestMatches)
          .where(and(eq(requestMatches.requestId, record.id), eq(requestMatches.isAvailable, true)))
          .orderBy(desc(requestMatches.matchScore))
          .limit(1);

        const match = matchRows[0];
        if (!match) {
          res.status(404).json({ error: 'لم يعد مقدم الخدمة المقترح متاحاً' });
          return;
        }

        const effectiveName = guestName || record.guestName || '';
        const effectiveContact = guestContact || record.guestContact || '';

        if (guestName || guestContact) {
          await db
            .update(serviceRequests)
            .set({
              guestName: effectiveName || null,
              guestContact: effectiveContact || null,
              status: 'matched',
              updatedAt: new Date(),
            })
            .where(eq(serviceRequests.id, record.id));
        } else {
          await db
            .update(serviceRequests)
            .set({ status: 'matched', updatedAt: new Date() })
            .where(eq(serviceRequests.id, record.id));
        }

        await db
          .update(requestMatches)
          .set({ status: 'selected' })
          .where(eq(requestMatches.id, match.id));

        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.id, match.providerId))
          .limit(1);

        if (provRows[0]) {
          const contactInfo = effectiveContact ? ` (للتواصل: ${effectiveContact})` : '';
          const whenText =
            record.requestedDate && record.requestedTime
              ? ` بتاريخ ${record.requestedDate} الساعة ${record.requestedTime}`
              : '';
          await notifyProfile({
            profileId: provRows[0].profileId,
            title: 'إشعار طلب خدمة: اختارك طالب خدمة',
            message: `اختارك العميل ${effectiveName || 'زائر بوصلة'}${contactInfo} لتنفيذ طلب "${record.extractedService || record.rawDescription.slice(0, 50)}"${whenText}.`,
            type: 'match',
            relatedRequestId: record.id,
            refreshOpportunities: true,
          });
        }

        await db.insert(automationLogs).values({
          operationUuid: crypto.randomUUID(),
          requestId: record.id,
          source: 'matching_engine',
          eventType: 'nearby_city_decision',
          status: 'success',
          responseSummary: { decision: 'accepted', providerId: match.providerId },
        });
      } else {
        await db
          .delete(requestMatches)
          .where(and(eq(requestMatches.requestId, record.id), eq(requestMatches.status, 'suggested')));

        await db
          .update(serviceRequests)
          .set({ status: 'no_suitable_provider', updatedAt: new Date() })
          .where(eq(serviceRequests.id, record.id));

        await db.insert(automationLogs).values({
          operationUuid: crypto.randomUUID(),
          requestId: record.id,
          source: 'matching_engine',
          eventType: 'nearby_city_decision',
          status: 'success',
          responseSummary: { decision: 'rejected' },
        });
      }

      const fullRequest = await getFormattedRequestWithMatches(record.id);
      res.json({ request: fullRequest });
    } catch (err) {
      console.error('Public nearby decision error:', err);
      res.status(500).json({ error: 'تعذر حفظ قرارك بخصوص المدينة القريبة' });
    }
  });

  // ==================== SEEKER SERVICE REQUESTS ====================

  app.get(
    '/api/requests',
    requireAuth,
    requireRole('seeker'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const reqs = await db
          .select()
          .from(serviceRequests)
          .where(eq(serviceRequests.seekerProfileId, req.profile!.id))
          .orderBy(desc(serviceRequests.createdAt));

        const detailed = await attachMatchesToRequests(reqs);
        res.json({ requests: detailed });
      } catch (err) {
        console.error('GET /api/requests error:', err);
        res.status(500).json({ error: 'تعذر جلب طلبات الخدمة' });
      }
    }
  );

  app.get(
    '/api/requests/:id',
    requireAuth,
    requireRole('seeker'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          res.status(400).json({ error: 'معرف الطلب غير صالح' });
          return;
        }
        const item = await getFormattedRequestWithMatches(id);
        if (!item || item.seekerProfileId !== req.profile!.id) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }
        res.json({ request: item });
      } catch (err) {
        console.error('GET /api/requests/:id error:', err);
        res.status(500).json({ error: 'تعذر جلب تفاصيل الطلب' });
      }
    }
  );

  app.post(
    '/api/requests',
    requireAuth,
    requireRole('seeker'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const {
          rawDescription,
          city,
          area,
          requestedDate,
          requestedTime,
          additionalDetails,
        } = req.body as {
          rawDescription?: string;
          city?: string;
          area?: string;
          requestedDate?: string;
          requestedTime?: string;
          additionalDetails?: string;
        };

        const descText = String(rawDescription || '').trim();
        const cleanCity = String(city || req.profile!.city || '').trim();
        const cleanArea = String(area || req.profile!.area || '').trim();
        const cleanDate = String(requestedDate || '').trim();
        const cleanTime = String(requestedTime || '').trim();

        if (descText.length < 5) {
          res.status(400).json({ error: 'يرجى كتابة وصف واضح للخدمة المطلوبة' });
          return;
        }
        if (!cleanCity) {
          res.status(400).json({ error: 'يرجى تحديد المدينة' });
          return;
        }
        if (cleanDate && !isValidIsoDate(cleanDate)) {
          res.status(400).json({ error: 'يرجى تحديد تاريخ الخدمة المطلوب بشكل صحيح' });
          return;
        }
        if (cleanTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanTime)) {
          res.status(400).json({ error: 'يرجى تحديد وقت الخدمة المطلوب بشكل صحيح' });
          return;
        }

        const [created] = await db
          .insert(serviceRequests)
          .values({
            requestUuid: crypto.randomUUID(),
            seekerProfileId: req.profile!.id,
            rawDescription: descText,
            city: cleanCity,
            area: cleanArea || null,
            requestedDate: cleanDate,
            requestedTime: cleanTime,
            additionalDetails: additionalDetails ? String(additionalDetails).trim() : null,
            status: 'new',
          })
          .returning();

        const pipelineResult = await processServiceRequestPipeline(created!.id);
        const fullRequest = await getFormattedRequestWithMatches(created!.id);

        res.status(201).json({
          request: fullRequest,
          pipeline: pipelineResult,
        });
      } catch (err) {
        console.error('POST /api/requests error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء حفظ أو معالجة طلب الخدمة' });
      }
    }
  );

  app.post(
    '/api/requests/:id/retry',
    requireAuth,
    requireRole('seeker'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          res.status(400).json({ error: 'معرف الطلب غير صالح' });
          return;
        }
        const existing = await db
          .select()
          .from(serviceRequests)
          .where(and(eq(serviceRequests.id, id), eq(serviceRequests.seekerProfileId, req.profile!.id)))
          .limit(1);

        if (!existing[0]) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        const pipelineResult = await processServiceRequestPipeline(id);
        const fullRequest = await getFormattedRequestWithMatches(id);
        res.json({ request: fullRequest, pipeline: pipelineResult });
      } catch (err) {
        console.error('Retry request error:', err);
        res.status(500).json({ error: 'تعذر إعادة محاولة التحليل والمطابقة' });
      }
    }
  );

  app.post(
    '/api/requests/:id/clarify',
    requireAuth,
    requireRole('seeker'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          res.status(400).json({ error: 'معرف الطلب غير صالح' });
          return;
        }
        const clarification = String(req.body?.clarification || '').trim();
        if (clarification.length < 3) {
          res.status(400).json({ error: 'يرجى كتابة التوضيح المطلوب' });
          return;
        }

        const existing = await db
          .select()
          .from(serviceRequests)
          .where(and(eq(serviceRequests.id, id), eq(serviceRequests.seekerProfileId, req.profile!.id)))
          .limit(1);

        const record = existing[0];
        if (!record) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        await db
          .update(serviceRequests)
          .set({
            rawDescription: `${record.rawDescription} — توضيح: ${clarification}`,
            needsClarification: false,
            clarificationQuestion: null,
            updatedAt: new Date(),
          })
          .where(eq(serviceRequests.id, id));

        const pipelineResult = await processServiceRequestPipeline(id);
        const fullRequest = await getFormattedRequestWithMatches(id);
        res.json({ request: fullRequest, pipeline: pipelineResult });
      } catch (err) {
        console.error('Clarify request error:', err);
        res.status(500).json({ error: 'تعذر إرسال التوضيح' });
      }
    }
  );

  app.post(
    '/api/requests/:id/select-provider',
    requireAuth,
    requireRole('seeker'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const requestId = Number(req.params.id);
        const providerId = Number(req.body?.providerId);
        if (!Number.isInteger(requestId) || requestId <= 0 || !Number.isInteger(providerId) || providerId <= 0) {
          res.status(400).json({ error: 'معرف الطلب أو مقدم الخدمة غير صالح' });
          return;
        }

        const reqRows = await db
          .select()
          .from(serviceRequests)
          .where(
            and(eq(serviceRequests.id, requestId), eq(serviceRequests.seekerProfileId, req.profile!.id))
          )
          .limit(1);

        if (!reqRows[0]) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        if (reqRows[0].status === 'closed') {
          res.status(409).json({ error: 'هذا الطلب مغلق ولا يمكن تعديله' });
          return;
        }
        if (reqRows[0].status === 'confirmed' || reqRows[0].confirmedProviderId !== null) {
          res.status(409).json({ error: 'تم تأكيد مقدم خدمة لهذا الطلب بالفعل' });
          return;
        }

        const matchRows = await db
          .select()
          .from(requestMatches)
          .where(and(eq(requestMatches.requestId, requestId), eq(requestMatches.providerId, providerId)))
          .limit(1);

        if (!matchRows[0]) {
          res.status(404).json({ error: 'مقدم الخدمة غير مدرج ضمن نتائج هذا الطلب' });
          return;
        }

        if (!matchRows[0].isAvailable) {
          res.status(400).json({ error: 'مقدم الخدمة غير متاح في الوقت المطلوب حالياً' });
          return;
        }
        if (matchRows[0].status === 'declined') {
          res.status(400).json({ error: 'اعتذر مقدم الخدمة عن هذا الطلب مسبقاً' });
          return;
        }

        if (matchRows[0].status !== 'selected') {
          await db
            .update(requestMatches)
            .set({ status: 'selected' })
            .where(eq(requestMatches.id, matchRows[0].id));

          const provRows = await db
            .select()
            .from(providers)
            .where(eq(providers.id, providerId))
            .limit(1);

          if (provRows[0]) {
            const whenText =
              reqRows[0].requestedDate && reqRows[0].requestedTime
                ? ` بتاريخ ${reqRows[0].requestedDate} الساعة ${reqRows[0].requestedTime}`
                : '';
            await notifyProfile({
              profileId: provRows[0].profileId,
              title: 'إشعار طلب خدمة: اختارك طالب خدمة',
              message: `اختارك العميل ${req.profile!.fullName} لتنفيذ طلب "${reqRows[0].extractedService || reqRows[0].rawDescription.slice(0, 50)}"${whenText}. يرجى تأكيد الموعد من لوحتك.`,
              type: 'match',
              relatedRequestId: requestId,
              refreshOpportunities: true,
            });
          }
        }

        const fullRequest = await getFormattedRequestWithMatches(requestId);
        res.json({ request: fullRequest });
      } catch (err) {
        console.error('Select provider error:', err);
        res.status(500).json({ error: 'تعذر اختيار مقدم الخدمة' });
      }
    }
  );

  app.post(
    '/api/requests/:id/nearby-decision',
    requireAuth,
    requireRole('seeker'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const requestId = Number(req.params.id);
        const decision = String(req.body?.decision || '').trim();
        if (!Number.isInteger(requestId) || requestId <= 0 || (decision !== 'accept' && decision !== 'reject')) {
          res.status(400).json({ error: 'بيانات القرار غير صالحة' });
          return;
        }

        const reqRows = await db
          .select()
          .from(serviceRequests)
          .where(
            and(eq(serviceRequests.id, requestId), eq(serviceRequests.seekerProfileId, req.profile!.id))
          )
          .limit(1);

        const record = reqRows[0];
        if (!record) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        if (record.status !== 'nearby_city_suggested') {
          res.status(409).json({ error: 'لم يعد هذا الطلب بانتظار قرار المدينة القريبة' });
          return;
        }

        if (decision === 'accept') {
          const matchRows = await db
            .select()
            .from(requestMatches)
            .where(and(eq(requestMatches.requestId, record.id), eq(requestMatches.isAvailable, true)))
            .orderBy(desc(requestMatches.matchScore))
            .limit(1);

          const match = matchRows[0];
          if (!match) {
            res.status(404).json({ error: 'لم يعد مقدم الخدمة المقترح متاحاً' });
            return;
          }

          await db
            .update(serviceRequests)
            .set({ status: 'matched', updatedAt: new Date() })
            .where(eq(serviceRequests.id, record.id));

          await db
            .update(requestMatches)
            .set({ status: 'selected' })
            .where(eq(requestMatches.id, match.id));

          const provRows = await db
            .select()
            .from(providers)
            .where(eq(providers.id, match.providerId))
            .limit(1);

          if (provRows[0]) {
            const whenText =
              record.requestedDate && record.requestedTime
                ? ` بتاريخ ${record.requestedDate} الساعة ${record.requestedTime}`
                : '';
            await notifyProfile({
              profileId: provRows[0].profileId,
              title: 'إشعار طلب خدمة: اختارك طالب خدمة',
              message: `اختارك العميل ${req.profile!.fullName} لتنفيذ طلب "${record.extractedService || record.rawDescription.slice(0, 50)}"${whenText}. يرجى تأكيد الموعد من لوحتك.`,
              type: 'match',
              relatedRequestId: record.id,
              refreshOpportunities: true,
            });
          }

          await db.insert(automationLogs).values({
            operationUuid: crypto.randomUUID(),
            requestId: record.id,
            source: 'matching_engine',
            eventType: 'nearby_city_decision',
            status: 'success',
            responseSummary: { decision: 'accepted', providerId: match.providerId },
          });
        } else {
          await db
            .delete(requestMatches)
            .where(and(eq(requestMatches.requestId, record.id), eq(requestMatches.status, 'suggested')));

          await db
            .update(serviceRequests)
            .set({ status: 'no_suitable_provider', updatedAt: new Date() })
            .where(eq(serviceRequests.id, record.id));

          await db.insert(automationLogs).values({
            operationUuid: crypto.randomUUID(),
            requestId: record.id,
            source: 'matching_engine',
            eventType: 'nearby_city_decision',
            status: 'success',
            responseSummary: { decision: 'rejected' },
          });
        }

        const fullRequest = await getFormattedRequestWithMatches(record.id);
        res.json({ request: fullRequest });
      } catch (err) {
        console.error('Seeker nearby decision error:', err);
        res.status(500).json({ error: 'تعذر حفظ قرارك بخصوص المدينة القريبة' });
      }
    }
  );

  // ==================== PROVIDER DASHBOARD ROUTES ====================

  app.get(
    '/api/provider/me',
    requireAuth,
    requireRole('provider'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.profileId, req.profile!.id))
          .limit(1);

        const prov = provRows[0];
        if (!prov) {
          res.status(404).json({ error: 'ملف مقدم المهارة غير مكتمل' });
          return;
        }

        const pSkills = await db
          .select({
            id: providerSkills.id,
            skillId: skills.id,
            skillName: skills.name,
            serviceTitle: providerSkills.serviceTitle,
            description: providerSkills.description,
            yearsExperience: providerSkills.yearsExperience,
          })
          .from(providerSkills)
          .innerJoin(skills, eq(providerSkills.skillId, skills.id))
          .where(eq(providerSkills.providerId, prov.id));

        const availRows = await db
          .select()
          .from(availability)
          .where(eq(availability.providerId, prov.id))
          .orderBy(availability.scheduleType, availability.dayOfWeek, availability.specificDate);

        const matchOpps = await db
          .select({
            match: requestMatches,
            request: serviceRequests,
            seekerName: profiles.fullName,
            seekerPhone: profiles.phone,
            seekerEmail: profiles.email,
          })
          .from(requestMatches)
          .innerJoin(serviceRequests, eq(requestMatches.requestId, serviceRequests.id))
          .leftJoin(profiles, eq(serviceRequests.seekerProfileId, profiles.id))
          .where(eq(requestMatches.providerId, prov.id))
          .orderBy(desc(requestMatches.createdAt));

        res.json({
          provider: prov,
          skills: pSkills,
          availability: availRows,
          opportunities: matchOpps.map((o) => {
            const showContact = o.match.status === 'selected' || o.match.status === 'accepted';
            return {
              matchId: o.match.id,
              requestId: o.request.id,
              seekerName: o.seekerName || o.request.guestName || 'طالب خدمة (بدون تسجيل)',
              seekerContact: showContact
                ? o.request.guestContact || o.seekerPhone || o.seekerEmail || null
                : null,
              rawDescription: o.request.rawDescription,
              extractedService: o.request.extractedService,
              city: o.request.city,
              area: o.request.area,
              requestedDate: o.request.requestedDate,
              requestedTime: o.request.requestedTime,
              requestStatus: o.request.status,
              matchScore: o.match.matchScore,
              isAvailable: o.match.isAvailable,
              matchReasons: o.match.matchReasons,
              matchStatus: o.match.status,
              createdAt: o.match.createdAt,
            };
          }),
        });
      } catch (err) {
        console.error('GET /api/provider/me error:', err);
        res.status(500).json({ error: 'تعذر تحميل لوحة مقدم المهارة' });
      }
    }
  );

  app.patch(
    '/api/provider/profile',
    requireAuth,
    requireRole('provider'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.profileId, req.profile!.id))
          .limit(1);

        const prov = provRows[0];
        if (!prov) {
          res.status(404).json({ error: 'ملف مقدم المهارة غير موجود' });
          return;
        }

        const {
          primaryProfession,
          bio,
          yearsExperience,
          city,
          area,
          neighborhood,
          acceptingRequests,
        } = req.body as Record<string, unknown>;

        const nextProf =
          primaryProfession !== undefined
            ? String(primaryProfession).trim()
            : prov.primaryProfession;
        const nextCity = city !== undefined ? String(city).trim() : prov.city;
        const nextArea = area !== undefined ? String(area).trim() : prov.area;

        if (!nextProf || !nextCity || !nextArea) {
          res.status(400).json({ error: 'المهنة والمدينة والمنطقة مطلوبة ولا يمكن تركها فارغة' });
          return;
        }

        const [updated] = await db
          .update(providers)
          .set({
            primaryProfession: nextProf,
            bio: bio !== undefined ? String(bio).trim() : prov.bio,
            yearsExperience:
              yearsExperience !== undefined
                ? Math.max(0, Math.min(60, Number(yearsExperience) || 0))
                : prov.yearsExperience,
            city: nextCity,
            area: nextArea,
            neighborhood:
              neighborhood !== undefined
                ? String(neighborhood).trim() || null
                : prov.neighborhood,
            acceptingRequests:
              typeof acceptingRequests === 'boolean' ? acceptingRequests : prov.acceptingRequests,
            updatedAt: new Date(),
          })
          .where(eq(providers.id, prov.id))
          .returning();

        res.json({ provider: updated });
      } catch (err) {
        console.error('PATCH /api/provider/profile error:', err);
        res.status(500).json({ error: 'تعذر تحديث بيانات مقدم المهارة' });
      }
    }
  );

  app.post(
    '/api/provider/skills',
    requireAuth,
    requireRole('provider'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.profileId, req.profile!.id))
          .limit(1);

        const prov = provRows[0];
        if (!prov) {
          res.status(404).json({ error: 'ملف مقدم المهارة غير موجود' });
          return;
        }

        const { skillName, serviceTitle, description, yearsExperience } = req.body as {
          skillName?: string;
          serviceTitle?: string;
          description?: string;
          yearsExperience?: number;
        };

        const cleanSkill = String(skillName || '').trim();
        const cleanTitle = String(serviceTitle || cleanSkill).trim();
        if (cleanSkill.length < 2) {
          res.status(400).json({ error: 'يرجى إدخال اسم المهارة' });
          return;
        }

        const skillRow = await upsertSkill(cleanSkill, prov.primaryProfession);

        const [inserted] = await db
          .insert(providerSkills)
          .values({
            providerId: prov.id,
            skillId: skillRow.id,
            serviceTitle: cleanTitle,
            description: description ? String(description).trim() : null,
            yearsExperience:
              yearsExperience !== undefined
                ? Math.max(0, Math.min(60, Number(yearsExperience) || 0))
                : prov.yearsExperience,
          })
          .onConflictDoUpdate({
            target: [providerSkills.providerId, providerSkills.skillId],
            set: {
              serviceTitle: cleanTitle,
              description: description ? String(description).trim() : null,
            },
          })
          .returning();

        res.status(201).json({
          skill: {
            id: inserted!.id,
            skillId: skillRow.id,
            skillName: skillRow.name,
            serviceTitle: inserted!.serviceTitle,
            description: inserted!.description,
            yearsExperience: inserted!.yearsExperience,
          },
        });
      } catch (err) {
        console.error('POST /api/provider/skills error:', err);
        res.status(500).json({ error: 'تعذر إضافة المهارة' });
      }
    }
  );

  app.delete(
    '/api/provider/skills/:id',
    requireAuth,
    requireRole('provider'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const skillLinkId = Number(req.params.id);
        if (!Number.isInteger(skillLinkId) || skillLinkId <= 0) {
          res.status(400).json({ error: 'معرف المهارة غير صالح' });
          return;
        }
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.profileId, req.profile!.id))
          .limit(1);

        if (!provRows[0]) {
          res.status(404).json({ error: 'ملف مقدم المهارة غير موجود' });
          return;
        }

        await db
          .delete(providerSkills)
          .where(
            and(eq(providerSkills.id, skillLinkId), eq(providerSkills.providerId, provRows[0].id))
          );

        res.json({ ok: true });
      } catch (err) {
        console.error('DELETE /api/provider/skills error:', err);
        res.status(500).json({ error: 'تعذر حذف المهارة' });
      }
    }
  );

  app.post(
    '/api/provider/availability',
    requireAuth,
    requireRole('provider'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.profileId, req.profile!.id))
          .limit(1);

        const prov = provRows[0];
        if (!prov) {
          res.status(404).json({ error: 'ملف مقدم المهارة غير موجود' });
          return;
        }

        const {
          scheduleType,
          dayOfWeek,
          daysOfWeek,
          specificDate,
          startTime,
          endTime,
          isAvailable,
          note,
        } = req.body as {
          scheduleType?: string;
          dayOfWeek?: number | null;
          daysOfWeek?: number[] | null;
          specificDate?: string | null;
          startTime?: string | null;
          endTime?: string | null;
          isAvailable?: boolean;
          note?: string | null;
        };

        if (!['weekly', 'exception', 'break', 'day_off'].includes(scheduleType || '')) {
          res.status(400).json({ error: 'نوع التوفر غير صالح' });
          return;
        }

        const cleanStartTime = typeof startTime === 'string' ? startTime.trim() : '';
        const cleanEndTime = typeof endTime === 'string' ? endTime.trim() : '';
        const cleanSpecificDate = typeof specificDate === 'string' ? specificDate.trim() : '';

        if (scheduleType !== 'day_off') {
          if (
            !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanStartTime) ||
            !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanEndTime) ||
            cleanStartTime >= cleanEndTime
          ) {
            res.status(400).json({ error: 'يجب تحديد وقت البداية والنهاية بصيغة صحيحة قبل النهاية' });
            return;
          }
        }

        const targetDays: Array<number | null> =
          Array.isArray(daysOfWeek) && daysOfWeek.length > 0
            ? Array.from(new Set(daysOfWeek.map((d) => Number(d)))).filter(
                (d) => Number.isInteger(d) && d >= 0 && d <= 6
              )
            : dayOfWeek != null
              ? [Number(dayOfWeek)]
              : [];

        if (
          scheduleType === 'weekly' &&
          (targetDays.length === 0 ||
            targetDays.some((d) => d == null || !Number.isInteger(d) || d < 0 || d > 6))
        ) {
          res.status(400).json({ error: 'يرجى تحديد يوم واحد على الأقل من الأسبوع بشكل صحيح' });
          return;
        }

        if (scheduleType === 'exception' && !isValidIsoDate(cleanSpecificDate)) {
          res.status(400).json({ error: 'يرجى تحديد تاريخ صحيح للموعد الاستثنائي' });
          return;
        }

        if (scheduleType === 'day_off' && !isValidIsoDate(cleanSpecificDate)) {
          res.status(400).json({ error: 'يرجى تحديد تاريخ يوم الإجازة بشكل صحيح' });
          return;
        }

        const daysToInsert =
          scheduleType === 'weekly' || (scheduleType === 'break' && targetDays.length > 0)
            ? targetDays
            : [null];

        const insertedSlots = await db.transaction(async (tx) => {
          const out = [];
          for (const d of daysToInsert) {
            const [created] = await tx
              .insert(availability)
              .values({
                providerId: prov.id,
                scheduleType: scheduleType!,
                dayOfWeek: d,
                specificDate: cleanSpecificDate || null,
                startTime: scheduleType === 'day_off' ? null : cleanStartTime || null,
                endTime: scheduleType === 'day_off' ? null : cleanEndTime || null,
                isAvailable:
                  scheduleType === 'break' || scheduleType === 'day_off'
                    ? false
                    : Boolean(isAvailable ?? true),
                note: note ? String(note).trim() : null,
              })
              .returning();
            if (created) out.push(created);
          }
          return out;
        });

        res.status(201).json({ slot: insertedSlots[0], slots: insertedSlots });
      } catch (err) {
        console.error('POST /api/provider/availability error:', err);
        res.status(500).json({ error: 'تعذر حفظ وقت التوفر' });
      }
    }
  );

  app.delete(
    '/api/provider/availability/:id',
    requireAuth,
    requireRole('provider'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const slotId = Number(req.params.id);
        if (!Number.isInteger(slotId) || slotId <= 0) {
          res.status(400).json({ error: 'معرف الموعد غير صالح' });
          return;
        }
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.profileId, req.profile!.id))
          .limit(1);

        if (!provRows[0]) {
          res.status(404).json({ error: 'ملف مقدم المهارة غير موجود' });
          return;
        }

        await db
          .delete(availability)
          .where(and(eq(availability.id, slotId), eq(availability.providerId, provRows[0].id)));

        res.json({ ok: true });
      } catch (err) {
        console.error('DELETE /api/provider/availability error:', err);
        res.status(500).json({ error: 'تعذر حذف الموعد' });
      }
    }
  );

  app.post(
    '/api/provider/opportunities/:matchId/respond',
    requireAuth,
    requireRole('provider'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const matchId = Number(req.params.matchId);
        const decision = req.body?.decision as 'accepted' | 'declined';
        if (!Number.isInteger(matchId) || matchId <= 0 || (decision !== 'accepted' && decision !== 'declined')) {
          res.status(400).json({ error: 'البيانات أو القرار غير صالح' });
          return;
        }

        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.profileId, req.profile!.id))
          .limit(1);
        const prov = provRows[0];
        if (!prov) {
          res.status(404).json({ error: 'ملف مقدم المهارة غير موجود' });
          return;
        }

        const matchRows = await db
          .select()
          .from(requestMatches)
          .where(and(eq(requestMatches.id, matchId), eq(requestMatches.providerId, prov.id)))
          .limit(1);

        const match = matchRows[0];
        if (!match) {
          res.status(404).json({ error: 'فرصة الطلب غير موجودة' });
          return;
        }

        const reqRows = await db
          .select()
          .from(serviceRequests)
          .where(eq(serviceRequests.id, match.requestId))
          .limit(1);
        const serviceReq = reqRows[0];
        if (!serviceReq) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        if (serviceReq.status === 'closed') {
          res.status(409).json({ error: 'هذا الطلب مغلق ولا يمكن التجاوب معه' });
          return;
        }

        if (decision === 'accepted') {
          if (serviceReq.confirmedProviderId !== null && serviceReq.confirmedProviderId !== prov.id) {
            res.status(409).json({ error: 'تم تأكيد هذا الطلب مع مقدم خدمة آخر بالفعل' });
            return;
          }

          if (match.status === 'accepted' && serviceReq.confirmedProviderId === prov.id) {
            res.json({ ok: true, status: 'accepted' });
            return;
          }

          if (serviceReq.requestedDate && serviceReq.requestedTime) {
            const pAvail = await db
              .select()
              .from(availability)
              .where(eq(availability.providerId, prov.id));
            const pConfirmed = await db
              .select()
              .from(serviceRequests)
              .where(
                and(
                  eq(serviceRequests.confirmedProviderId, prov.id),
                  eq(serviceRequests.status, 'confirmed')
                )
              );
            const check = evaluateProviderAvailability({
              acceptingRequests: prov.acceptingRequests,
              scheduleRows: pAvail,
              confirmedRequests: pConfirmed,
              targetDate: serviceReq.requestedDate,
              targetTime: serviceReq.requestedTime,
            });
            if (!check.isAvailable) {
              res.status(409).json({ error: `لا يمكن قبول الطلب: ${check.reason}` });
              return;
            }
          } else if (!prov.acceptingRequests) {
            res.status(409).json({ error: 'لا يمكن قبول الطلب: استقبال الطلبات متوقف حالياً' });
            return;
          }

          let seekerNotifRow: typeof notifications.$inferSelect | null = null;
          const accepted = await db.transaction(async (tx) => {
            const [claimedReq] = await tx
              .update(serviceRequests)
              .set({
                confirmedProviderId: prov.id,
                status: 'confirmed',
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(serviceRequests.id, serviceReq.id),
                  or(
                    isNull(serviceRequests.confirmedProviderId),
                    eq(serviceRequests.confirmedProviderId, prov.id)
                  )
                )
              )
              .returning({ id: serviceRequests.id });

            if (!claimedReq) {
              return false;
            }

            await tx
              .update(requestMatches)
              .set({ status: 'accepted' })
              .where(eq(requestMatches.id, match.id));

            if (serviceReq.seekerProfileId) {
              const whenText =
                serviceReq.requestedDate && serviceReq.requestedTime
                  ? ` في ${serviceReq.requestedDate} الساعة ${serviceReq.requestedTime}`
                  : '';
              const [createdNotif] = await tx
                .insert(notifications)
                .values({
                  profileId: serviceReq.seekerProfileId,
                  title: 'تم تأكيد موعدك مع مقدم المهارة',
                  message: `وافق ${req.profile!.fullName} على تنفيذ طلبك "${serviceReq.extractedService || serviceReq.rawDescription.slice(0, 50)}"${whenText}.`,
                  type: 'match',
                  relatedRequestId: serviceReq.id,
                })
                .returning();
              seekerNotifRow = createdNotif || null;
            }
            return true;
          });

          if (!accepted) {
            res.status(409).json({ error: 'تم تأكيد هذا الطلب مع مقدم خدمة آخر بالفعل' });
            return;
          }

          if (seekerNotifRow && serviceReq.seekerProfileId) {
            const row = seekerNotifRow as typeof notifications.$inferSelect;
            broadcastUserNotification(serviceReq.seekerProfileId, {
              id: row.id,
              profileId: row.profileId,
              title: row.title,
              message: row.message,
              type: row.type,
              relatedRequestId: row.relatedRequestId,
              isRead: row.isRead,
              createdAt: row.createdAt.toISOString(),
            });
          }
        } else {
          if (serviceReq.confirmedProviderId === prov.id) {
            res.status(409).json({ error: 'لا يمكن الاعتذار عن الطلب بعد تأكيد الموعد' });
            return;
          }
          await db
            .update(requestMatches)
            .set({ status: 'declined' })
            .where(eq(requestMatches.id, match.id));
        }

        res.json({ ok: true, status: decision });
      } catch (err) {
        console.error('Respond opportunity error:', err);
        res.status(500).json({ error: 'تعذر تحديث حالة الفرصة' });
      }
    }
  );

  // ==================== ADMIN ROUTES (/api/admin/*) ====================

  app.get('/api/admin/me', requireStaffAuth, (req: StaffAuthenticatedRequest, res: Response) => {
    const staff = req.staffMember!;
    res.json({
      staff: {
        id: staff.id,
        email: staff.email,
        displayName: staff.displayName,
        role: staff.role,
        status: staff.status,
        lastLoginAt: staff.lastLoginAt,
        createdAt: staff.createdAt,
      },
      permissions: getPermissionsForRole(staff.role),
    });
  });

  app.get(
    '/api/admin/overview',
    requireStaffAuth,
    requirePermission('reports.view'),
    async (_req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const allProfiles = await db.select().from(profiles);
        const allProviders = await db.select().from(providers);
        const allRequests = await db.select().from(serviceRequests);
        const allMatches = await db.select().from(requestMatches);
        const allSkillLinks = await db
          .select({
            providerId: providerSkills.providerId,
            skillName: skills.name,
          })
          .from(providerSkills)
          .innerJoin(skills, eq(providerSkills.skillId, skills.id));

        const totalUsers = allProfiles.length;
        const totalSeekers = allProfiles.filter((p) => p.role === 'seeker').length;
        const totalProviders = allProfiles.filter((p) => p.role === 'provider').length;
        const totalRequests = allRequests.length;

        const matchedRequests = allRequests.filter(
          (r) => r.status === 'matched' || r.status === 'confirmed'
        ).length;
        const unavailableRequests = allRequests.filter(
          (r) => r.status === 'no_available_provider'
        ).length;
        const successfulMatchesCount = allMatches.filter((m) => m.isAvailable).length;

        const avgMatchScore =
          allMatches.length > 0
            ? Math.round(
                allMatches.reduce((acc, m) => acc + m.matchScore, 0) / allMatches.length
              )
            : 0;

        // Real Demand & Supply Analytics
        const serviceCounts = new Map<string, number>();
        const locationCounts = new Map<string, number>();
        const skillDemand = new Map<string, number>();
        const timePeriodCounts = new Map<string, number>();

        for (const r of allRequests) {
          const svc = (r.extractedService || 'غير مصنف بعد').trim();
          serviceCounts.set(svc, (serviceCounts.get(svc) || 0) + 1);

          const loc = `${r.city}${r.area ? ` - ${r.area}` : ''}`;
          locationCounts.set(loc, (locationCounts.get(loc) || 0) + 1);

          for (const sk of r.extractedSkills || []) {
            skillDemand.set(sk, (skillDemand.get(sk) || 0) + 1);
          }

          if (r.requestedTime && r.requestedTime.includes(':')) {
            const hour = Number(r.requestedTime.split(':')[0]);
            const bucket =
              hour >= 6 && hour < 12
                ? 'الصباح (06:00 - 12:00)'
                : hour >= 12 && hour < 18
                  ? 'الظهيرة والعصر (12:00 - 18:00)'
                  : hour >= 18 && hour < 24
                    ? 'المساء (18:00 - 00:00)'
                    : 'الليل المتأخر (00:00 - 06:00)';
            timePeriodCounts.set(bucket, (timePeriodCounts.get(bucket) || 0) + 1);
          }
        }

        const skillSupply = new Map<string, number>();
        for (const link of allSkillLinks) {
          skillSupply.set(link.skillName, (skillSupply.get(link.skillName) || 0) + 1);
        }

        const allKnownSkills = new Set([
          ...Array.from(skillDemand.keys()),
          ...Array.from(skillSupply.keys()),
        ]);
        const skillGaps = Array.from(allKnownSkills)
          .map((skill) => {
            const norm = normalizeArabic(skill);
            const demandIsAuto = hasAutomotiveContext(skill);
            let supplyCount = 0;
            for (const [supName, cnt] of skillSupply.entries()) {
              if (demandIsAuto !== hasAutomotiveContext(supName)) {
                continue;
              }
              const normSup = normalizeArabic(supName);
              if (normSup.includes(norm) || norm.includes(normSup)) {
                supplyCount += cnt;
              }
            }
            const demandCount = skillDemand.get(skill) || 0;
            return {
              skill,
              demandCount,
              supplyCount,
              gapScore: demandCount - supplyCount,
            };
          })
          .sort((a, b) => b.gapScore - a.gapScore)
          .slice(0, 8);

        const toSortedList = (map: Map<string, number>) =>
          Array.from(map.entries())
            .map(([label, count]) => ({ label, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 8);

        const requestsWithSuitableProvider = allRequests.filter((r) =>
          ['matched', 'confirmed', 'no_available_provider'].includes(r.status)
        ).length;

        const suitableRate =
          totalRequests > 0 ? Math.round((requestsWithSuitableProvider / totalRequests) * 100) : 0;
        const unavailableRate =
          totalRequests > 0 ? Math.round((unavailableRequests / totalRequests) * 100) : 0;

        res.json({
          kpis: {
            totalUsers,
            totalSeekers,
            totalProviders,
            totalRequests,
            matchedRequests,
            unavailableRequests,
            successfulMatchesCount,
            avgMatchScore,
            activeProvidersCount: allProviders.filter((p) => p.acceptingRequests).length,
          },
          analytics: {
            hasSufficientData: totalRequests >= 1 || totalProviders >= 1,
            topServices: toSortedList(serviceCounts),
            topLocations: toSortedList(locationCounts),
            topDemandedSkills: toSortedList(skillDemand),
            requestsByTimePeriod: toSortedList(timePeriodCounts),
            skillGaps,
            suitableRate,
            unavailableRate,
          },
        });
      } catch (err) {
        console.error('GET /api/admin/overview error:', err);
        res.status(500).json({ error: 'تعذر تحميل إحصائيات المنصة' });
      }
    }
  );

  app.get(
    '/api/admin/users',
    requireStaffAuth,
    requirePermission('providers.view'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const search = String(req.query.search || '').trim();
        const roleFilter = String(req.query.role || 'all').trim();

        const conditions = [];
        if (roleFilter !== 'all' && ['seeker', 'provider', 'admin'].includes(roleFilter)) {
          conditions.push(eq(profiles.role, roleFilter));
        }
        if (search) {
          conditions.push(
            or(
              ilike(profiles.fullName, `%${search}%`),
              ilike(profiles.email, `%${search}%`),
              ilike(profiles.city, `%${search}%`)
            )
          );
        }

        const userRows =
          conditions.length > 0
            ? await db
                .select()
                .from(profiles)
                .where(and(...conditions))
                .orderBy(desc(profiles.createdAt))
            : await db.select().from(profiles).orderBy(desc(profiles.createdAt));

        const provRows = await db.select().from(providers);
        const provIds = provRows.map((p) => p.id);
        const pSkillRows =
          provIds.length > 0
            ? await db
                .select({
                  providerId: providerSkills.providerId,
                  skillName: skills.name,
                  serviceTitle: providerSkills.serviceTitle,
                })
                .from(providerSkills)
                .innerJoin(skills, eq(providerSkills.skillId, skills.id))
                .where(inArray(providerSkills.providerId, provIds))
            : [];

        const users = userRows.map((u) => {
          const prov = provRows.find((p) => p.profileId === u.id) || null;
          const provSkills = prov ? pSkillRows.filter((s) => s.providerId === prov.id) : [];
          return {
            ...sanitizeProfile(u),
            providerDetails: prov
              ? {
                  ...prov,
                  skills: provSkills,
                }
              : null,
          };
        });

        res.json({ users });
      } catch (err) {
        console.error('GET /api/admin/users error:', err);
        res.status(500).json({ error: 'تعذر جلب المستخدمين' });
      }
    }
  );

  app.patch(
    '/api/admin/users/:id/status',
    requireStaffAuth,
    requirePermission('providers.suspend'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isInteger(targetId) || targetId <= 0) {
          res.status(400).json({ error: 'معرف المستخدم غير صالح' });
          return;
        }
        if (typeof req.body?.isActive !== 'boolean') {
          res.status(400).json({ error: 'قيمة الحالة غير صالحة' });
          return;
        }
        const isActive = req.body.isActive;

        const [updated] = await db
          .update(profiles)
          .set({ isActive, updatedAt: new Date() })
          .where(eq(profiles.id, targetId))
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'المستخدم غير موجود' });
          return;
        }

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: isActive ? 'provider.approve' : 'provider.suspend',
          targetType: 'profile',
          targetId: updated.id,
          details: { email: updated.email, role: updated.role, isActive },
        });

        res.json({ user: sanitizeProfile(updated) });
      } catch (err) {
        console.error('PATCH /api/admin/users/:id/status error:', err);
        res.status(500).json({ error: 'تعذر تحديث حالة المستخدم' });
      }
    }
  );

  app.post(
    '/api/admin/providers/:id/approve',
    requireStaffAuth,
    requirePermission('providers.approve'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const providerId = Number(req.params.id);
        if (!Number.isInteger(providerId) || providerId <= 0) {
          res.status(400).json({ error: 'معرف مقدم الخدمة غير صالح' });
          return;
        }
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.id, providerId))
          .limit(1);
        const prov = provRows[0];
        if (!prov) {
          res.status(404).json({ error: 'مقدم الخدمة غير موجود' });
          return;
        }

        await db
          .update(profiles)
          .set({ isActive: true, updatedAt: new Date() })
          .where(eq(profiles.id, prov.profileId));
        const [updatedProv] = await db
          .update(providers)
          .set({ acceptingRequests: true, updatedAt: new Date() })
          .where(eq(providers.id, prov.id))
          .returning();

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'provider.approve',
          targetType: 'provider',
          targetId: prov.id,
          details: { profileId: prov.profileId },
        });

        res.json({ provider: updatedProv });
      } catch (err) {
        console.error('POST /api/admin/providers/:id/approve error:', err);
        res.status(500).json({ error: 'تعذر اعتماد مقدم الخدمة' });
      }
    }
  );

  app.patch(
    '/api/admin/providers/:id',
    requireStaffAuth,
    requirePermission('providers.edit'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const providerId = Number(req.params.id);
        if (!Number.isInteger(providerId) || providerId <= 0) {
          res.status(400).json({ error: 'معرف مقدم الخدمة غير صالح' });
          return;
        }
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.id, providerId))
          .limit(1);
        const prov = provRows[0];
        if (!prov) {
          res.status(404).json({ error: 'مقدم الخدمة غير موجود' });
          return;
        }

        const { primaryProfession, city, area, yearsExperience, acceptingRequests, bio } =
          req.body as Record<string, unknown>;

        const nextProf =
          primaryProfession !== undefined
            ? String(primaryProfession).trim()
            : prov.primaryProfession;
        const nextCity = city !== undefined ? String(city).trim() : prov.city;
        const nextArea = area !== undefined ? String(area).trim() : prov.area;

        if (!nextProf || !nextCity || !nextArea) {
          res.status(400).json({ error: 'المهنة والمدينة والمنطقة مطلوبة ولا يمكن تركها فارغة' });
          return;
        }

        const [updated] = await db
          .update(providers)
          .set({
            primaryProfession: nextProf,
            city: nextCity,
            area: nextArea,
            yearsExperience:
              yearsExperience !== undefined
                ? Math.max(0, Math.min(60, Number(yearsExperience) || 0))
                : prov.yearsExperience,
            acceptingRequests:
              typeof acceptingRequests === 'boolean' ? acceptingRequests : prov.acceptingRequests,
            bio: bio !== undefined ? String(bio).trim() : prov.bio,
            updatedAt: new Date(),
          })
          .where(eq(providers.id, prov.id))
          .returning();

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'provider.edit',
          targetType: 'provider',
          targetId: prov.id,
          details: { primaryProfession, city, area, yearsExperience, acceptingRequests },
        });

        res.json({ provider: updated });
      } catch (err) {
        console.error('PATCH /api/admin/providers/:id error:', err);
        res.status(500).json({ error: 'تعذر تعديل بيانات مقدم الخدمة' });
      }
    }
  );

  app.get(
    '/api/admin/requests',
    requireStaffAuth,
    requirePermission('requests.view'),
    async (_req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const reqRows = await db
          .select({
            request: serviceRequests,
            seekerName: profiles.fullName,
            seekerEmail: profiles.email,
          })
          .from(serviceRequests)
          .leftJoin(profiles, eq(serviceRequests.seekerProfileId, profiles.id))
          .orderBy(desc(serviceRequests.createdAt));

        const formattedReqs = await attachMatchesToRequests(reqRows.map((r) => r.request));
        const results = formattedReqs.map((full, idx) => {
          const r = reqRows[idx]!;
          return {
            ...full,
            seekerName: r.seekerName || r.request.guestName || 'طالب خدمة (بدون تسجيل)',
            seekerEmail: r.seekerEmail || r.request.guestContact || 'طلب مباشر عبر المحادثة',
          };
        });
        res.json({ requests: results });
      } catch (err) {
        console.error('GET /api/admin/requests error:', err);
        res.status(500).json({ error: 'تعذر جلب طلبات المنصة' });
      }
    }
  );

  app.patch(
    '/api/admin/requests/:id/status',
    requireStaffAuth,
    requirePermission('requests.update_status'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const requestId = Number(req.params.id);
        const nextStatus = String(req.body?.status || '').trim();
        const allowedStatuses = [
          'new',
          'analyzing',
          'searching',
          'matched',
          'confirmed',
          'needs_clarification',
          'nearby_city_suggested',
          'no_available_provider',
          'no_suitable_provider',
          'analysis_failed',
          'closed',
        ];
        if (!Number.isInteger(requestId) || requestId <= 0 || !allowedStatuses.includes(nextStatus)) {
          res.status(400).json({ error: 'بيانات الحالة غير صالحة' });
          return;
        }

        const [updated] = await db
          .update(serviceRequests)
          .set({ status: nextStatus, updatedAt: new Date() })
          .where(eq(serviceRequests.id, requestId))
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'request.update_status',
          targetType: 'service_request',
          targetId: updated.id,
          details: { status: nextStatus },
        });

        res.json({ request: updated });
      } catch (err) {
        console.error('PATCH /api/admin/requests/:id/status error:', err);
        res.status(500).json({ error: 'تعذر تحديث حالة الطلب' });
      }
    }
  );

  app.post(
    '/api/admin/requests/:id/reply',
    requireStaffAuth,
    requirePermission('requests.reply'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const requestId = Number(req.params.id);
        const message = String(req.body?.message || '').trim();
        if (!Number.isInteger(requestId) || requestId <= 0 || message.length < 2) {
          res.status(400).json({ error: 'يرجى كتابة نص الرد على العميل' });
          return;
        }

        const rows = await db
          .select()
          .from(serviceRequests)
          .where(eq(serviceRequests.id, requestId))
          .limit(1);
        const record = rows[0];
        if (!record) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        const appendedDetails = record.additionalDetails
          ? `${record.additionalDetails}\n[رد الإدارة]: ${message}`
          : `[رد الإدارة]: ${message}`;

        await db
          .update(serviceRequests)
          .set({ additionalDetails: appendedDetails, updatedAt: new Date() })
          .where(eq(serviceRequests.id, record.id));

        if (record.seekerProfileId) {
          await notifyProfile({
            profileId: record.seekerProfileId,
            title: 'رد جديد من فريق بوصلة بخصوص طلبك',
            message,
            type: 'info',
            relatedRequestId: record.id,
          });
        }

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'request.reply',
          targetType: 'service_request',
          targetId: record.id,
          details: { message },
        });

        res.json({ ok: true });
      } catch (err) {
        console.error('POST /api/admin/requests/:id/reply error:', err);
        res.status(500).json({ error: 'تعذر إرسال الرد على الطلب' });
      }
    }
  );

  app.patch(
    '/api/admin/requests/:id',
    requireStaffAuth,
    requirePermission('requests.edit'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const requestId = Number(req.params.id);
        if (!Number.isInteger(requestId) || requestId <= 0) {
          res.status(400).json({ error: 'معرف الطلب غير صالح' });
          return;
        }
        const rows = await db
          .select()
          .from(serviceRequests)
          .where(eq(serviceRequests.id, requestId))
          .limit(1);
        const existing = rows[0];
        if (!existing) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        const { extractedService, city, area, additionalDetails } = req.body as {
          extractedService?: string;
          city?: string;
          area?: string;
          additionalDetails?: string;
        };

        const [updated] = await db
          .update(serviceRequests)
          .set({
            extractedService:
              extractedService !== undefined
                ? String(extractedService).trim() || null
                : existing.extractedService,
            city: city !== undefined ? String(city).trim() || 'غير محدد' : existing.city,
            area: area !== undefined ? String(area).trim() || null : existing.area,
            additionalDetails:
              additionalDetails !== undefined
                ? String(additionalDetails).trim() || null
                : existing.additionalDetails,
            updatedAt: new Date(),
          })
          .where(eq(serviceRequests.id, existing.id))
          .returning();

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'request.edit',
          targetType: 'service_request',
          targetId: existing.id,
          details: { extractedService, city, area },
        });

        res.json({ request: updated });
      } catch (err) {
        console.error('PATCH /api/admin/requests/:id error:', err);
        res.status(500).json({ error: 'تعذر تعديل الطلب' });
      }
    }
  );

  app.delete(
    '/api/admin/requests/:id',
    requireStaffAuth,
    requirePermission('requests.delete'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const requestId = Number(req.params.id);
        if (!Number.isInteger(requestId) || requestId <= 0) {
          res.status(400).json({ error: 'معرف الطلب غير صالح' });
          return;
        }

        const [deleted] = await db
          .delete(serviceRequests)
          .where(eq(serviceRequests.id, requestId))
          .returning();

        if (!deleted) {
          res.status(404).json({ error: 'الطلب غير موجود' });
          return;
        }

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'request.delete',
          targetType: 'service_request',
          targetId: deleted.id,
          details: { requestUuid: deleted.requestUuid },
        });

        res.json({ ok: true });
      } catch (err) {
        console.error('DELETE /api/admin/requests/:id error:', err);
        res.status(500).json({ error: 'تعذر حذف الطلب' });
      }
    }
  );

  app.get(
    '/api/admin/integrations',
    requireStaffAuth,
    requirePermission('settings.manage'),
    async (_req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const config = await getIntegrationConfig();
        const logs = await db
          .select()
          .from(automationLogs)
          .orderBy(desc(automationLogs.createdAt))
          .limit(50);

        res.json({
          config,
          logs,
        });
      } catch (err) {
        console.error('GET /api/admin/integrations error:', err);
        res.status(500).json({ error: 'تعذر تحميل إعدادات التكامل' });
      }
    }
  );

  app.put(
    '/api/admin/integrations',
    requireStaffAuth,
    requirePermission('settings.manage'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const { n8nEnabled, n8nWebhookUrl, geminiEnabled } = req.body as {
          n8nEnabled?: boolean;
          n8nWebhookUrl?: string | null;
          geminiEnabled?: boolean;
        };

        const cleanUrl = n8nWebhookUrl ? n8nWebhookUrl.trim() : null;
        if (cleanUrl) {
          const check = validateExternalWebhookUrl(cleanUrl);
          if (!check.valid) {
            res.status(400).json({ error: check.reason });
            return;
          }
        }

        await db
          .insert(integrationSettings)
          .values({
            key: 'default',
            n8nEnabled: Boolean(n8nEnabled),
            n8nWebhookUrl: cleanUrl,
            geminiEnabled: geminiEnabled ?? true,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: integrationSettings.key,
            set: {
              n8nEnabled: Boolean(n8nEnabled),
              n8nWebhookUrl: cleanUrl,
              geminiEnabled: geminiEnabled ?? true,
              updatedAt: new Date(),
            },
          });

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'settings.update',
          targetType: 'integration_settings',
          targetId: 'default',
          details: { n8nEnabled: Boolean(n8nEnabled), geminiEnabled: geminiEnabled ?? true },
        });

        const updatedConfig = await getIntegrationConfig();
        res.json({ config: updatedConfig });
      } catch (err) {
        console.error('PUT /api/admin/integrations error:', err);
        res.status(500).json({ error: 'تعذر حفظ إعدادات التكامل' });
      }
    }
  );

  app.post(
    '/api/admin/integrations/test-n8n',
    requireStaffAuth,
    requirePermission('settings.manage'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      const config = await getIntegrationConfig();
      if (!config.n8nWebhookUrl) {
        res.status(400).json({ error: 'لم يتم إدخال رابط Webhook الخاص بـ n8n بعد' });
        return;
      }
      const check = validateExternalWebhookUrl(config.n8nWebhookUrl);
      if (!check.valid) {
        res.status(400).json({ error: check.reason });
        return;
      }

      const opUuid = crypto.randomUUID();
      try {
        const response = await fetch(config.n8nWebhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(process.env.N8N_WEBHOOK_SECRET
              ? { 'x-bawsala-secret': process.env.N8N_WEBHOOK_SECRET }
              : {}),
          },
          body: JSON.stringify({
            event: 'bawsala_connection_test',
            operation_uuid: opUuid,
            timestamp: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(8000),
        });

        await db.insert(automationLogs).values({
          operationUuid: opUuid,
          source: 'n8n',
          eventType: 'connection_test',
          status: response.ok ? 'success' : 'failed',
          responseSummary: { httpStatus: response.status },
          errorMessage: response.ok ? null : `HTTP ${response.status}`,
        });

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'settings.test_n8n',
          targetType: 'integration_settings',
          targetId: 'default',
          details: { httpStatus: response.status, ok: response.ok },
        });

        if (!response.ok) {
          res.status(502).json({ error: `استجاب n8n برمز خطأ (${response.status})` });
          return;
        }
        res.json({ ok: true, status: response.status });
      } catch {
        await db.insert(automationLogs).values({
          operationUuid: opUuid,
          source: 'n8n',
          eventType: 'connection_test',
          status: 'failed',
          errorMessage: 'تعذر الاتصال بخادم n8n',
        });
        res.status(502).json({ error: 'تعذر الوصول إلى خادم n8n في الرابط المحدد' });
      }
    }
  );

  // ==================== STAFF MANAGEMENT & AUDIT LOGS (OWNER ONLY) ====================

  app.get(
    '/api/admin/staff',
    requireStaffAuth,
    requirePermission('staff.manage'),
    async (_req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const members = await db
          .select()
          .from(staffMembers)
          .orderBy(desc(staffMembers.createdAt));
        res.json({ staff: members });
      } catch (err) {
        console.error('GET /api/admin/staff error:', err);
        res.status(500).json({ error: 'تعذر جلب قائمة فريق الإدارة' });
      }
    }
  );

  app.post(
    '/api/admin/staff',
    requireStaffAuth,
    requirePermission('staff.manage'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const { email, displayName, role } = req.body as {
          email?: string;
          displayName?: string;
          role?: string;
        };

        const cleanEmail = String(email || '').trim().toLowerCase();
        const cleanName = String(displayName || '').trim();
        const cleanRole = String(role || '').trim();

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          res.status(400).json({ error: 'صيغة البريد الإلكتروني غير صحيحة' });
          return;
        }
        if (cleanName.length < 2) {
          res.status(400).json({ error: 'يرجى إدخال اسم العضو' });
          return;
        }
        if (cleanRole !== 'manager' && cleanRole !== 'supervisor') {
          res.status(400).json({ error: 'الدور المسموح به عند الإضافة هو مدير أو مشرف فقط' });
          return;
        }

        const existing = await db
          .select({ id: staffMembers.id })
          .from(staffMembers)
          .where(eq(staffMembers.email, cleanEmail))
          .limit(1);

        if (existing[0]) {
          res.status(409).json({ error: 'هذا البريد مضاف مسبقاً في فريق الإدارة' });
          return;
        }

        const [created] = await db
          .insert(staffMembers)
          .values({
            email: cleanEmail,
            displayName: cleanName,
            role: cleanRole,
            status: 'active',
            invitedBy: req.staffMember!.id,
          })
          .returning();

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'staff.invite',
          targetType: 'staff_member',
          targetId: created!.id,
          details: { email: cleanEmail, displayName: cleanName, role: cleanRole },
        });

        res.status(201).json({ member: created });
      } catch (err) {
        console.error('POST /api/admin/staff error:', err);
        res.status(500).json({ error: 'تعذر إضافة عضو الفريق' });
      }
    }
  );

  app.patch(
    '/api/admin/staff/:id',
    requireStaffAuth,
    requirePermission('staff.manage'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const targetId = String(req.params.id || '').trim();
        if (!/^[0-9a-f-]{36}$/i.test(targetId)) {
          res.status(400).json({ error: 'معرف العضو غير صالح' });
          return;
        }

        const existingRows = await db
          .select()
          .from(staffMembers)
          .where(eq(staffMembers.id, targetId))
          .limit(1);
        const target = existingRows[0];
        if (!target) {
          res.status(404).json({ error: 'عضو الفريق غير موجود' });
          return;
        }

        if (target.role === 'owner') {
          res.status(403).json({ error: 'لا يمكن تعديل دور المالك أو تعليقه أو حذفه' });
          return;
        }

        if (target.id === req.staffMember!.id) {
          res.status(403).json({ error: 'لا يمكنك تعديل دورك أو حالة حسابك بنفسك' });
          return;
        }

        const { role, status, displayName } = req.body as {
          role?: string;
          status?: string;
          displayName?: string;
        };

        if (role !== undefined && role !== 'manager' && role !== 'supervisor') {
          res.status(400).json({ error: 'لا يمكن تعيين أو الترقية إلى دور المالك' });
          return;
        }

        if (status !== undefined && status !== 'active' && status !== 'suspended') {
          res.status(400).json({ error: 'الحالة غير صالحة' });
          return;
        }

        const nextRole = role ?? target.role;
        const nextStatus = status ?? target.status;
        const nextName =
          displayName !== undefined && displayName.trim().length >= 2
            ? displayName.trim()
            : target.displayName;

        if (!isAdminRole(nextRole)) {
          res.status(400).json({ error: 'الدور غير صالح' });
          return;
        }

        const [updated] = await db
          .update(staffMembers)
          .set({
            role: nextRole,
            status: nextStatus,
            displayName: nextName,
            updatedAt: new Date(),
          })
          .where(eq(staffMembers.id, target.id))
          .returning();

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action:
            status !== undefined && status !== target.status
              ? status === 'suspended'
                ? 'staff.suspend'
                : 'staff.activate'
              : 'staff.update',
          targetType: 'staff_member',
          targetId: target.id,
          details: {
            previousRole: target.role,
            newRole: nextRole,
            previousStatus: target.status,
            newStatus: nextStatus,
          },
        });

        res.json({ member: updated });
      } catch (err) {
        console.error('PATCH /api/admin/staff/:id error:', err);
        res.status(500).json({ error: 'تعذر تحديث بيانات عضو الفريق' });
      }
    }
  );

  app.get(
    '/api/admin/audit-logs',
    requireStaffAuth,
    requirePermission('audit.view'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const actorFilter = String(req.query.actorStaffId || '').trim();
        const hasValidUuid = /^[0-9a-f-]{36}$/i.test(actorFilter);

        const logsQuery = db
          .select({
            id: auditLogs.id,
            actorStaffId: auditLogs.actorStaffId,
            action: auditLogs.action,
            targetType: auditLogs.targetType,
            targetId: auditLogs.targetId,
            details: auditLogs.details,
            createdAt: auditLogs.createdAt,
            actorName: staffMembers.displayName,
            actorEmail: staffMembers.email,
            actorRole: staffMembers.role,
          })
          .from(auditLogs)
          .leftJoin(staffMembers, eq(auditLogs.actorStaffId, staffMembers.id));

        const rows = hasValidUuid
          ? await logsQuery
              .where(eq(auditLogs.actorStaffId, actorFilter))
              .orderBy(desc(auditLogs.createdAt))
              .limit(100)
          : await logsQuery.orderBy(desc(auditLogs.createdAt)).limit(100);

        res.json({ logs: rows });
      } catch (err) {
        console.error('GET /api/admin/audit-logs error:', err);
        res.status(500).json({ error: 'تعذر جلب سجل النشاط' });
      }
    }
  );

  // ==================== COMPLAINTS & ADMIN INTERNAL TEAM CHAT ====================

  const formatPublicComplaintMessage = (m: typeof complaintMessages.$inferSelect) => ({
    id: m.id,
    complaintId: m.complaintId,
    senderType: m.senderType as 'user' | 'staff',
    senderDisplayName: m.senderType === 'staff' ? 'إدارة الموقع' : m.senderDisplayName,
    body: m.body,
    createdAt: m.createdAt.toISOString(),
  });

  const formatAdminComplaintMessage = (m: typeof complaintMessages.$inferSelect) => ({
    id: m.id,
    complaintId: m.complaintId,
    senderType: m.senderType as 'user' | 'staff',
    staffMemberId: m.staffMemberId,
    senderDisplayName: m.senderDisplayName,
    senderRole: m.senderRole,
    body: m.body,
    createdAt: m.createdAt.toISOString(),
  });

  app.get('/api/public/complaints', async (req: Request, res: Response) => {
    try {
      const auth = await resolveOptionalAuth(req);
      const guestId = resolveGuestId(req);
      const ticketCodeQuery = String(req.query.ticketCode || '')
        .trim()
        .toUpperCase();

      if (ticketCodeQuery) {
        const rows = await db
          .select()
          .from(complaints)
          .where(eq(complaints.ticketCode, ticketCodeQuery))
          .limit(1);
        const ticket = rows[0];
        if (!ticket) {
          res.status(404).json({ error: 'لم يتم العثور على شكوى بهذا الرمز' });
          return;
        }
        const msgs = await db
          .select()
          .from(complaintMessages)
          .where(eq(complaintMessages.complaintId, ticket.id))
          .orderBy(asc(complaintMessages.createdAt), asc(complaintMessages.id));

        res.json({
          complaint: {
            id: ticket.id,
            ticketCode: ticket.ticketCode,
            reporterName: ticket.reporterName,
            reporterContact: ticket.reporterContact,
            subject: ticket.subject,
            relatedRequestUuid: ticket.relatedRequestUuid,
            status: ticket.status,
            createdAt: ticket.createdAt.toISOString(),
            updatedAt: ticket.updatedAt.toISOString(),
            messages: msgs.map(formatPublicComplaintMessage),
          },
        });
        return;
      }

      const conditions = [];
      if (auth?.profile) {
        conditions.push(eq(complaints.profileId, auth.profile.id));
      }
      if (guestId) {
        conditions.push(eq(complaints.guestSessionId, guestId));
      }

      if (conditions.length === 0) {
        res.json({ complaints: [] });
        return;
      }

      const ticketRows = await db
        .select()
        .from(complaints)
        .where(conditions.length === 1 ? conditions[0] : or(...conditions))
        .orderBy(desc(complaints.updatedAt))
        .limit(50);

      const ticketIds = ticketRows.map((t) => t.id);
      const allMsgs =
        ticketIds.length > 0
          ? await db
              .select()
              .from(complaintMessages)
              .where(inArray(complaintMessages.complaintId, ticketIds))
              .orderBy(asc(complaintMessages.createdAt), asc(complaintMessages.id))
          : [];

      const msgsByTicket = new Map<number, ReturnType<typeof formatPublicComplaintMessage>[]>();
      for (const m of allMsgs) {
        const list = msgsByTicket.get(m.complaintId) || [];
        list.push(formatPublicComplaintMessage(m));
        msgsByTicket.set(m.complaintId, list);
      }

      res.json({
        complaints: ticketRows.map((t) => ({
          id: t.id,
          ticketCode: t.ticketCode,
          reporterName: t.reporterName,
          reporterContact: t.reporterContact,
          subject: t.subject,
          relatedRequestUuid: t.relatedRequestUuid,
          status: t.status,
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
          messages: msgsByTicket.get(t.id) || [],
        })),
      });
    } catch (err) {
      console.error('GET /api/public/complaints error:', err);
      res.status(500).json({ error: 'تعذر تحميل الشكاوى' });
    }
  });

  app.post('/api/public/complaints', async (req: Request, res: Response) => {
    try {
      const auth = await resolveOptionalAuth(req);
      let guestId = resolveGuestId(req);
      if (!guestId) {
        guestId = `guest_${crypto.randomUUID()}`;
      }
      setGuestCookie(req, res, guestId);

      const {
        reporterName,
        reporterContact,
        subject,
        message,
        relatedRequestUuid,
      } = req.body as {
        reporterName?: string;
        reporterContact?: string;
        subject?: string;
        message?: string;
        relatedRequestUuid?: string;
      };

      const cleanSubject = String(subject || '').trim().slice(0, 160);
      const cleanMessage = String(message || '').trim().slice(0, 3000);
      const cleanName = String(reporterName || auth?.profile.fullName || '')
        .trim()
        .slice(0, 120);
      const cleanContact = reporterContact
        ? String(reporterContact).trim().slice(0, 160) || null
        : auth?.profile.phone || auth?.profile.email || null;
      const cleanReqUuid = relatedRequestUuid
        ? String(relatedRequestUuid).trim().slice(0, 80) || null
        : null;

      if (cleanName.length < 2) {
        res.status(400).json({ error: 'يرجى إدخال الاسم الكامل' });
        return;
      }
      if (cleanSubject.length < 3) {
        res.status(400).json({ error: 'يرجى كتابة عنوان واضح للشكوى (3 أحرف على الأقل)' });
        return;
      }
      if (cleanMessage.length < 3) {
        res.status(400).json({ error: 'يرجى كتابة تفاصيل الشكوى' });
        return;
      }

      const ticketCode = `CMP-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

      const [createdTicket] = await db
        .insert(complaints)
        .values({
          ticketCode,
          profileId: auth?.profile.id ?? null,
          guestSessionId: guestId,
          reporterName: cleanName,
          reporterContact: cleanContact,
          subject: cleanSubject,
          relatedRequestUuid: cleanReqUuid,
          status: 'open',
        })
        .returning();

      const [firstMsg] = await db
        .insert(complaintMessages)
        .values({
          complaintId: createdTicket!.id,
          senderType: 'user',
          staffMemberId: null,
          senderDisplayName: cleanName,
          senderRole: null,
          body: cleanMessage,
        })
        .returning();

      broadcastComplaintCreatedToStaff({
        id: createdTicket!.id,
        ticketCode: createdTicket!.ticketCode,
        profileId: createdTicket!.profileId,
        reporterName: createdTicket!.reporterName,
        reporterContact: createdTicket!.reporterContact,
        subject: createdTicket!.subject,
        relatedRequestUuid: createdTicket!.relatedRequestUuid,
        status: createdTicket!.status,
        createdAt: createdTicket!.createdAt.toISOString(),
        updatedAt: createdTicket!.updatedAt.toISOString(),
        messages: [formatAdminComplaintMessage(firstMsg!)],
      });

      await notifyAllActiveStaff({
        title: 'إشعار شكوى جديدة',
        message: `${cleanName}: ${cleanSubject} (${createdTicket!.ticketCode})`,
        type: 'complaint',
        ticketCode: createdTicket!.ticketCode,
        complaintId: createdTicket!.id,
      });

      res.status(201).json({
        complaint: {
          id: createdTicket!.id,
          ticketCode: createdTicket!.ticketCode,
          reporterName: createdTicket!.reporterName,
          reporterContact: createdTicket!.reporterContact,
          subject: createdTicket!.subject,
          relatedRequestUuid: createdTicket!.relatedRequestUuid,
          status: createdTicket!.status,
          createdAt: createdTicket!.createdAt.toISOString(),
          updatedAt: createdTicket!.updatedAt.toISOString(),
          messages: [formatPublicComplaintMessage(firstMsg!)],
        },
        guestToken: signGuestId(guestId),
      });
    } catch (err) {
      console.error('POST /api/public/complaints error:', err);
      res.status(500).json({ error: 'تعذر إرسال الشكوى حالياً' });
    }
  });

  app.post('/api/public/complaints/:ticketCode/messages', async (req: Request, res: Response) => {
    try {
      const code = String(req.params.ticketCode || '')
        .trim()
        .toUpperCase();
      if (!code) {
        res.status(400).json({ error: 'رمز الشكوى غير صالح' });
        return;
      }

      const auth = await resolveOptionalAuth(req);
      const guestId = resolveGuestId(req);

      const rows = await db
        .select()
        .from(complaints)
        .where(eq(complaints.ticketCode, code))
        .limit(1);
      const ticket = rows[0];
      if (!ticket) {
        res.status(404).json({ error: 'الشكوى غير موجودة' });
        return;
      }

      const trackingCodeBody = String(req.body?.trackingCode || '')
        .trim()
        .toUpperCase();
      const ownsTicket =
        (auth?.profile && ticket.profileId === auth.profile.id) ||
        (guestId && ticket.guestSessionId === guestId) ||
        (trackingCodeBody && trackingCodeBody === ticket.ticketCode);

      if (!ownsTicket) {
        res.status(403).json({ error: 'غير مصرح بإرسال رسائل في هذه الشكوى' });
        return;
      }

      if (ticket.status === 'closed') {
        res.status(400).json({ error: 'تم إغلاق هذه الشكوى؛ يمكنك فتح شكوى جديدة' });
        return;
      }

      const bodyText = String(req.body?.body || '')
        .trim()
        .slice(0, 3000);
      if (!bodyText) {
        res.status(400).json({ error: 'يرجى كتابة نص الرسالة' });
        return;
      }

      const [inserted] = await db
        .insert(complaintMessages)
        .values({
          complaintId: ticket.id,
          senderType: 'user',
          staffMemberId: null,
          senderDisplayName: ticket.reporterName,
          senderRole: null,
          body: bodyText,
        })
        .returning();

      const nextStatus = ticket.status === 'resolved' ? 'open' : ticket.status;
      const now = new Date();
      await db
        .update(complaints)
        .set({ status: nextStatus, updatedAt: now })
        .where(eq(complaints.id, ticket.id));

      broadcastComplaintMessage(ticket.ticketCode, formatAdminComplaintMessage(inserted!));
      if (nextStatus !== ticket.status) {
        broadcastComplaintStatus(ticket.ticketCode, nextStatus, now.toISOString());
      }

      await notifyAllActiveStaff({
        title: 'رسالة جديدة على شكوى',
        message: `${ticket.reporterName} (${ticket.ticketCode}): ${bodyText.slice(0, 80)}`,
        type: 'complaint_message',
        ticketCode: ticket.ticketCode,
        complaintId: ticket.id,
      });

      res.status(201).json({
        message: formatPublicComplaintMessage(inserted!),
        status: nextStatus,
      });
    } catch (err) {
      console.error('POST /api/public/complaints/:ticketCode/messages error:', err);
      res.status(500).json({ error: 'تعذر إرسال الرسالة' });
    }
  });

  app.get(
    '/api/admin/complaints',
    requireStaffAuth,
    requirePermission('complaints.view'),
    async (_req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const ticketRows = await db
          .select()
          .from(complaints)
          .orderBy(desc(complaints.updatedAt))
          .limit(100);

        const ticketIds = ticketRows.map((t) => t.id);
        const allMsgs =
          ticketIds.length > 0
            ? await db
                .select()
                .from(complaintMessages)
                .where(inArray(complaintMessages.complaintId, ticketIds))
                .orderBy(asc(complaintMessages.createdAt), asc(complaintMessages.id))
            : [];

        const msgsByTicket = new Map<number, ReturnType<typeof formatAdminComplaintMessage>[]>();
        for (const m of allMsgs) {
          const list = msgsByTicket.get(m.complaintId) || [];
          list.push(formatAdminComplaintMessage(m));
          msgsByTicket.set(m.complaintId, list);
        }

        res.json({
          complaints: ticketRows.map((t) => ({
            id: t.id,
            ticketCode: t.ticketCode,
            profileId: t.profileId,
            reporterName: t.reporterName,
            reporterContact: t.reporterContact,
            subject: t.subject,
            relatedRequestUuid: t.relatedRequestUuid,
            status: t.status,
            createdAt: t.createdAt.toISOString(),
            updatedAt: t.updatedAt.toISOString(),
            messages: msgsByTicket.get(t.id) || [],
          })),
        });
      } catch (err) {
        console.error('GET /api/admin/complaints error:', err);
        res.status(500).json({ error: 'تعذر تحميل قائمة الشكاوى' });
      }
    }
  );

  app.post(
    '/api/admin/complaints/:id/messages',
    requireStaffAuth,
    requirePermission('complaints.reply'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const complaintId = Number(req.params.id);
        if (!Number.isInteger(complaintId) || complaintId <= 0) {
          res.status(400).json({ error: 'معرف الشكوى غير صالح' });
          return;
        }

        const bodyText = String(req.body?.body || '')
          .trim()
          .slice(0, 3000);
        if (!bodyText) {
          res.status(400).json({ error: 'يرجى كتابة نص الرد' });
          return;
        }

        const rows = await db
          .select()
          .from(complaints)
          .where(eq(complaints.id, complaintId))
          .limit(1);
        const ticket = rows[0];
        if (!ticket) {
          res.status(404).json({ error: 'الشكوى غير موجودة' });
          return;
        }

        if (ticket.status === 'closed') {
          res.status(400).json({ error: 'الشكوى مغلقة؛ غيّر حالتها أولاً لإرسال رد جديد' });
          return;
        }

        const staff = req.staffMember!;
        const [inserted] = await db
          .insert(complaintMessages)
          .values({
            complaintId: ticket.id,
            senderType: 'staff',
            staffMemberId: staff.id,
            senderDisplayName: staff.displayName,
            senderRole: staff.role,
            body: bodyText,
          })
          .returning();

        const nextStatus = ticket.status === 'open' ? 'in_progress' : ticket.status;
        const now = new Date();
        await db
          .update(complaints)
          .set({ status: nextStatus, updatedAt: now })
          .where(eq(complaints.id, ticket.id));

        await recordAuditLog({
          actorStaffId: staff.id,
          action: 'complaint.reply',
          targetType: 'complaint',
          targetId: ticket.ticketCode,
          details: { bodyPreview: bodyText.slice(0, 120) },
        });

        const formatted = formatAdminComplaintMessage(inserted!);
        broadcastComplaintMessage(ticket.ticketCode, formatted);
        if (nextStatus !== ticket.status) {
          broadcastComplaintStatus(ticket.ticketCode, nextStatus, now.toISOString());
        }

        if (ticket.profileId) {
          void sendPushToProfile(ticket.profileId, {
            title: 'رد جديد من إدارة الموقع',
            body: `${ticket.ticketCode}: ${bodyText.slice(0, 90)}`,
            url: `/complaints?ticket=${encodeURIComponent(ticket.ticketCode)}`,
            tag: `bawsala-complaint-reply-${ticket.ticketCode}`,
          });
        }

        res.status(201).json({
          message: formatted,
          status: nextStatus,
        });
      } catch (err) {
        console.error('POST /api/admin/complaints/:id/messages error:', err);
        res.status(500).json({ error: 'تعذر إرسال الرد على الشكوى' });
      }
    }
  );

  app.patch(
    '/api/admin/complaints/:id/status',
    requireStaffAuth,
    requirePermission('complaints.reply'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const complaintId = Number(req.params.id);
        if (!Number.isInteger(complaintId) || complaintId <= 0) {
          res.status(400).json({ error: 'معرف الشكوى غير صالح' });
          return;
        }

        const status = String(req.body?.status || '').trim();
        if (!['open', 'in_progress', 'resolved', 'closed'].includes(status)) {
          res.status(400).json({ error: 'حالة الشكوى غير صالحة' });
          return;
        }

        const rows = await db
          .select()
          .from(complaints)
          .where(eq(complaints.id, complaintId))
          .limit(1);
        const ticket = rows[0];
        if (!ticket) {
          res.status(404).json({ error: 'الشكوى غير موجودة' });
          return;
        }

        const now = new Date();
        await db
          .update(complaints)
          .set({ status, updatedAt: now })
          .where(eq(complaints.id, ticket.id));

        await recordAuditLog({
          actorStaffId: req.staffMember!.id,
          action: 'complaint.status_update',
          targetType: 'complaint',
          targetId: ticket.ticketCode,
          details: { previousStatus: ticket.status, newStatus: status },
        });

        broadcastComplaintStatus(ticket.ticketCode, status, now.toISOString());
        res.json({
          ok: true,
          status,
          updatedAt: now.toISOString(),
          complaint: {
            id: ticket.id,
            status,
            updatedAt: now.toISOString(),
          },
        });
      } catch (err) {
        console.error('PATCH /api/admin/complaints/:id/status error:', err);
        res.status(500).json({ error: 'تعذر تحديث حالة الشكوى' });
      }
    }
  );

  app.get(
    '/api/admin/notifications',
    requireStaffAuth,
    requirePermission('complaints.view'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const rows = await db
          .select()
          .from(staffNotifications)
          .where(eq(staffNotifications.staffMemberId, req.staffMember!.id))
          .orderBy(desc(staffNotifications.createdAt), desc(staffNotifications.id))
          .limit(60);

        res.json({
          notifications: rows.map((r) => ({
            id: r.id,
            staffMemberId: r.staffMemberId,
            title: r.title,
            message: r.message,
            type: r.type,
            ticketCode: r.ticketCode,
            complaintId: r.complaintId,
            isRead: r.isRead,
            createdAt: r.createdAt.toISOString(),
          })),
        });
      } catch (err) {
        console.error('GET /api/admin/notifications error:', err);
        res.status(500).json({ error: 'تعذر تحميل إشعارات الإدارة' });
      }
    }
  );

  app.patch(
    '/api/admin/notifications/:id/read',
    requireStaffAuth,
    requirePermission('complaints.view'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          res.status(400).json({ error: 'معرف الإشعار غير صالح' });
          return;
        }
        await db
          .update(staffNotifications)
          .set({ isRead: true })
          .where(
            and(
              eq(staffNotifications.id, id),
              eq(staffNotifications.staffMemberId, req.staffMember!.id)
            )
          );
        res.json({ ok: true });
      } catch (err) {
        console.error('PATCH /api/admin/notifications/:id/read error:', err);
        res.status(500).json({ error: 'تعذر تحديث الإشعار' });
      }
    }
  );

  app.post(
    '/api/admin/notifications/read-all',
    requireStaffAuth,
    requirePermission('complaints.view'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        await db
          .update(staffNotifications)
          .set({ isRead: true })
          .where(eq(staffNotifications.staffMemberId, req.staffMember!.id));
        res.json({ ok: true });
      } catch (err) {
        console.error('POST /api/admin/notifications/read-all error:', err);
        res.status(500).json({ error: 'تعذر تحديث الإشعارات' });
      }
    }
  );

  app.get(
    '/api/admin/staff-chat',
    requireStaffAuth,
    requirePermission('staff_chat.access'),
    async (_req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const allStaff = await db
          .select({
            id: staffMembers.id,
            displayName: staffMembers.displayName,
            role: staffMembers.role,
            status: staffMembers.status,
          })
          .from(staffMembers)
          .orderBy(asc(staffMembers.createdAt));

        const recentDesc = await db
          .select({
            id: staffChatMessages.id,
            staffMemberId: staffChatMessages.staffMemberId,
            body: staffChatMessages.body,
            createdAt: staffChatMessages.createdAt,
            senderName: staffMembers.displayName,
            senderRole: staffMembers.role,
          })
          .from(staffChatMessages)
          .innerJoin(staffMembers, eq(staffChatMessages.staffMemberId, staffMembers.id))
          .orderBy(desc(staffChatMessages.createdAt), desc(staffChatMessages.id))
          .limit(150);

        const onlineStaffIds = getOnlineStaffIds();
        const roleRank: Record<string, number> = { owner: 0, manager: 1, supervisor: 2 };
        const members = allStaff
          .filter((m) => isAdminRole(m.role))
          .sort((a, b) => (roleRank[a.role] ?? 9) - (roleRank[b.role] ?? 9))
          .map((m) => ({
            id: m.id,
            displayName: m.displayName,
            role: m.role,
            status: m.status,
            isOnline: onlineStaffIds.includes(m.id),
          }));

        res.json({
          members,
          onlineStaffIds,
          messages: recentDesc.reverse().map((m) => ({
            id: m.id,
            staffMemberId: m.staffMemberId,
            senderName: m.senderName,
            senderRole: m.senderRole,
            body: m.body,
            createdAt: m.createdAt.toISOString(),
          })),
        });
      } catch (err) {
        console.error('GET /api/admin/staff-chat error:', err);
        res.status(500).json({ error: 'تعذر تحميل محادثة الفريق الإداري' });
      }
    }
  );

  app.post(
    '/api/admin/staff-chat',
    requireStaffAuth,
    requirePermission('staff_chat.access'),
    async (req: StaffAuthenticatedRequest, res: Response) => {
      try {
        const bodyText = String(req.body?.body || '')
          .trim()
          .slice(0, 3000);
        if (!bodyText) {
          res.status(400).json({ error: 'يرجى كتابة نص الرسالة' });
          return;
        }

        const staff = req.staffMember!;
        const [inserted] = await db
          .insert(staffChatMessages)
          .values({
            staffMemberId: staff.id,
            body: bodyText,
          })
          .returning();

        const payload = {
          id: inserted!.id,
          staffMemberId: staff.id,
          senderName: staff.displayName,
          senderRole: staff.role,
          body: inserted!.body,
          createdAt: inserted!.createdAt.toISOString(),
        };

        broadcastStaffChatMessage(payload);
        res.status(201).json({ message: payload });
      } catch (err) {
        console.error('POST /api/admin/staff-chat error:', err);
        res.status(500).json({ error: 'تعذر إرسال الرسالة' });
      }
    }
  );

  // ==================== N8N EXTERNAL INTEGRATION API (/api/integrations/n8n/*) ====================

  app.get('/api/integrations/n8n/providers', requireN8nSecret, async (_req: Request, res: Response) => {
    try {
      const provRows = await db
        .select({
          provider: providers,
          fullName: profiles.fullName,
          isActive: profiles.isActive,
        })
        .from(providers)
        .innerJoin(profiles, eq(providers.profileId, profiles.id))
        .where(and(eq(profiles.isActive, true), eq(profiles.role, 'provider')));

      const pIds = provRows.map((p) => p.provider.id);
      const pSkills =
        pIds.length > 0
          ? await db
              .select({
                providerId: providerSkills.providerId,
                skillName: skills.name,
                aliases: skills.aliases,
                serviceTitle: providerSkills.serviceTitle,
              })
              .from(providerSkills)
              .innerJoin(skills, eq(providerSkills.skillId, skills.id))
              .where(inArray(providerSkills.providerId, pIds))
          : [];

      res.json({
        providers: provRows.map((p) => ({
          id: p.provider.id,
          fullName: p.fullName,
          primaryProfession: p.provider.primaryProfession,
          yearsExperience: p.provider.yearsExperience,
          city: p.provider.city,
          area: p.provider.area,
          neighborhood: p.provider.neighborhood,
          acceptingRequests: p.provider.acceptingRequests,
          skills: pSkills.filter((s) => s.providerId === p.provider.id),
        })),
      });
    } catch (err) {
      console.error('n8n providers error:', err);
      res.status(500).json({ error: 'Database query failed' });
    }
  });

  app.get('/api/integrations/n8n/skills', requireN8nSecret, async (_req: Request, res: Response) => {
    try {
      const all = await db.select().from(skills);
      res.json({ skills: all });
    } catch (err) {
      console.error('n8n skills error:', err);
      res.status(500).json({ error: 'Database query failed' });
    }
  });

  app.post(
    '/api/integrations/n8n/check-availability',
    requireN8nSecret,
    async (req: Request, res: Response) => {
      try {
        const { provider_id, requested_date, requested_time } = req.body as {
          provider_id?: number;
          requested_date?: string;
          requested_time?: string;
        };
        const provId = Number(provider_id);
        const cleanDate = typeof requested_date === 'string' ? requested_date.trim() : '';
        const cleanTime = typeof requested_time === 'string' ? requested_time.trim() : '';
        if (
          !Number.isInteger(provId) ||
          provId <= 0 ||
          !isValidIsoDate(cleanDate) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanTime)
        ) {
          res.status(400).json({ error: 'Invalid parameters' });
          return;
        }
        const provRows = await db
          .select()
          .from(providers)
          .where(eq(providers.id, provId))
          .limit(1);
        const prov = provRows[0];
        if (!prov) {
          res.status(404).json({ error: 'Provider not found' });
          return;
        }
        const sched = await db
          .select()
          .from(availability)
          .where(eq(availability.providerId, prov.id));
        const confirmed = await db
          .select()
          .from(serviceRequests)
          .where(
            and(
              eq(serviceRequests.confirmedProviderId, prov.id),
              eq(serviceRequests.status, 'confirmed')
            )
          );

        const evalRes = evaluateProviderAvailability({
          acceptingRequests: prov.acceptingRequests,
          scheduleRows: sched,
          confirmedRequests: confirmed,
          targetDate: cleanDate,
          targetTime: cleanTime,
        });
        const nextSlot = evalRes.isAvailable
          ? null
          : findNextAvailableSlot({
              acceptingRequests: prov.acceptingRequests,
              scheduleRows: sched,
              confirmedRequests: confirmed,
              fromDate: cleanDate,
              fromTime: cleanTime,
            });

        res.json({
          provider_id: prov.id,
          is_available: evalRes.isAvailable,
          unavailability_reason: evalRes.reason,
          next_available_slot: nextSlot,
        });
      } catch (err) {
        console.error('n8n check-availability error:', err);
        res.status(500).json({ error: 'Availability check failed' });
      }
    }
  );

  app.post(
    '/api/integrations/n8n/analyze-callback',
    requireN8nSecret,
    async (req: Request, res: Response) => {
      try {
        const {
          operation_uuid,
          request_id,
          service,
          required_skills,
          city,
          area,
          location,
          requested_date,
          requested_time,
          needs_clarification,
          clarification_question,
          run_matching = true,
        } = req.body as {
          operation_uuid?: string;
          request_id?: string;
          service?: string;
          required_skills?: string[];
          city?: string;
          area?: string;
          location?: string;
          requested_date?: string;
          requested_time?: string;
          needs_clarification?: boolean;
          clarification_question?: string;
          run_matching?: boolean;
        };

        if (!request_id) {
          res.status(400).json({ error: 'request_id is required' });
          return;
        }

        const reqRows = await db
          .select()
          .from(serviceRequests)
          .where(eq(serviceRequests.requestUuid, String(request_id)))
          .limit(1);

        const record = reqRows[0];
        if (!record) {
          res.status(404).json({ error: 'Service request not found' });
          return;
        }

        const opUuid = operation_uuid || crypto.randomUUID();
        await db
          .insert(automationLogs)
          .values({
            operationUuid: opUuid,
            requestId: record.id,
            source: 'n8n',
            eventType: 'analyze_callback',
            status: 'success',
            payload: req.body as Record<string, unknown>,
          })
          .onConflictDoNothing();

        const applied = await applyN8nAnalysisResult({
          requestId: record.id,
          operationUuid: opUuid,
          analysis: {
            service,
            required_skills,
            city,
            area,
            location,
            requested_date,
            requested_time,
            needs_clarification,
            clarification_question,
            run_matching,
          },
        });

        if (applied.matchResult) {
          res.json({ ok: true, matchResult: applied.matchResult });
          return;
        }

        res.json({ ok: true, status: applied.status });
      } catch (err) {
        console.error('n8n analyze-callback error:', err);
        res.status(500).json({ error: 'Failed to process callback' });
      }
    }
  );

  app.post(
    '/api/integrations/n8n/run-match',
    requireN8nSecret,
    async (req: Request, res: Response) => {
      try {
        const requestUuid = String(req.body?.request_id || '');
        const reqRows = await db
          .select()
          .from(serviceRequests)
          .where(eq(serviceRequests.requestUuid, requestUuid))
          .limit(1);

        if (!reqRows[0]) {
          res.status(404).json({ error: 'Service request not found' });
          return;
        }

        const result = await runMatchingForRequest(reqRows[0].id, {
          operationUuid: req.body?.operation_uuid,
        });
        res.json({ ok: true, result });
      } catch (err) {
        console.error('n8n run-match error:', err);
        res.status(500).json({ error: 'Matching execution failed' });
      }
    }
  );

  app.post(
    '/api/integrations/n8n/save-matches',
    requireN8nSecret,
    async (req: Request, res: Response) => {
      try {
        const { request_id, matches, operation_uuid } = req.body as {
          request_id?: string;
          operation_uuid?: string;
          matches?: Array<{
            provider_id: number;
            match_score: number;
            is_available: boolean;
            unavailability_reason?: string | null;
            next_available_date?: string | null;
            next_available_time?: string | null;
            next_available_end_time?: string | null;
            match_reasons: string[];
          }>;
        };

        const reqRows = await db
          .select()
          .from(serviceRequests)
          .where(eq(serviceRequests.requestUuid, String(request_id || '')))
          .limit(1);

        const record = reqRows[0];
        if (!record || !Array.isArray(matches)) {
          res.status(400).json({ error: 'Invalid request_id or matches array' });
          return;
        }

        let availCount = 0;
        let unavailCount = 0;
        for (const m of matches) {
          if (m.is_available) availCount++;
          else unavailCount++;

          await db
            .insert(requestMatches)
            .values({
              requestId: record.id,
              providerId: m.provider_id,
              matchScore: Math.max(0, Math.min(100, Math.round(m.match_score))),
              isAvailable: Boolean(m.is_available),
              unavailabilityReason: m.unavailability_reason || null,
              nextAvailableDate: m.next_available_date || null,
              nextAvailableTime: m.next_available_time || null,
              nextAvailableEndTime: m.next_available_end_time || null,
              matchReasons: Array.isArray(m.match_reasons) ? m.match_reasons : [],
              status: 'suggested',
            })
            .onConflictDoUpdate({
              target: [requestMatches.requestId, requestMatches.providerId],
              set: {
                matchScore: Math.max(0, Math.min(100, Math.round(m.match_score))),
                isAvailable: Boolean(m.is_available),
                unavailabilityReason: m.unavailability_reason || null,
                nextAvailableDate: m.next_available_date || null,
                nextAvailableTime: m.next_available_time || null,
                nextAvailableEndTime: m.next_available_end_time || null,
                matchReasons: Array.isArray(m.match_reasons) ? m.match_reasons : [],
              },
            });
        }

        const nextStatus =
          availCount > 0
            ? 'matched'
            : unavailCount > 0
              ? 'no_available_provider'
              : 'no_suitable_provider';

        await db
          .update(serviceRequests)
          .set({ status: nextStatus, analysisSource: 'n8n', updatedAt: new Date() })
          .where(eq(serviceRequests.id, record.id));

        await db
          .insert(automationLogs)
          .values({
            operationUuid: operation_uuid || crypto.randomUUID(),
            requestId: record.id,
            source: 'n8n',
            eventType: 'save_matches',
            status: 'success',
            responseSummary: { availCount, unavailCount, status: nextStatus },
          })
          .onConflictDoNothing();

        res.json({ ok: true, status: nextStatus });
      } catch (err) {
        console.error('n8n save-matches error:', err);
        res.status(500).json({ error: 'Failed to save matches' });
      }
    }
  );

  app.get(
    '/api/integrations/n8n/requests/:requestUuid',
    requireN8nSecret,
    async (req: Request, res: Response) => {
      try {
        const reqRows = await db
          .select()
          .from(serviceRequests)
          .where(eq(serviceRequests.requestUuid, String(req.params.requestUuid)))
          .limit(1);

        if (!reqRows[0]) {
          res.status(404).json({ error: 'Service request not found' });
          return;
        }
        const full = await getFormattedRequestWithMatches(reqRows[0].id);
        res.json({ request: full });
      } catch (err) {
        console.error('n8n get request error:', err);
        res.status(500).json({ error: 'Failed to retrieve request' });
      }
    }
  );

  app.post(
    '/api/integrations/n8n/logs',
    requireN8nSecret,
    async (req: Request, res: Response) => {
      try {
        const { operation_uuid, request_id, event_type, status, error_message, payload } =
          req.body as {
            operation_uuid?: string;
            request_id?: string;
            event_type?: string;
            status?: string;
            error_message?: string;
            payload?: Record<string, unknown>;
          };

        let internalReqId: number | null = null;
        if (request_id) {
          const r = await db
            .select({ id: serviceRequests.id })
            .from(serviceRequests)
            .where(eq(serviceRequests.requestUuid, String(request_id)))
            .limit(1);
          internalReqId = r[0]?.id ?? null;
        }

        await db
          .insert(automationLogs)
          .values({
            operationUuid: operation_uuid || crypto.randomUUID(),
            requestId: internalReqId,
            source: 'n8n',
            eventType: event_type || 'external_log',
            status: status || 'info',
            payload: payload || null,
            errorMessage: error_message || null,
          })
          .onConflictDoNothing();

        if (status === 'failed' && internalReqId) {
          await db
            .update(serviceRequests)
            .set({
              status: 'analysis_failed',
              errorMessage: error_message || 'فشل سير العمل في n8n',
              updatedAt: new Date(),
            })
            .where(eq(serviceRequests.id, internalReqId));
        }

        res.json({ ok: true });
      } catch (err) {
        console.error('n8n logs error:', err);
        res.status(500).json({ error: 'Failed to record log' });
      }
    }
  );
}
