import { apiRequest } from './api.ts';

export type MobilePushStatus =
  | 'unsupported'
  | 'ios-needs-install'
  | 'default'
  | 'denied'
  | 'subscribed'
  | 'granted-unsubscribed';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

export async function registerAppServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return reg;
  } catch {
    return null;
  }
}

export async function getMobilePushStatus(): Promise<MobilePushStatus> {
  if (isIosDevice() && !isStandaloneMode()) {
    return 'ios-needs-install';
  }
  if (!isPushSupported()) {
    return 'unsupported';
  }
  const perm = Notification.permission;
  if (perm === 'denied') return 'denied';
  if (perm === 'default') return 'default';

  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const existing = reg ? await reg.pushManager.getSubscription() : null;
    return existing ? 'subscribed' : 'granted-unsubscribed';
  } catch {
    return 'granted-unsubscribed';
  }
}

async function fetchOrCreateSubscription(): Promise<PushSubscription> {
  const reg = (await registerAppServiceWorker()) || (await navigator.serviceWorker.ready);
  if (!reg) {
    throw new Error('تعذر تفعيل خدمة الإشعارات في المتصفح');
  }

  const readyReg = await navigator.serviceWorker.ready;
  const existing = await readyReg.pushManager.getSubscription();
  if (existing) {
    return existing;
  }

  const { publicKey } = await apiRequest<{ publicKey: string }>('/api/push/vapid-public-key');
  if (!publicKey) {
    throw new Error('تعذر الحصول على مفتاح الإشعارات من الخادم');
  }

  return readyReg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
}

export async function subscribeUserToMobilePush(): Promise<{ ok: true; status: MobilePushStatus }> {
  if (isIosDevice() && !isStandaloneMode()) {
    throw new Error('على أجهزة iPhone: أضف الموقع إلى الشاشة الرئيسية أولاً ثم فعّل الإشعارات.');
  }
  if (!isPushSupported()) {
    throw new Error('هذا المتصفح لا يدعم إشعارات شريط الجوال');
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();

  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'تم حظر الإشعارات من إعدادات المتصفح؛ يرجى السماح بالإشعارات للموقع.'
        : 'لم يتم منح إذن الإشعارات.'
    );
  }

  const subscription = await fetchOrCreateSubscription();
  await apiRequest('/api/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({ subscription: subscription.toJSON() }),
  });

  window.dispatchEvent(new Event('bawsala:push-status-changed'));
  return { ok: true, status: 'subscribed' };
}

export async function syncUserPushSubscriptionIfGranted(): Promise<void> {
  if (!isPushSupported() || Notification.permission !== 'granted') return;
  try {
    const subscription = await fetchOrCreateSubscription();
    await apiRequest('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    });
  } catch {
    // Non-fatal background sync
  }
}

export async function subscribeStaffToMobilePush(
  getIdToken: () => Promise<string | null>
): Promise<{ ok: true; status: MobilePushStatus }> {
  if (isIosDevice() && !isStandaloneMode()) {
    throw new Error('على أجهزة iPhone: أضف الموقع إلى الشاشة الرئيسية أولاً ثم فعّل الإشعارات.');
  }
  if (!isPushSupported()) {
    throw new Error('هذا المتصفح لا يدعم إشعارات شريط الجوال');
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();

  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'تم حظر الإشعارات من إعدادات المتصفح؛ يرجى السماح بالإشعارات للموقع.'
        : 'لم يتم منح إذن الإشعارات.'
    );
  }

  const idToken = await getIdToken();
  if (!idToken) {
    throw new Error('يرجى تسجيل الدخول بحساب الإدارة أولاً');
  }

  const subscription = await fetchOrCreateSubscription();
  const res = await fetch('/api/admin/push/subscribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    credentials: 'include',
    body: JSON.stringify({ subscription: subscription.toJSON() }),
  });
  if (!res.ok) {
    throw new Error('تعذر حفظ اشتراك إشعارات الإدارة');
  }

  window.dispatchEvent(new Event('bawsala:push-status-changed'));
  return { ok: true, status: 'subscribed' };
}

export async function syncStaffPushSubscriptionIfGranted(
  getIdToken: () => Promise<string | null>
): Promise<void> {
  if (!isPushSupported() || Notification.permission !== 'granted') return;
  try {
    const idToken = await getIdToken();
    if (!idToken) return;
    const subscription = await fetchOrCreateSubscription();
    await fetch('/api/admin/push/subscribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      credentials: 'include',
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    });
  } catch {
    // Non-fatal background sync
  }
}

export async function showForegroundSystemNotification(input: {
  title: string;
  body: string;
  url: string;
  tag: string;
}): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('/');
      if (reg) {
        await reg.showNotification(input.title, {
          body: input.body,
          icon: '/pwa-192x192.png',
          badge: '/badge-96x96.png',
          tag: input.tag,
          dir: 'rtl',
          lang: 'ar',
          data: { url: input.url },
        });
        return;
      }
    }
    const notif = new Notification(input.title, {
      body: input.body,
      icon: '/pwa-192x192.png',
      tag: input.tag,
      dir: 'rtl',
      lang: 'ar',
    });
    notif.onclick = () => {
      window.focus();
      if (input.url.startsWith('/') && !input.url.startsWith('//')) {
        window.dispatchEvent(
          new CustomEvent('bawsala:push-navigate', { detail: { url: input.url } })
        );
      }
      notif.close();
    };
  } catch {
    // Fallback notification unsupported in current context
  }
}
