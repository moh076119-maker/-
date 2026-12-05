import crypto from 'crypto';
import fs from 'fs';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { profiles } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

let cachedDerivedSecret: string | null = null;

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured) return configured;
  if (cachedDerivedSecret) return cachedDerivedSecret;

  let fbMaterial = '';
  try {
    const raw = fs.readFileSync(
      new URL('../../firebase-applet-config.json', import.meta.url),
      'utf8'
    );
    const parsed = JSON.parse(raw) as { projectId?: string; appId?: string };
    fbMaterial = `${parsed.projectId || ''}:${parsed.appId || ''}`;
  } catch {
    // ignore if config file missing
  }

  const envMaterial = [
    process.env.SQL_PASSWORD || process.env.PGPASSWORD || process.env.DATABASE_URL || '',
    process.env.SQL_DB_NAME || '',
    process.env.SQL_USER || '',
    process.env.SQL_HOST || '',
    fbMaterial,
  ]
    .filter(Boolean)
    .join('|');

  if (envMaterial) {
    cachedDerivedSecret = crypto
      .createHmac('sha256', envMaterial)
      .update('bawsala-session-key-v1')
      .digest('hex');
    return cachedDerivedSecret;
  }

  return EPHEMERAL_SESSION_SECRET;
}

export const SESSION_COOKIE_NAME = 'bawsala_session';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export interface SessionPayload {
  uid: string;
  role: string;
  exp: number;
}

export function signSessionToken(uid: string, role: string): string {
  const payload: SessionPayload = {
    uid,
    role,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
  };
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [data, sig] = parts;
    if (!data || !sig) return null;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(data)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.uid || !parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    let val = rawVal;
    try {
      val = decodeURIComponent(rawVal);
    } catch {
      val = rawVal;
    }
    if (key) cookies[key] = val;
  }
  return cookies;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${60 * 60 * 24 * 7}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export const GUEST_COOKIE_NAME = 'bawsala_guest';

export function signGuestId(guestId: string): string {
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(guestId).digest('base64url');
  return `${guestId}.${sig}`;
}

export function verifyGuestCookie(rawValue: string | undefined): string | null {
  if (!rawValue) return null;
  const parts = rawValue.split('.');
  if (parts.length !== 2) return null;
  const [guestId, sig] = parts;
  if (!guestId || !sig) return null;
  const expected = crypto
    .createHmac('sha256', getSessionSecret())
    .update(guestId)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return guestId;
}

export function resolveGuestId(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const fromCookie = verifyGuestCookie(cookies[GUEST_COOKIE_NAME]);
  if (fromCookie) return fromCookie;

  const headerVal = req.headers['x-bawsala-guest'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return verifyGuestCookie(headerVal.trim());
  }
  return null;
}

export function setGuestCookie(req: Request, res: Response, guestId: string): void {
  const signed = signGuestId(guestId);
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `${GUEST_COOKIE_NAME}=${encodeURIComponent(signed)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${60 * 60 * 24 * 30}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export type ProfileRecord = typeof profiles.$inferSelect;

export interface AuthenticatedRequest extends Request {
  profile?: ProfileRecord;
  authSource?: 'session' | 'firebase';
}

function checkCookieCsrf(req: Request): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  if (req.headers['x-requested-with'] === 'BawsalaApp') return true;
  const origin = req.headers.origin;
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)
    ?.split(',')[0]
    ?.trim();
  const host = forwardedHost || req.headers.host;
  if (origin && host) {
    try {
      const parsedOrigin = new URL(origin);
      return parsedOrigin.host === host;
    } catch {
      return false;
    }
  }
  return false;
}

export async function resolveOptionalAuth(
  req: Request
): Promise<{ profile: ProfileRecord; source: 'session' | 'firebase' } | null> {
  const authHeader = req.headers.authorization;
  let uid: string | null = null;
  let source: 'session' | 'firebase' = 'session';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    const sessionPayload = verifySessionToken(token);
    if (sessionPayload) {
      uid = sessionPayload.uid;
      source = 'session';
    } else {
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        uid = decoded.uid;
        source = 'firebase';
      } catch {
        return null;
      }
    }
  } else {
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME];
    if (!cookieToken) return null;
    if (!checkCookieCsrf(req)) return null;
    const sessionPayload = verifySessionToken(cookieToken);
    if (!sessionPayload) return null;
    uid = sessionPayload.uid;
    source = 'session';
  }

  if (!uid) return null;

  const found = await db.select().from(profiles).where(eq(profiles.uid, uid)).limit(1);
  const profile = found[0];
  if (!profile || !profile.isActive) return null;

  return { profile, source };
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    let uid: string | null = null;
    let source: 'session' | 'firebase' = 'session';

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const sessionPayload = verifySessionToken(token);
      if (sessionPayload) {
        uid = sessionPayload.uid;
        source = 'session';
      } else {
        try {
          const decoded = await adminAuth.verifyIdToken(token);
          uid = decoded.uid;
          source = 'firebase';
        } catch {
          res.status(401).json({ error: 'جلسة الدخول غير صالحة أو منتهية' });
          return;
        }
      }
    } else {
      const cookies = parseCookies(req.headers.cookie);
      const cookieToken = cookies[SESSION_COOKIE_NAME];
      if (!cookieToken) {
        res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });
        return;
      }
      if (!checkCookieCsrf(req)) {
        res.status(403).json({ error: 'طلب غير مصرح به' });
        return;
      }
      const sessionPayload = verifySessionToken(cookieToken);
      if (!sessionPayload) {
        res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً' });
        return;
      }
      uid = sessionPayload.uid;
      source = 'session';
    }

    if (!uid) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });
      return;
    }

    const found = await db.select().from(profiles).where(eq(profiles.uid, uid)).limit(1);
    const profile = found[0];
    if (!profile) {
      res.status(401).json({ error: 'الحساب غير مكتمل أو غير مسجل' });
      return;
    }

    if (!profile.isActive) {
      res.status(403).json({ error: 'تم إيقاف هذا الحساب مؤقتاً من قبل إدارة المنصة' });
      return;
    }

    req.profile = profile;
    req.authSource = source;
    next();
  } catch (error) {
    console.error('Authentication error:', error);
    res.status(500).json({ error: 'حدث خطأ أثناء التحقق من الجلسة' });
  }
}

export function requireRole(...allowedRoles: Array<'seeker' | 'provider' | 'admin'>) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.profile) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });
      return;
    }
    if (!allowedRoles.includes(req.profile.role as 'seeker' | 'provider' | 'admin')) {
      res.status(403).json({ error: 'ليس لديك صلاحية للوصول إلى هذا المورد' });
      return;
    }
    next();
  };
}

export function requireN8nSecret(req: Request, res: Response, next: NextFunction): void {
  const configuredSecret = process.env.N8N_WEBHOOK_SECRET;
  if (!configuredSecret) {
    res.status(503).json({
      error: 'رمز التحقق الخاص بتكامل n8n غير مهيأ في إعدادات الخادم',
    });
    return;
  }

  const provided =
    (req.headers['x-bawsala-secret'] as string) ||
    (req.headers['x-n8n-secret'] as string) ||
    '';

  if (!provided) {
    res.status(401).json({ error: 'Missing webhook verification header' });
    return;
  }

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(configuredSecret, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(403).json({ error: 'Invalid webhook verification secret' });
    return;
  }

  next();
}
