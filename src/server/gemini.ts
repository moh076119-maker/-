import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { isValidIsoDate } from './availability.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY' || apiKey.trim() === '') {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 15000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface AnalyzedServiceRequest {
  service: string;
  required_skills: string[];
  city: string;
  area: string;
  location: string;
  requested_date: string;
  requested_time: string;
  needs_clarification: boolean;
  clarification_question: string;
}

export async function analyzeServiceRequestWithGemini(input: {
  rawDescription: string;
  city?: string | null;
  area?: string | null;
  requestedDate: string;
  requestedTime: string;
  additionalDetails?: string | null;
}): Promise<AnalyzedServiceRequest> {
  const ai = getGeminiClient();
  const baseDateStr = isValidIsoDate(input.requestedDate)
    ? input.requestedDate.trim()
    : new Date().toISOString().slice(0, 10);
  const tomorrowDate = new Date(`${baseDateStr}T12:00:00Z`);
  tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
  const tomorrowIso = tomorrowDate.toISOString().slice(0, 10);

  const cleanInputCity =
    input.city && input.city.trim() !== 'غير محدد' ? input.city.trim() : '';

  const prompt = `
تحليل طلب خدمة باللغة العربية لمنصة «بوصلة» (قد يكتب طالب الخدمة طلبه في محادثة مباشرة دون تعبئة حقول منفصلة):
- نص الطلب في المحادثة: "${input.rawDescription}"
- المدينة المدخلة إن وجدت: "${cleanInputCity}"
- المنطقة/الحي المدخل إن وجد: "${input.area || ''}"
- التاريخ الافتراضي/المدخل: "${baseDateStr}"
- الوقت الافتراضي/المدخل: "${input.requestedTime}"
- تفاصيل إضافية: "${input.additionalDetails || 'لا توجد'}"
- تاريخ اليوم المرجعي: "${baseDateStr}"
- تاريخ الغد المرجعي: "${tomorrowIso}"

المطلوب استخراج JSON منظم يحتوي على:
1. service: اسم الخدمة الرئيسية المطلوبة بالعربية الواضحة (مثل: "صيانة مكيفات" أو "سباكة منزلية" أو "كهربائي"). ميّز بدقة بين المهن المستقلة: إذا طلب العميل "كهربائي" أو "أعمال كهربائية" دون ذكر سيارة أو مركبة، استخرجها كـ "كهربائي" أو "كهرباء منازل" ولا تخلطها مع "كهربائي سيارات" أو "ميكانيكي سيارات". وبالمثل إذا طلب "فني تكييف" دون ذكر سيارة فلا تخلطها مع "تكييف سيارات".
2. required_skills: مصفوفة من المهارات المهنية الدقيقة المطلوبة بالعربية لتنفيذ الطلب.
3. city: اسم المدينة المستخرج من نص الطلب (مثل: "المنصورة"، "الرياض"، "القاهرة")، أو المدينة المدخلة إن وجدت، أو "" إذا لم تُذكر إطلاقاً.
4. area: اسم المنطقة أو الحي المستخرج من النص إن وجد، أو المنطقة المدخلة، أو "".
5. location: الموقع الكامل المستخرج (المدينة والمنطقة معاً).
6. requested_date: التاريخ بصيغة YYYY-MM-DD (إذا ذكر العميل "اليوم" استخدم "${baseDateStr}"، وإذا ذكر "غداً" أو "بكرة" استخدم "${tomorrowIso}"، وإلا استخدم "${baseDateStr}").
7. requested_time: الوقت بصيغة 24 ساعة HH:MM (إذا ذكر العميل وقتاً مثل "8 مساءً" فحوله إلى "20:00"، وإلا استخدم "${input.requestedTime}").
8. needs_clarification: true إذا كان الطلب غامضاً لا يوضح الخدمة المطلوبة إطلاقاً، أو لم يُذكر أي موقع/مدينة لا في النص ولا في الحقول.
9. clarification_question: سؤال توضيحي قصير ومباشر بالعربية إذا كان needs_clarification يساوي true، وإلا نص فارغ "".
`.trim();

  const requestSchema = {
    type: Type.OBJECT,
    properties: {
      service: { type: Type.STRING, description: 'نوع الخدمة المطلوبة بالعربية' },
      required_skills: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'قائمة المهارات المهنية المطلوبة',
      },
      city: { type: Type.STRING, description: 'المدينة المستخرجة' },
      area: { type: Type.STRING, description: 'المنطقة أو الحي المستخرج' },
      location: { type: Type.STRING, description: 'المدينة والمنطقة المطلوبة' },
      requested_date: { type: Type.STRING, description: 'التاريخ بصيغة YYYY-MM-DD' },
      requested_time: { type: Type.STRING, description: 'الوقت بصيغة HH:MM' },
      needs_clarification: { type: Type.BOOLEAN, description: 'هل يحتاج الطلب لتوضيح' },
      clarification_question: { type: Type.STRING, description: 'سؤال التوضيح إن وجد' },
    },
    required: [
      'service',
      'required_skills',
      'city',
      'area',
      'location',
      'requested_date',
      'requested_time',
      'needs_clarification',
      'clarification_question',
    ],
  };

  const systemInstruction =
    'أنت محلل طلبات خدمات محترف لمنصة بوصلة. استخرج فقط البيانات الفعلية المذكورة أو المفهومة مباشرة من طلب العميل في المحادثة. لا تخترع أي أسماء مقدمي خدمات أو مواعيد أو نسب توافق. أعد النتيجة بصيغة JSON مطابقة للمخطط فقط.';

  let response;
  try {
    response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.LOW,
        },
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: requestSchema,
      },
    });
  } catch (primaryErr: unknown) {
    const msg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    const isTransient =
      msg.includes('503') ||
      msg.includes('504') ||
      msg.includes('UNAVAILABLE') ||
      msg.includes('DEADLINE_EXCEEDED') ||
      msg.includes('Deadline expired') ||
      msg.includes('high demand') ||
      msg.includes('aborted') ||
      msg.includes('Timeout');
    if (!isTransient) {
      throw primaryErr;
    }
    response = await ai.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: requestSchema,
      },
    });
  }

  const text = (response.text ?? '').trim();
  if (!text) {
    throw new Error('GEMINI_EMPTY_RESPONSE');
  }

  const parsed = JSON.parse(text) as AnalyzedServiceRequest;
  const parsedCity = parsed.city && parsed.city.trim() !== 'غير محدد' ? parsed.city.trim() : '';
  const resolvedCity = (parsedCity || cleanInputCity).trim();
  const resolvedArea = (parsed.area || input.area || '').trim();
  const resolvedLocation = (
    parsed.location && parsed.location.trim() !== 'غير محدد'
      ? parsed.location
      : resolvedCity
        ? `${resolvedCity}${resolvedArea ? ` - ${resolvedArea}` : ''}`
        : ''
  ).trim();

  const resolvedService = (parsed.service || '').trim();
  let needsClarification = Boolean(parsed.needs_clarification);
  let clarificationQuestion = (parsed.clarification_question || '').trim();

  if (!needsClarification && !resolvedCity && !resolvedLocation) {
    needsClarification = true;
    clarificationQuestion =
      'في أي مدينة أو منطقة تحتاج تنفيذ الخدمة؟ يمكنك كتابة اسم المدينة والحي مباشرة.';
  } else if (!needsClarification && !resolvedService) {
    needsClarification = true;
    clarificationQuestion = 'يرجى توضيح نوع الخدمة أو العطل المطلوب بشكل أدق.';
  }

  return {
    service: resolvedService,
    required_skills: Array.isArray(parsed.required_skills)
      ? parsed.required_skills.map((s) => String(s).trim()).filter(Boolean)
      : [],
    city: resolvedCity,
    area: resolvedArea,
    location: resolvedLocation,
    requested_date: isValidIsoDate(parsed.requested_date || '')
      ? parsed.requested_date.trim()
      : baseDateStr,
    requested_time: /^([01]\d|2[0-3]):[0-5]\d$/.test((parsed.requested_time || '').trim())
      ? parsed.requested_time.trim()
      : input.requestedTime,
    needs_clarification: needsClarification,
    clarification_question: clarificationQuestion,
  };
}

export async function standardizeSkillAliasesWithGemini(
  skillName: string,
  profession: string
): Promise<string[]> {
  try {
    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `المهارة: "${skillName}" ضمن مهنة "${profession}". أعد المرادفات المهنية الشائعة لهذه المهارة في اللغة العربية (بحد أقصى 5 مرادفات) لتوحيد البحث دون إضافة مهارات أخرى غير متعلقة.`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            aliases: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['aliases'],
        },
      },
    });
    const parsed = JSON.parse((response.text ?? '{}').trim()) as { aliases?: string[] };
    return Array.isArray(parsed.aliases)
      ? parsed.aliases.map((a) => String(a).trim()).filter(Boolean).slice(0, 5)
      : [];
  } catch {
    return [];
  }
}
