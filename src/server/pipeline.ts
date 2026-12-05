import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { automationLogs, serviceRequests } from '../db/schema.ts';
import { analyzeServiceRequestWithGemini } from './gemini.ts';
import { resolveNearbyCityMatching, runMatchingForRequest } from './matching.ts';
import { dispatchRequestToN8n, getIntegrationConfig } from './n8n.ts';

export async function processServiceRequestPipeline(requestId: number): Promise<{
  status: string;
  mode: 'n8n' | 'gemini' | 'failed';
  errorMessage?: string;
}> {
  const rows = await db
    .select()
    .from(serviceRequests)
    .where(eq(serviceRequests.id, requestId))
    .limit(1);

  const req = rows[0];
  if (!req) {
    throw new Error('REQUEST_NOT_FOUND');
  }

  const config = await getIntegrationConfig();

  // Mark as analyzing
  await db
    .update(serviceRequests)
    .set({ status: 'analyzing', errorMessage: null, updatedAt: new Date() })
    .where(eq(serviceRequests.id, req.id));

  // If n8n orchestration is explicitly enabled, dispatch to n8n
  if (config.n8nEnabled) {
    if (!config.n8nWebhookUrl) {
      const msg = 'تم تفعيل وضع الأتمتة (n8n) ولكن رابط Webhook غير مضبوط بعد في إعدادات المنصة.';
      await db
        .update(serviceRequests)
        .set({ status: 'analysis_failed', errorMessage: msg, updatedAt: new Date() })
        .where(eq(serviceRequests.id, req.id));
      await db.insert(automationLogs).values({
        operationUuid: crypto.randomUUID(),
        requestId: req.id,
        source: 'n8n',
        eventType: 'missing_webhook_url',
        status: 'failed',
        errorMessage: msg,
      });
      return { status: 'analysis_failed', mode: 'failed', errorMessage: msg };
    }

    const dispatchResult = await dispatchRequestToN8n({
      requestId: req.id,
      requestUuid: req.requestUuid,
      description: req.rawDescription,
      city: req.city,
      area: req.area,
      requestedDate: req.requestedDate,
      requestedTime: req.requestedTime,
      additionalDetails: req.additionalDetails,
      webhookUrl: config.n8nWebhookUrl,
    });

    if (!dispatchResult.ok) {
      return {
        status: dispatchResult.status,
        mode: 'failed',
        errorMessage: dispatchResult.error || 'تعذر الاتصال بخدمة n8n حالياً',
      };
    }

    if (dispatchResult.status === 'no_suitable_provider') {
      const nearbyRes = await resolveNearbyCityMatching(req.id);
      return { status: nearbyRes.status, mode: 'n8n' };
    }

    return { status: dispatchResult.status, mode: 'n8n' };
  }

  // Otherwise use server-side Gemini analysis + matching engine
  if (!config.geminiEnabled) {
    const msg = 'خدمة تحليل الطلبات معطلة حالياً في إعدادات المنصة.';
    await db
      .update(serviceRequests)
      .set({ status: 'analysis_failed', errorMessage: msg, updatedAt: new Date() })
      .where(eq(serviceRequests.id, req.id));
    return { status: 'analysis_failed', mode: 'failed', errorMessage: msg };
  }

  const opUuid = crypto.randomUUID();
  try {
    const analysis = await analyzeServiceRequestWithGemini({
      rawDescription: req.rawDescription,
      city: req.city === 'غير محدد' ? '' : req.city,
      area: req.area,
      requestedDate: req.requestedDate,
      requestedTime: req.requestedTime,
      additionalDetails: req.additionalDetails,
    });

    await db.insert(automationLogs).values({
      operationUuid: opUuid,
      requestId: req.id,
      source: 'gemini',
      eventType: 'analyze_request',
      status: 'success',
      payload: {
        description: req.rawDescription,
        city: req.city,
        requestedDate: req.requestedDate,
        requestedTime: req.requestedTime,
      },
      responseSummary: analysis as unknown as Record<string, unknown>,
    });

    if (analysis.needs_clarification) {
      await db
        .update(serviceRequests)
        .set({
          extractedService: analysis.service || null,
          extractedSkills: analysis.required_skills,
          extractedLocation: analysis.location || null,
          needsClarification: true,
          clarificationQuestion:
            analysis.clarification_question ||
            'يرجى إضافة تفاصيل أكثر حول نوع الخدمة المطلوبة لنتمكن من ترشيح مقدم المهارة المناسب.',
          status: 'needs_clarification',
          analysisSource: 'gemini',
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(eq(serviceRequests.id, req.id));

      return { status: 'needs_clarification', mode: 'gemini' };
    }

    const effectiveCity =
      analysis.city || (req.city && req.city !== 'غير محدد' ? req.city : 'غير محدد');
    const effectiveArea = analysis.area || req.area || null;

    await db
      .update(serviceRequests)
      .set({
        city: effectiveCity,
        area: effectiveArea,
        extractedService: analysis.service,
        extractedSkills: analysis.required_skills,
        extractedLocation: analysis.location || effectiveCity,
        requestedDate: analysis.requested_date || req.requestedDate,
        requestedTime: analysis.requested_time || req.requestedTime,
        needsClarification: false,
        clarificationQuestion: null,
        analysisSource: 'gemini',
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(serviceRequests.id, req.id));

    const matchResult = await runMatchingForRequest(req.id);
    return { status: matchResult.status, mode: 'gemini' };
  } catch (err: unknown) {
    const isMissingKey = err instanceof Error && err.message === 'GEMINI_API_KEY_MISSING';
    const userMessage = isMissingKey
      ? 'خدمة التحليل الذكي غير مهيأة حالياً (مفتاح Gemini API غير مضبوط في إعدادات الخادم). تم حفظ طلبك ويمكنك إعادة المحاولة لاحقاً.'
      : 'تعذر إتمام تحليل الطلب عبر الذكاء الاصطناعي حالياً. تم حفظ طلبك في قاعدة البيانات ويمكنك إعادة المحاولة.';

    await db
      .insert(automationLogs)
      .values({
        operationUuid: opUuid,
        requestId: req.id,
        source: 'gemini',
        eventType: 'analyze_request',
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : 'Unknown Gemini failure',
      })
      .onConflictDoNothing();

    await db
      .update(serviceRequests)
      .set({
        status: 'analysis_failed',
        errorMessage: userMessage,
        updatedAt: new Date(),
      })
      .where(eq(serviceRequests.id, req.id));

    return { status: 'analysis_failed', mode: 'failed', errorMessage: userMessage };
  }
}
