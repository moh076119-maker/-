// In-memory auth token storage only (never persisted to localStorage)
let inMemoryToken: string | null = null;
let inMemoryGuestToken: string | null = null;
const GUEST_TOKEN_STORAGE_KEY = 'bawsala_guest_token';

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setGuestToken(token: string | null): void {
  inMemoryGuestToken = token;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      if (token) {
        window.sessionStorage.setItem(GUEST_TOKEN_STORAGE_KEY, token);
      } else {
        window.sessionStorage.removeItem(GUEST_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage restriction in sandboxed iframes
  }
}

export function getGuestToken(): string | null {
  if (inMemoryGuestToken) return inMemoryGuestToken;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const stored = window.sessionStorage.getItem(GUEST_TOKEN_STORAGE_KEY);
      if (stored) {
        inMemoryGuestToken = stored;
        return stored;
      }
    }
  } catch {
    // ignore storage restriction in sandboxed iframes
  }
  return null;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'BawsalaApp');
  if (inMemoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const guestToken = getGuestToken();
  if (guestToken && !headers.has('X-Bawsala-Guest')) {
    headers.set('X-Bawsala-Guest', guestToken);
  }

  const response = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    // Non-JSON response
  }

  if (!response.ok) {
    const msg =
      typeof data.error === 'string' && data.error
        ? data.error
        : 'حدث خطأ أثناء الاتصال بالخادم';
    throw new ApiError(msg, response.status);
  }

  return data as T;
}
