import type { IncomingMessage, Server as HttpServer } from 'http';
import { eq } from 'drizzle-orm';
import { WebSocket, WebSocketServer } from 'ws';
import { db } from '../db/index.ts';
import { complaints, profiles, staffMembers } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  GUEST_COOKIE_NAME,
  parseCookies,
  SESSION_COOKIE_NAME,
  verifyGuestCookie,
  verifySessionToken,
} from './auth.ts';
import { isAdminRole } from './permissions.ts';

interface StaffSocketMeta {
  ws: WebSocket;
  staffId: string;
  displayName: string;
  role: string;
  isAlive: boolean;
}

interface ComplaintSubscriber {
  ws: WebSocket;
  isStaff: boolean;
}

const staffRoomSockets = new Map<WebSocket, StaffSocketMeta>();
const complaintRoomSockets = new Map<string, Set<ComplaintSubscriber>>();
const socketComplaintRooms = new Map<WebSocket, Set<string>>();
const userNotificationSockets = new Map<WebSocket, { ws: WebSocket; profileId: number }>();

async function resolveStaffFromToken(token: string) {
  if (!token) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    let found = await db
      .select()
      .from(staffMembers)
      .where(eq(staffMembers.firebaseUid, decoded.uid))
      .limit(1);

    if (!found[0] && decoded.email) {
      found = await db
        .select()
        .from(staffMembers)
        .where(eq(staffMembers.email, decoded.email.trim().toLowerCase()))
        .limit(1);
    }
    const staff = found[0];
    if (!staff || staff.status === 'suspended' || !isAdminRole(staff.role)) {
      return null;
    }
    return staff;
  } catch {
    return null;
  }
}

async function resolveProfileFromCookie(req: IncomingMessage) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const payload = verifySessionToken(rawToken);
  if (!payload) return null;
  const found = await db
    .select()
    .from(profiles)
    .where(eq(profiles.uid, payload.uid))
    .limit(1);
  const profile = found[0];
  if (!profile || !profile.isActive) return null;
  return profile;
}

function resolveGuestFromRequest(req: IncomingMessage, clientGuestToken?: string): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const fromCookie = verifyGuestCookie(cookies[GUEST_COOKIE_NAME]);
  if (fromCookie) return fromCookie;
  if (clientGuestToken) {
    return verifyGuestCookie(clientGuestToken.trim());
  }
  return null;
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function getOnlineStaffIds(): string[] {
  const ids = new Set<string>();
  for (const meta of staffRoomSockets.values()) {
    if (meta.ws.readyState === WebSocket.OPEN) {
      ids.add(meta.staffId);
    }
  }
  return Array.from(ids);
}

function broadcastStaffPresence(): void {
  const onlineStaffIds = getOnlineStaffIds();
  for (const meta of staffRoomSockets.values()) {
    sendJson(meta.ws, { type: 'staff_chat:presence', onlineStaffIds });
  }
}

function removeSocketFromAllRooms(ws: WebSocket): void {
  userNotificationSockets.delete(ws);

  const hadStaff = staffRoomSockets.delete(ws);
  if (hadStaff) {
    broadcastStaffPresence();
  }

  const rooms = socketComplaintRooms.get(ws);
  if (rooms) {
    for (const code of rooms) {
      const subs = complaintRoomSockets.get(code);
      if (!subs) continue;
      for (const sub of subs) {
        if (sub.ws === ws) {
          subs.delete(sub);
        }
      }
      if (subs.size === 0) {
        complaintRoomSockets.delete(code);
      }
    }
    socketComplaintRooms.delete(ws);
  }
}

export function broadcastStaffChatMessage(message: {
  id: number;
  staffMemberId: string;
  senderName: string;
  senderRole: string;
  body: string;
  createdAt: string;
}): void {
  for (const meta of staffRoomSockets.values()) {
    sendJson(meta.ws, {
      type: 'staff_chat:message',
      message,
    });
  }
}

export function broadcastComplaintCreatedToStaff(complaint: unknown): void {
  for (const meta of staffRoomSockets.values()) {
    sendJson(meta.ws, {
      type: 'complaint:created',
      complaint,
    });
  }
}

export function broadcastUserNotification(
  profileId: number,
  notification: unknown,
  opts?: { refreshOpportunities?: boolean }
): void {
  for (const meta of userNotificationSockets.values()) {
    if (meta.profileId === profileId) {
      sendJson(meta.ws, {
        type: 'notification:new',
        notification,
        refreshOpportunities: Boolean(opts?.refreshOpportunities),
      });
    }
  }
}

export function broadcastStaffNotification(staffMemberId: string, notification: unknown): void {
  for (const meta of staffRoomSockets.values()) {
    if (meta.staffId === staffMemberId) {
      sendJson(meta.ws, {
        type: 'staff_notification:new',
        notification,
      });
    }
  }
}

