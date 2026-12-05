import type { availability, serviceRequests } from '../db/schema.ts';

export type AvailabilityRow = typeof availability.$inferSelect;
export type ServiceRequestRow = typeof serviceRequests.$inferSelect;

export function isValidIsoDate(dateStr: string): boolean {
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const d = new Date(`${trimmed}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === trimmed;
}

function timeToMinutes(hhmm: string): number {
  const trimmed = hhmm.trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) return -1;
  const [hStr, mStr] = trimmed.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return -1;
  return h * 60 + m;
}

function minutesToTime(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getDayOfWeekUtc(dateStr: string): number {
  if (!isValidIsoDate(dateStr)) return -1;
  const d = new Date(`${dateStr.trim()}T12:00:00Z`);
  return d.getUTCDay();
}

export function addDays(dateStr: string, days: number): string {
  const base = isValidIsoDate(dateStr) ? dateStr.trim() : new Date().toISOString().slice(0, 10);
  const d = new Date(`${base}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface AvailabilityEvaluation {
  isAvailable: boolean;
  reason: string | null;
}

interface TimeInterval {
  start: number;
  end: number;
}

function subtractInterval(intervals: TimeInterval[], block: TimeInterval): TimeInterval[] {
  const out: TimeInterval[] = [];
  for (const iv of intervals) {
    if (block.end <= iv.start || block.start >= iv.end) {
      out.push(iv);
      continue;
    }
    if (block.start > iv.start) {
      out.push({ start: iv.start, end: block.start });
    }
    if (block.end < iv.end) {
      out.push({ start: block.end, end: iv.end });
    }
  }
  return out;
}

function getEffectiveWindowsForDate(
  dateStr: string,
  scheduleRows: AvailabilityRow[],
  confirmedRequests: ServiceRequestRow[]
): { windows: TimeInterval[]; blockReason: string | null } {
  const dow = getDayOfWeekUtc(dateStr);

  // Check full day off
  const dayOff = scheduleRows.find(
    (r) =>
      r.scheduleType === 'day_off' &&
      (r.specificDate === dateStr || (r.specificDate == null && r.dayOfWeek === dow))
  );
  if (dayOff) {
    return { windows: [], blockReason: dayOff.note || 'يوم إجازة مسجل في جدول مقدم الخدمة' };
  }

  // Check date-specific exceptions
  const dateExceptions = scheduleRows.filter(
    (r) => r.scheduleType === 'exception' && r.specificDate === dateStr
  );

  let workingWindows: TimeInterval[] = [];
  let defaultBlockReason: string | null = null;

  if (dateExceptions.length > 0) {
    const availableExceptions = dateExceptions.filter((e) => e.isAvailable && e.startTime && e.endTime);
    for (const ex of availableExceptions) {
      const s = timeToMinutes(ex.startTime!);
      const e = timeToMinutes(ex.endTime!);
      if (s >= 0 && e > s) workingWindows.push({ start: s, end: e });
    }
    if (workingWindows.length === 0) {
      defaultBlockReason =
        dateExceptions[0]?.note || 'موعد استثنائي غير متاح في هذا التاريخ';
    }
  } else {
    const weeklyRows = scheduleRows.filter(
      (r) => r.scheduleType === 'weekly' && r.dayOfWeek === dow && r.isAvailable && r.startTime && r.endTime
    );
    for (const w of weeklyRows) {
      const s = timeToMinutes(w.startTime!);
      const e = timeToMinutes(w.endTime!);
      if (s >= 0 && e > s) workingWindows.push({ start: s, end: e });
    }
    if (workingWindows.length === 0) {
      defaultBlockReason = 'خارج أيام العمل الأسبوعية المحددة';
    }
  }

  if (workingWindows.length === 0) {
    return { windows: [], blockReason: defaultBlockReason };
  }

  // Subtract unavailable exceptions with time windows on that date
  for (const ex of dateExceptions) {
    if (!ex.isAvailable && ex.startTime && ex.endTime) {
      const s = timeToMinutes(ex.startTime);
      const e = timeToMinutes(ex.endTime);
      if (s >= 0 && e > s) {
        workingWindows = subtractInterval(workingWindows, { start: s, end: e });
      }
    }
  }

  // Subtract breaks (date-specific or weekly dayOfWeek or all days)
  const breaks = scheduleRows.filter(
    (r) =>
      r.scheduleType === 'break' &&
      r.startTime &&
      r.endTime &&
      (r.specificDate === dateStr ||
        (r.specificDate == null && (r.dayOfWeek === null || r.dayOfWeek === dow)))
  );
  for (const br of breaks) {
    const s = timeToMinutes(br.startTime!);
    const e = timeToMinutes(br.endTime!);
    if (s >= 0 && e > s) {
      workingWindows = subtractInterval(workingWindows, { start: s, end: e });
    }
  }

  // Subtract confirmed booking conflicts (60-min slot around confirmed request time)
  const dateConfirmed = confirmedRequests.filter(
    (req) => req.requestedDate === dateStr && req.status === 'confirmed'
  );
  for (const req of dateConfirmed) {
    const reqMin = timeToMinutes(req.requestedTime);
    if (reqMin >= 0) {
      workingWindows = subtractInterval(workingWindows, {
        start: Math.max(0, reqMin),
        end: Math.min(24 * 60, reqMin + 60),
      });
    }
  }

  workingWindows.sort((a, b) => a.start - b.start);
  return { windows: workingWindows, blockReason: null };
}

export function evaluateProviderAvailability(params: {
  acceptingRequests: boolean;
  scheduleRows: AvailabilityRow[];
  confirmedRequests: ServiceRequestRow[];
  targetDate: string;
  targetTime: string;
}): AvailabilityEvaluation {
  if (!params.acceptingRequests) {
    return {
      isAvailable: false,
      reason: 'أوقف مقدم الخدمة استقبال الطلبات مؤقتاً',
    };
  }

  if (params.scheduleRows.length === 0) {
    return {
      isAvailable: false,
      reason: 'لم يحدد مقدم الخدمة جدول أوقات توفر بعد',
    };
  }

  if (!params.targetDate.trim() || !params.targetTime.trim()) {
    const todayIso = new Date().toISOString().slice(0, 10);
    const anyUpcoming = findNextAvailableSlot({
      acceptingRequests: params.acceptingRequests,
      scheduleRows: params.scheduleRows,
      confirmedRequests: params.confirmedRequests,
      fromDate: todayIso,
      fromTime: '00:00',
    });
    if (!anyUpcoming) {
      return {
        isAvailable: false,
        reason: 'لا توجد أوقات توفر قادمة في جدول مقدم الخدمة',
      };
    }
    return { isAvailable: true, reason: null };
  }

  if (!isValidIsoDate(params.targetDate)) {
    return {
      isAvailable: false,
      reason: 'صيغة التاريخ المطلوب غير صالحة',
    };
  }

  const targetMin = timeToMinutes(params.targetTime);
  if (targetMin < 0) {
    return {
      isAvailable: false,
      reason: 'صيغة الوقت المطلوب غير صالحة',
    };
  }

  // Check explicit confirmed conflict first for accurate messaging
  const conflictingReq = params.confirmedRequests.find((req) => {
    if (req.requestedDate !== params.targetDate || req.status !== 'confirmed') return false;
    const reqMin = timeToMinutes(req.requestedTime);
    return reqMin >= 0 && Math.abs(reqMin - targetMin) < 60;
  });
  if (conflictingReq) {
    return {
      isAvailable: false,
      reason: 'لديه تعارض مع طلب مؤكد في نفس التوقيت',
    };
  }

  // Check break specifically at targetTime for clear messaging
  const dow = getDayOfWeekUtc(params.targetDate);
  const activeBreak = params.scheduleRows.find((r) => {
    if (r.scheduleType !== 'break' || !r.startTime || !r.endTime) return false;
    const matchesDate =
      r.specificDate === params.targetDate ||
      (r.specificDate == null && (r.dayOfWeek === null || r.dayOfWeek === dow));
    if (!matchesDate) return false;
    const s = timeToMinutes(r.startTime);
    const e = timeToMinutes(r.endTime);
    return targetMin >= s && targetMin < e;
  });
  if (activeBreak) {
    return {
      isAvailable: false,
      reason: activeBreak.note
        ? `فترة توقف مسجلة (${activeBreak.note})`
        : `فترة توقف مسجلة (${activeBreak.startTime} - ${activeBreak.endTime})`,
    };
  }

  const { windows, blockReason } = getEffectiveWindowsForDate(
    params.targetDate,
    params.scheduleRows,
    params.confirmedRequests
  );

  if (windows.length === 0) {
    return {
      isAvailable: false,
      reason: blockReason || 'غير متاح في هذا التاريخ',
    };
  }

  const fitsWindow = windows.some((w) => targetMin >= w.start && targetMin < w.end);
  if (!fitsWindow) {
    return {
      isAvailable: false,
      reason: 'الوقت المطلوب خارج ساعات التوفر المسجلة لهذا اليوم',
    };
  }

  return { isAvailable: true, reason: null };
}

export interface NextAvailableSlot {
  date: string;
  startTime: string;
  endTime: string;
}

export function findNextAvailableSlot(params: {
  acceptingRequests: boolean;
  scheduleRows: AvailabilityRow[];
  confirmedRequests: ServiceRequestRow[];
  fromDate: string;
  fromTime: string;
  horizonDays?: number;
}): NextAvailableSlot | null {
  if (!params.acceptingRequests || params.scheduleRows.length === 0) {
    return null;
  }

  const horizon = params.horizonDays ?? 14;
  const effectiveFromDate = isValidIsoDate(params.fromDate)
    ? params.fromDate.trim()
    : new Date().toISOString().slice(0, 10);
  const parsedFromMin = params.fromTime.trim() ? timeToMinutes(params.fromTime) : 0;
  const fromMin = Math.max(0, parsedFromMin);
  const MIN_SLOT_DURATION_MINS = 30;

  for (let offset = 0; offset <= horizon; offset++) {
    const checkDate = addDays(effectiveFromDate, offset);
    const { windows } = getEffectiveWindowsForDate(
      checkDate,
      params.scheduleRows,
      params.confirmedRequests
    );

    for (const w of windows) {
      if (offset === 0) {
        if (w.end > fromMin) {
          const effectiveStart = Math.max(w.start, fromMin + 15);
          if (w.end - effectiveStart >= MIN_SLOT_DURATION_MINS) {
            return {
              date: checkDate,
              startTime: minutesToTime(effectiveStart),
              endTime: minutesToTime(w.end),
            };
          }
        }
      } else if (w.end - w.start >= MIN_SLOT_DURATION_MINS) {
        return {
          date: checkDate,
          startTime: minutesToTime(w.start),
          endTime: minutesToTime(w.end),
        };
      }
    }
  }

  return null;
}
