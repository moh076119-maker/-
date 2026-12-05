import crypto from 'crypto';
import net from 'net';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { automationLogs, integrationSettings, serviceRequests } from '../db/schema.ts';
import { runMatchingForRequest } from './matching.ts';
import { isValidIsoDate } from './availability.ts';

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) {
    return true;
  }
  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 127) return true;
    if (parts[0] === 10) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 0) return true;
  } else if (ipType === 6) {
    if (
      lower === '::1' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd')
    ) {
      return true;
    }
  }
  return false;
}

export function validateExternalWebhookUrl(rawUrl: string): { valid: boolean; reason?: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: 'يجب أن يبدأ رابط Webhook بـ https:// أو http://' };
    }
    if (isPrivateOrLoopbackHost(parsed.hostname)) {
      return { valid: false, reason: 'لا يسمح بعناوين الشبكات الداخلية أو المحلية' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'صيغة رابط Webhook غير صالحة' };
  }
}

export async function getIntegrationConfig() {
  const rows = await db
    .select()
    .from(integrationSettings)
    .where(eq(integrationSettings.key, 'default'))
    .limit(1);

  const row = rows[0];
  const envUrl = process.env.N8N_WEBHOOK_URL?.trim() || null;
  const effectiveUrl = row?.n8nWebhookUrl?.trim() || envUrl;

  return {
    n8nEnabled: row?.n8nEnabled ?? false,
    n8nWebhookUrl: effectiveUrl,
    geminiEnabled: row?.geminiEnabled ?? true,
    hasGeminiApiKey: Boolean(
      process.env.GEMINI_API_KEY &&
        process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY' &&
        process.env.GEMINI_API_KEY.trim().length > 0
    ),
    hasN8nSecret: Boolean(process.env.N8N_WEBHOOK_SECRET?.trim()),
    hasEnvN8nUrl: Boolean(envUrl),
  };
}

export interface N8nAnalysisPayload {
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
}

function unwrapN8nPayload(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw)) {
    const first = raw[0];
    return first && typeof first === 'object' ? (first as Record<string, unknown>) : null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
    return obj.data as Record<string, unknown>;
  }
  return obj;
}

function isSynchronousAnalysisResponse(obj: Record<string, unknown> | null): boolean {
  if (!obj) return false;
  return (
    typeof obj.service === 'string' ||
    Array.isArray(obj.required_skills) ||
    typeof obj.needs_clarification === 'boolean'
  );
}

