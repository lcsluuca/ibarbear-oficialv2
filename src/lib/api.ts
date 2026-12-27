import { auth } from './firebase.ts';

// In-memory session token for email/password & demo sessions (never persisted to localStorage/sessionStorage).
let memorySessionToken: string | null = null;
let memorySuperadminToken: string | null = null;

export function setMemorySessionToken(token: string | null) {
  memorySessionToken = token;
}

export function getMemorySessionToken(): string | null {
  return memorySessionToken;
}

export function setSuperadminToken(token: string | null) {
  memorySuperadminToken = token;
}

export function getSuperadminToken(): string | null {
  return memorySuperadminToken;
}

export async function getActiveBearerToken(): Promise<string | null> {
  if (memorySessionToken) return memorySessionToken;
  if (auth) {
    try {
      await auth.authStateReady();
      if (auth.currentUser) {
        return await auth.currentUser.getIdToken();
      }
    } catch {
      // Ignore Firebase state errors when unauthenticated
    }
  }
  return null;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T = unknown>(
  path: string,
  init: RequestInit & {
    requireAuth?: boolean;
    useSuperadmin?: boolean;
    timeoutMs?: number;
    retries?: number;
  } = {},
): Promise<T> {
  const {
    requireAuth = false,
    useSuperadmin = false,
    timeoutMs = 15000,
    retries,
    ...fetchInit
  } = init;
  const method = (fetchInit.method || 'GET').toUpperCase();
  const maxRetries = retries !== undefined ? retries : method === 'GET' ? 2 : 0;

  const headers = new Headers(fetchInit.headers);
  headers.set('X-Requested-With', 'KorteSPA');

  if (typeof fetchInit.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (useSuperadmin && memorySuperadminToken) {
    headers.set('Authorization', `Bearer ${memorySuperadminToken}`);
  } else {
    const token = await getActiveBearerToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    } else if (requireAuth) {
      // Allow HttpOnly session cookie fallback if present
    }
  }

  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (fetchInit.signal) {
      fetchInit.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const response = await fetch(path, {
        ...fetchInit,
        headers,
        credentials: 'include',
        signal: controller.signal,
      });

      clearTimeout(timer);

      const text = await response.text();
      let data: unknown = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { error: text };
        }
      }

      if (!response.ok) {
        const isTransient =
          response.status === 502 || response.status === 503 || response.status === 504;
        if (isTransient && attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
          continue;
        }
        const errObj = (data && typeof data === 'object' ? data : {}) as {
          error?: string;
          code?: string;
        };
        throw new ApiError(
          errObj.error || 'Não foi possível concluir a solicitação.',
          response.status,
          errObj.code,
        );
      }

      return data as T;
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof ApiError) {
        throw err;
      }
      lastError = err;
      if (attempt < maxRetries && !fetchInit.signal?.aborted) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
    }
  }

  if (lastError instanceof Error && lastError.name === 'AbortError') {
    throw new ApiError('Tempo limite esgotado. Verifique sua conexão e tente novamente.', 0, 'TIMEOUT');
  }
  throw new ApiError('Sem conexão com o servidor no momento. Tente novamente.', 0, 'NETWORK');
}

