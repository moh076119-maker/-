import { and, eq, inArray } from 'drizzle-orm';
import net from 'net';
import * as webpush from 'web-push';
import { db } from '../db/index.ts';
import { pushSubscriptions, pushVapidKeys } from '../db/schema.ts';

export interface WebPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  icon?: string;
  badge?: string;
}

export interface ClientPushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

let cachedVapidConfig: {
  publicKey: string;
  privateKey: string;
  subject: string;
} | null = null;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  const ipType = net.isIP(host);
  if (ipType === 4) {
    const parts = host.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ipType === 6) {
    if (host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
      return true;
    }
  }

  return false;
}

export function isValidPushEndpoint(rawEndpoint: string): boolean {
  const trimmed = String(rawEndpoint || '').trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (!parsed.hostname || isPrivateOrLocalHostname(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function sanitizePushUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '/').trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/';
  }
  return trimmed.slice(0, 512);
}

export function parsePushSubscriptionInput(body: unknown): ClientPushSubscriptionInput | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;
  const subObj =
    raw.subscription && typeof raw.subscription === 'object'
      ? (raw.subscription as Record<string, unknown>)
      : raw;

  const endpoint = typeof subObj.endpoint === 'string' ? subObj.endpoint.trim() : '';
  const keys =
    subObj.keys && typeof subObj.keys === 'object'
      ? (subObj.keys as Record<string, unknown>)
      : null;

  const p256dh = keys && typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = keys && typeof keys.auth === 'string' ? keys.auth.trim() : '';

  if (!isValidPushEndpoint(endpoint)) return null;
  if (!/^[A-Za-z0-9\-_=]{16,512}$/.test(p256dh)) return null;
  if (!/^[A-Za-z0-9\-_=]{8,256}$/.test(auth)) return null;

  return {
    endpoint,
    keys: { p256dh, auth },
  };
}

export async function getVapidConfig(): Promise<{
  publicKey: string;
  privateKey: string;
  subject: string;
}> {
  if (cachedVapidConfig) return cachedVapidConfig;

  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  const envSubject = process.env.VAPID_SUBJECT?.trim() || 'mailto:support@bawsala.app';

  if (envPub && envPriv) {
    cachedVapidConfig = {
      publicKey: envPub,
      privateKey: envPriv,
      subject: envSubject,
    };
    webpush.setVapidDetails(envSubject, envPub, envPriv);
    return cachedVapidConfig;
  }

  const existing = await db
    .select()
    .from(pushVapidKeys)
    .where(eq(pushVapidKeys.keyName, 'default'))
    .limit(1);

  if (existing[0]) {
    cachedVapidConfig = {
      publicKey: existing[0].publicKey,
      privateKey: existing[0].privateKey,
      subject: existing[0].subject,
    };
    webpush.setVapidDetails(
      cachedVapidConfig.subject,
      cachedVapidConfig.publicKey,
      cachedVapidConfig.privateKey
    );
    return cachedVapidConfig;
  }

  const generated = webpush.generateVAPIDKeys();
  await db
    .insert(pushVapidKeys)
    .values({
      keyName: 'default',
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
      subject: envSubject,
    })
    .onConflictDoNothing({ target: pushVapidKeys.keyName });

  const stored = await db
    .select()
    .from(pushVapidKeys)
    .where(eq(pushVapidKeys.keyName, 'default'))
    .limit(1);

  const row = stored[0];
  cachedVapidConfig = {
    publicKey: row?.publicKey || generated.publicKey,
    privateKey: row?.privateKey || generated.privateKey,
    subject: row?.subject || envSubject,
  };
  webpush.setVapidDetails(
    cachedVapidConfig.subject,
    cachedVapidConfig.publicKey,
    cachedVapidConfig.privateKey
  );
  return cachedVapidConfig;
}

export async function getVapidPublicKey(): Promise<string> {
  const cfg = await getVapidConfig();
  return cfg.publicKey;
}

export async function upsertProfilePushSubscription(
  profileId: number,
  input: ClientPushSubscriptionInput,
  userAgent?: string | null
) {
  const cleanUa = userAgent ? String(userAgent).slice(0, 300) : null;
  const now = new Date();
  await db
    .insert(pushSubscriptions)
    .values({
      profileId,
      staffMemberId: null,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      userAgent: cleanUa,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        profileId,
        staffMemberId: null,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent: cleanUa,
        updatedAt: now,
      },
    });
}

export async function removeProfilePushSubscription(profileId: number, endpoint: string) {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.profileId, profileId), eq(pushSubscriptions.endpoint, endpoint)));
}

export async function upsertStaffPushSubscription(
  staffMemberId: string,
  input: ClientPushSubscriptionInput,
  userAgent?: string | null
) {
  const cleanUa = userAgent ? String(userAgent).slice(0, 300) : null;
  const now = new Date();
  await db
    .insert(pushSubscriptions)
    .values({
      profileId: null,
      staffMemberId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      userAgent: cleanUa,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        profileId: null,
        staffMemberId,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent: cleanUa,
        updatedAt: now,
      },
    });
}

export async function removeStaffPushSubscription(staffMemberId: string, endpoint: string) {
  await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.staffMemberId, staffMemberId),
        eq(pushSubscriptions.endpoint, endpoint)
      )
    );
}

async function dispatchPushRows(
  rows: Array<{ id: number; endpoint: string; p256dh: string; auth: string }>,
  payload: WebPushPayload
): Promise<void> {
  if (rows.length === 0) return;

  await getVapidConfig();

  const bodyJson = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: sanitizePushUrl(payload.url),
    tag: payload.tag,
    icon: payload.icon || '/pwa-192x192.png',
    badge: payload.badge || '/badge-96x96.png',
  });

  const expiredIds: number[] = [];

  await Promise.all(
    rows.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          bodyJson,
          {
            TTL: 86400,
            urgency: 'high',
          }
        );
      } catch (err) {
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          expiredIds.push(sub.id);
        }
      }
    })
  );

  if (expiredIds.length > 0) {
    await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, expiredIds));
  }
}

export async function sendPushToProfile(profileId: number, payload: WebPushPayload): Promise<void> {
  try {
    const rows = await db
      .select({
        id: pushSubscriptions.id,
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
      })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.profileId, profileId));

    await dispatchPushRows(rows, payload);
  } catch (err) {
    console.error('sendPushToProfile failed:', err);
  }
}

export async function sendPushToStaffIds(
  staffIds: string[],
  payload: WebPushPayload
): Promise<void> {
  if (staffIds.length === 0) return;
  try {
    const rows = await db
      .select({
        id: pushSubscriptions.id,
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
      })
      .from(pushSubscriptions)
      .where(inArray(pushSubscriptions.staffMemberId, staffIds));

    await dispatchPushRows(rows, payload);
  } catch (err) {
    console.error('sendPushToStaffIds failed:', err);
  }
}
