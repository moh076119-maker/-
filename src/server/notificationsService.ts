import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { notifications, profiles, staffMembers, staffNotifications } from '../db/schema.ts';
import { isAdminRole } from './permissions.ts';
import { sendPushToProfile, sendPushToStaffIds } from './webPushService.ts';
import { broadcastStaffNotification, broadcastUserNotification } from './wsHub.ts';

export async function notifyProfile(input: {
  profileId: number;
  title: string;
  message: string;
  type?: 'info' | 'match' | 'warning' | 'error';
  relatedRequestId?: number | null;
  refreshOpportunities?: boolean;
}) {
  const [inserted] = await db
    .insert(notifications)
    .values({
      profileId: input.profileId,
      title: input.title,
      message: input.message,
      type: input.type || 'info',
      relatedRequestId: input.relatedRequestId ?? null,
    })
    .returning();

  if (inserted) {
    broadcastUserNotification(
      input.profileId,
      {
        id: inserted.id,
        profileId: inserted.profileId,
        title: inserted.title,
        message: inserted.message,
        type: inserted.type,
        relatedRequestId: inserted.relatedRequestId,
        isRead: inserted.isRead,
        createdAt: inserted.createdAt.toISOString(),
      },
      { refreshOpportunities: input.refreshOpportunities }
    );

    void (async () => {
      try {
        const [prof] = await db
          .select({ role: profiles.role })
          .from(profiles)
          .where(eq(profiles.id, input.profileId))
          .limit(1);

        const targetUrl =
          prof?.role === 'provider'
            ? '/provider?tab=opportunities'
            : prof?.role === 'admin'
              ? '/admin'
              : '/dashboard';

        await sendPushToProfile(input.profileId, {
          title: inserted.title,
          body: inserted.message,
          url: targetUrl,
          tag: `bawsala-notif-${inserted.id}`,
        });
      } catch (err) {
        console.error('Background profile web push error:', err);
      }
    })();
  }

  return inserted || null;
}

export async function notifyAllActiveStaff(input: {
  title: string;
  message: string;
  type?: 'complaint' | 'complaint_message';
  ticketCode?: string | null;
  complaintId?: number | null;
}) {
  const activeStaff = await db
    .select({
      id: staffMembers.id,
      role: staffMembers.role,
    })
    .from(staffMembers)
    .where(eq(staffMembers.status, 'active'));

  const targets = activeStaff.filter((s) => isAdminRole(s.role));
  if (targets.length === 0) return [];

  const insertedRows = await db
    .insert(staffNotifications)
    .values(
      targets.map((staff) => ({
        staffMemberId: staff.id,
        title: input.title,
        message: input.message,
        type: input.type || 'complaint',
        ticketCode: input.ticketCode ?? null,
        complaintId: input.complaintId ?? null,
      }))
    )
    .returning();

  for (const row of insertedRows) {
    broadcastStaffNotification(row.staffMemberId, {
      id: row.id,
      staffMemberId: row.staffMemberId,
      title: row.title,
      message: row.message,
      type: row.type,
      ticketCode: row.ticketCode,
      complaintId: row.complaintId,
      isRead: row.isRead,
      createdAt: row.createdAt.toISOString(),
    });
  }

  const targetStaffIds = targets.map((t) => t.id);
  const complaintUrl = input.ticketCode
    ? `/admin?tab=complaints&ticket=${encodeURIComponent(input.ticketCode)}`
    : '/admin?tab=complaints';

  void sendPushToStaffIds(targetStaffIds, {
    title: input.title,
    body: input.message,
    url: complaintUrl,
    tag: input.ticketCode ? `bawsala-complaint-${input.ticketCode}` : 'bawsala-complaint',
  });

  return insertedRows;
}