export async function applyN8nAnalysisResult(params: {
  requestId: number;
  operationUuid: string;
  analysis: N8nAnalysisPayload;
}): Promise<{ status: string; matchResult?: Awaited<ReturnType<typeof runMatchingForRequest>> }> {
  const rows = await db
    .select()
    .from(serviceRequests)
    .where(eq(serviceRequests.id, params.requestId))
    .limit(1);

  const record = rows[0];
  if (!record) {
    throw new Error('SERVICE_REQUEST_NOT_FOUND');
  }

  const { analysis } = params;
  const needsClarification = Boolean(analysis.needs_clarification);
  const runMatching = analysis.run_matching ?? true;

  const cleanCity =
    analysis.city && analysis.city.trim() !== 'غير محدد' ? analysis.city.trim() : '';
  const effectiveCity =
    cleanCity || (record.city && record.city !== 'غير محدد' ? record.city : 'غير محدد');
  const effectiveArea = analysis.area?.trim() || record.area || null;
  const effectiveLocation =
    analysis.location?.trim() ||
    (effectiveCity !== 'غير محدد'
      ? `${effectiveCity}${effectiveArea ? ` - ${effectiveArea}` : ''}`
      : record.extractedLocation);

  const extractedSkills = Array.isArray(analysis.required_skills)
    ? analysis.required_skills.map((s) => String(s).trim()).filter(Boolean)
    : record.extractedSkills;

  await db
    .update(serviceRequests)
    .set({
      city: effectiveCity,
      area: effectiveArea,
      extractedService: analysis.service?.trim() || record.extractedService,
      extractedSkills,
      extractedLocation: effectiveLocation || null,
      requestedDate:
        analysis.requested_date && isValidIsoDate(analysis.requested_date)
          ? analysis.requested_date.trim()
          : record.requestedDate,
      requestedTime:
        analysis.requested_time && /^([01]\d|2[0-3]):[0-5]\d$/.test(analysis.requested_time.trim())
          ? analysis.requested_time.trim()
          : record.requestedTime,
      needsClarification,
      clarificationQuestion: needsClarification
        ? analysis.clarification_question?.trim() ||
          'يرجى إضافة تفاصيل أكثر حول نوع الخدمة أو المدينة لنتمكن من ترشيح مقدم الخدمة المناسب.'
        : null,
      status: needsClarification ? 'needs_clarification' : 'searching',
      analysisSource: 'n8n',
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(serviceRequests.id, record.id));

  if (!needsClarification && runMatching) {
    const matchResult = await runMatchingForRequest(record.id, {
      operationUuid: `${params.operationUuid}_match`,
    });
    return { status: matchResult.status, matchResult };
  }

  return { status: needsClarification ? 'needs_clarification' : 'searching' };
}

function classifyFetchError(err: unknown): {
  code: 'TIMEOUT' | 'NETWORK_ERROR';
  technicalMessage: string;
  userMessage: string;
} {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  if (name === 'TimeoutError' || name === 'AbortError' || rawMessage.includes('timeout')) {
    return {
      code: 'TIMEOUT',
      technicalMessage: `Timeout waiting for n8n response: ${rawMessage}`,
      userMessage:
        'انتهت مهلة انتظار الرد من خدمة الأتمتة (n8n). تم حفظ طلبك في قاعدة البيانات ويمكنك إعادة المحاولة.',
    };
  }
  return {
    code: 'NETWORK_ERROR',
    technicalMessage: `Network connection error reaching n8n: ${rawMessage}`,
    userMessage:
      'تعذر الاتصال بخدمة الأتمتة (n8n) حالياً. تم حفظ طلبك في قاعدة البيانات ويمكنك إعادة المحاولة.',
  };
}

export async function dispatchRequestToN8n(params: {
  requestId: number;
  requestUuid: string;
  description: string;
  city: string;
  area?: string | null;
  requestedDate: string;
  requestedTime: string;
  additionalDetails?: string | null;
  webhookUrl: string;
}): Promise<{ ok: boolean; status: string; mode: 'sync' | 'async_ack' | 'failed'; error?: string }> {
  const check = validateExternalWebhookUrl(params.webhookUrl);
  if (!check.valid) {
    const errMsg = check.reason || 'رابط n8n غير صالح';
    await db
      .update(serviceRequests)
      .set({ status: 'analysis_failed', errorMessage: errMsg, updatedAt: new Date() })
      .where(eq(serviceRequests.id, params.requestId));
    return { ok: false, status: 'analysis_failed', mode: 'failed', error: errMsg };
  }

  const operationUuid = crypto.randomUUID();
  const cleanCity = params.city === 'غير محدد' ? '' : params.city;
  const payload = {
    operation_uuid: operationUuid,
    request_id: params.requestUuid,
    description: params.description,
    location: cleanCity ? `${cleanCity}${params.area ? ` - ${params.area}` : ''}` : '',
    city: cleanCity,
    area: params.area || '',
    requested_date: params.requestedDate?.trim() || '',
    requested_time: params.requestedTime?.trim() || '',
    additional_details: params.additionalDetails || '',
  };

  // 1. Immediately mark request as analyzing and record pending dispatch in automation_logs
  await db
    .update(serviceRequests)
    .set({ status: 'analyzing', errorMessage: null, updatedAt: new Date() })
    .where(eq(serviceRequests.id, params.requestId));

  await db.insert(automationLogs).values({
    operationUuid,
    requestId: params.requestId,
    source: 'n8n',
    eventType: 'dispatch_webhook',
    status: 'pending',
    payload,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (process.env.N8N_WEBHOOK_SECRET) {
    headers['x-bawsala-secret'] = process.env.N8N_WEBHOOK_SECRET;
  }

  // 2. Dispatch to n8n and wait for response (up to 25s, with 1 retry on transient transport/5xx failure)
  let response: globalThis.Response | null = null;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(params.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25000),
      });

      if (res.status >= 500 && attempt === 1) {
        lastError = new Error(`HTTP ${res.status}`);
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }

      response = res;
      break;
    } catch (err) {
      lastError = err;
      if (attempt === 1) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
    }
  }

  // 3a. Handle network / timeout connection failures
  if (!response) {
    const classified = classifyFetchError(lastError);
    await db
      .update(automationLogs)
      .set({
        status: 'failed',
        errorMessage: classified.technicalMessage,
        responseSummary: { errorCode: classified.code },
      })
      .where(eq(automationLogs.operationUuid, operationUuid));

    await db
      .update(serviceRequests)
      .set({
        status: 'analysis_failed',
        errorMessage: classified.userMessage,
        updatedAt: new Date(),
      })
      .where(eq(serviceRequests.id, params.requestId));

    return {
      ok: false,
      status: 'analysis_failed',
      mode: 'failed',
      error: classified.userMessage,
    };
  }

  // 3b. Handle HTTP error responses from n8n (4xx / 5xx)
  const rawBodyText = await response.text().catch(() => '');
  if (!response.ok) {
    const technicalMsg = `استجاب خادم n8n برمز خطأ (${response.status})`;
    const userMsg =
      'تعذر إتمام المعالجة عبر خدمة الأتمتة (n8n) حالياً. تم حفظ طلبك في قاعدة البيانات ويمكنك إعادة المحاولة.';

    await db
      .update(automationLogs)
      .set({
        status: 'failed',
        errorMessage: technicalMsg,
        responseSummary: {
          httpStatus: response.status,
          bodyPreview: rawBodyText.slice(0, 500),
        },
      })
      .where(eq(automationLogs.operationUuid, operationUuid));

    await db
      .update(serviceRequests)
      .set({
        status: 'analysis_failed',
        errorMessage: userMsg,
        updatedAt: new Date(),
      })
      .where(eq(serviceRequests.id, params.requestId));

    return { ok: false, status: 'analysis_failed', mode: 'failed', error: userMsg };
  }

  // 4. Parse response body — support both synchronous analysis JSON and async acknowledgment
  let parsedJson: unknown = null;
  if (rawBodyText.trim()) {
    try {
      parsedJson = JSON.parse(rawBodyText);
    } catch {
      // Plain text acknowledgment from webhook (e.g. "Workflow was started")
      parsedJson = { rawText: rawBodyText.slice(0, 500) };
    }
  }

  const unwrapped = unwrapN8nPayload(parsedJson);
  if (isSynchronousAnalysisResponse(unwrapped)) {
    const analysisObj = unwrapped as N8nAnalysisPayload;
    const applied = await applyN8nAnalysisResult({
      requestId: params.requestId,
      operationUuid,
      analysis: analysisObj,
    });

    await db
      .update(automationLogs)
      .set({
        status: 'success',
        responseSummary: {
          httpStatus: response.status,
          mode: 'sync',
          resultStatus: applied.status,
          body: unwrapped,
        },
      })
      .where(eq(automationLogs.operationUuid, operationUuid));

    return { ok: true, status: applied.status, mode: 'sync' };
  }

  // Asynchronous ack: n8n accepted the job and will call /api/integrations/n8n/analyze-callback later
  await db
    .update(automationLogs)
    .set({
      status: 'success',
      responseSummary: {
        httpStatus: response.status,
        mode: 'async_ack',
        body: parsedJson,
      },
    })
    .where(eq(automationLogs.operationUuid, operationUuid));

  return { ok: true, status: 'analyzing', mode: 'async_ack' };
}
