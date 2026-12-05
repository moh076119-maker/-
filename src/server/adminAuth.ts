import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { auditLogs, staffMembers } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { type AdminPermission, hasPermission, isAdminRole } from './permissions.ts';

export type StaffMemberRecord = typeof staffMembers.$inferSelect;

export interface StaffAuthenticatedRequest extends Request {
  staffMember?: StaffMemberRecord;
}

export async function ensureOwnerStaffSeeded(): Promise<void> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const existingOwners = await db
        .select({ id: staffMembers.id })
        .from(staffMembers)
        .where(eq(staffMembers.role, 'owner'))
        .limit(1);

      if (existingOwners[0]) {
        return;
      }

      const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
      if (!adminEmail) {
        console.warn('[AdminSeed] ADMIN_EMAIL is not configured; owner staff row was not seeded.');
        return;
      }

      await db
        .insert(staffMembers)
        .values({
          email: adminEmail,
          displayName: 'مالك المنصة',
          role: 'owner',
          status: 'active',
        })
        .onConflictDoNothing();
      return;
    } catch (err) {
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      console.warn('[AdminSeed] Skipping owner seed after transient DB error:', err);
    }
  }
}

export async function requireStaffAuth(
  req: StaffAuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول إلى لوحة الإدارة عبر Firebase' });
      return;
    }

    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken) {
      res.status(401).json({ error: 'رمز التحقق غير موجود' });
      return;
    }

    let decoded;
    try {
      decoded = await adminAuth.verifyIdToken(idToken);
    } catch {
      res.status(401).json({ error: 'جلسة الدخول الإدارية غير صالحة أو منتهية' });
      return;
    }

    const uid = decoded.uid;
    const email = (decoded.email || '').trim().toLowerCase();

    let found = await db
      .select()
      .from(staffMembers)
      .where(eq(staffMembers.firebaseUid, uid))
      .limit(1);

    if (!found[0] && email) {
      found = await db
        .select()
        .from(staffMembers)
        .where(eq(staffMembers.email, email))
        .limit(1);
    }

    const staff = found[0];
    if (!staff || !isAdminRole(staff.role)) {
      res.status(403).json({ error: 'هذا الحساب غير مصرح له بالدخول إلى لوحة الإدارة' });
      return;
    }

    if (staff.status === 'suspended') {
      res.status(403).json({ error: 'تم تعليق صلاحية هذا الحساب الإداري' });
      return;
    }

    const now = new Date();
    const [updated] = await db
      .update(staffMembers)
      .set({
        firebaseUid: staff.firebaseUid || uid,
        lastLoginAt: now,
        updatedAt: now,
      })
      .where(eq(staffMembers.id, staff.id))
      .returning();

    req.staffMember = updated || staff;
    next();
  } catch (err) {
    console.error('Admin staff auth error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء التحقق من صلاحيات الإدارة' });
  }
}

export function requirePermission(permission: AdminPermission) {
  return (req: StaffAuthenticatedRequest, res: Response, next: NextFunction): void => {
    const staff = req.staffMember;
    if (!staff) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });
      return;
    }
    if (!hasPermission(staff.role, permission)) {
      res.status(403).json({ error: 'ليس لديك صلاحية لتنفيذ هذا الإجراء' });
      return;
    }
    next();
  };
}

export async function recordAuditLog(params: {
  actorStaffId: string;
  action: string;
  targetType: string;
  targetId?: string | number | null;
  details?: Record<string, unknown> | null;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorStaffId: params.actorStaffId,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId != null ? String(params.targetId) : null,
      details: params.details ?? null,
    });
  } catch (err) {
    console.error('Failed to record audit log:', err);
  }
}