export function broadcastComplaintMessage(
  ticketCode: string,
  fullMessage: {
    id: number;
    complaintId: number;
    senderType: 'user' | 'staff';
    staffMemberId: string | null;
    senderDisplayName: string;
    senderRole: string | null;
    body: string;
    createdAt: string;
  }
): void {
  const code = ticketCode.trim().toUpperCase();
  const maskedMessage = {
    id: fullMessage.id,
    complaintId: fullMessage.complaintId,
    senderType: fullMessage.senderType,
    senderDisplayName:
      fullMessage.senderType === 'staff' ? 'إدارة الموقع' : fullMessage.senderDisplayName,
    body: fullMessage.body,
    createdAt: fullMessage.createdAt,
  };

  const subs = complaintRoomSockets.get(code);
  if (subs) {
    for (const sub of subs) {
      sendJson(sub.ws, {
        type: 'complaint:message',
        ticketCode: code,
        message: sub.isStaff ? fullMessage : maskedMessage,
      });
    }
  }

  for (const meta of staffRoomSockets.values()) {
    sendJson(meta.ws, {
      type: 'complaint:admin_message',
      ticketCode: code,
      message: fullMessage,
    });
  }
}

export function broadcastComplaintStatus(
  ticketCode: string,
  status: string,
  updatedAt: string
): void {
  const code = ticketCode.trim().toUpperCase();
  const subs = complaintRoomSockets.get(code);
  if (subs) {
    for (const sub of subs) {
      sendJson(sub.ws, {
        type: 'complaint:status',
        ticketCode: code,
        status,
        updatedAt,
      });
    }
  }

  for (const meta of staffRoomSockets.values()) {
    sendJson(meta.ws, {
      type: 'complaint:status',
      ticketCode: code,
      status,
      updatedAt,
    });
  }
}

export function attachWebSocketServer(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  const aliveSockets = new Map<WebSocket, boolean>();

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (aliveSockets.get(ws) === false) {
        ws.terminate();
        continue;
      }
      aliveSockets.set(ws, false);
      ws.ping();
    }
  }, 30000);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    aliveSockets.set(ws, true);
    ws.on('pong', () => {
      aliveSockets.set(ws, true);
    });

    ws.on('close', () => {
      aliveSockets.delete(ws);
      removeSocketFromAllRooms(ws);
    });

    ws.on('message', async (rawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'join_user_notifications') {
        const profile = await resolveProfileFromCookie(req);
        if (!profile) {
          sendJson(ws, { type: 'error', message: 'يرجى تسجيل الدخول لاستقبال الإشعارات' });
          return;
        }
        userNotificationSockets.set(ws, { ws, profileId: profile.id });
        sendJson(ws, {
          type: 'notifications:joined',
          profileId: profile.id,
        });
        return;
      }

      if (type === 'join_staff_chat') {
        const token = typeof msg.token === 'string' ? msg.token.trim() : '';
        const staff = await resolveStaffFromToken(token);
        if (!staff) {
          sendJson(ws, { type: 'error', message: 'غير مصرح بالدخول إلى غرفة الإدارة' });
          return;
        }
        staffRoomSockets.set(ws, {
          ws,
          staffId: staff.id,
          displayName: staff.displayName,
          role: staff.role,
          isAlive: true,
        });
        sendJson(ws, {
          type: 'staff_chat:joined',
          onlineStaffIds: getOnlineStaffIds(),
        });
        broadcastStaffPresence();
        return;
      }

      if (type === 'join_complaint') {
        const rawCode = typeof msg.ticketCode === 'string' ? msg.ticketCode.trim().toUpperCase() : '';
        if (!rawCode) {
          sendJson(ws, { type: 'error', message: 'رمز الشكوى غير صالح' });
          return;
        }

        const found = await db
          .select()
          .from(complaints)
          .where(eq(complaints.ticketCode, rawCode))
          .limit(1);
        const complaint = found[0];
        if (!complaint) {
          sendJson(ws, { type: 'error', message: 'الشكوى غير موجودة' });
          return;
        }

        let isStaff = false;
        let authorized = false;

        if (typeof msg.staffToken === 'string' && msg.staffToken.trim()) {
          const staff = await resolveStaffFromToken(msg.staffToken.trim());
          if (staff) {
            isStaff = true;
            authorized = true;
          }
        }

        if (!authorized) {
          const profile = await resolveProfileFromCookie(req);
          const guestId = resolveGuestFromRequest(
            req,
            typeof msg.guestToken === 'string' ? msg.guestToken : undefined
          );
          const trackingSecret =
            typeof msg.trackingCode === 'string' ? msg.trackingCode.trim().toUpperCase() : '';

          if (
            (profile && complaint.profileId === profile.id) ||
            (guestId && complaint.guestSessionId === guestId) ||
            (trackingSecret && trackingSecret === complaint.ticketCode)
          ) {
            authorized = true;
          }
        }

        if (!authorized) {
          sendJson(ws, { type: 'error', message: 'غير مصرح بالانضمام إلى هذه الشكوى' });
          return;
        }

        let subs = complaintRoomSockets.get(rawCode);
        if (!subs) {
          subs = new Set();
          complaintRoomSockets.set(rawCode, subs);
        }
        for (const existing of subs) {
          if (existing.ws === ws) {
            subs.delete(existing);
          }
        }
        subs.add({ ws, isStaff });

        let wsRooms = socketComplaintRooms.get(ws);
        if (!wsRooms) {
          wsRooms = new Set();
          socketComplaintRooms.set(ws, wsRooms);
        }
        wsRooms.add(rawCode);

        sendJson(ws, { type: 'complaint:joined', ticketCode: rawCode });
      }
    });
  });
}
