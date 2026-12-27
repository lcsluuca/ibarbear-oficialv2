import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getEnvConfig } from '../config/env.ts';

const AUTH_ADMIN_APP_NAME = 'ibarbear-auth-admin';

function resolveAuthProjectId(): string {
  const cfg = getEnvConfig();
  const isEmulator = cfg.firebase.usesEmulator;
  const envProj = cfg.firebase.projectId;

  if (cfg.isProduction && isEmulator) {
    throw new Error('Emuladores Firebase Auth são estritamente proibidos em produção.');
  }

  if (isEmulator) {
    const resolved = envProj || 'demo-ibarbear';
    if (resolved !== 'demo-ibarbear') {
      throw new Error(
        `Ambiente emulado Firebase Auth aceita exclusivamente "demo-ibarbear". Recebido: "${resolved}".`,
      );
    }
    return resolved;
  }

  const resolved = envProj || 'ibarbear';
  if (resolved !== 'ibarbear') {
    throw new Error(
      `Ambiente real Firebase Auth aceita exclusivamente "ibarbear". Recebido: "${resolved}".`,
    );
  }
  return resolved;
}

function getOrCreateAuthAdminApp(): App {
  const existing = getApps().find((a) => a.name === AUTH_ADMIN_APP_NAME);
  if (existing) return existing;

  const cfg = getEnvConfig();
  const projectId = resolveAuthProjectId();
  const clientEmail = cfg.firebase.clientEmail;
  const privateKey = cfg.firebase.privateKey;

  if (!cfg.firebase.usesEmulator && clientEmail && privateKey) {
    return initializeApp(
      {
        projectId,
        credential: cert({ projectId, clientEmail, privateKey }),
      },
      AUTH_ADMIN_APP_NAME,
    );
  }

  // Uses GOOGLE_APPLICATION_CREDENTIALS or local Auth emulator automatically.
  return initializeApp({ projectId }, AUTH_ADMIN_APP_NAME);
}

let cachedAuth: Auth | null = null;

export function getAdminAuth(): Auth {
  if (!cachedAuth) {
    cachedAuth = getAuth(getOrCreateAuthAdminApp());
  }
  return cachedAuth;
}

/**
 * Lazy proxy for Firebase Admin Auth targeting strictly standalone project `ibarbear`
 * (or `demo-ibarbear` under emulator). Zero fallback to external or internal projects.
 */
export const adminAuth: Auth = new Proxy({} as Auth, {
  get(_target, prop) {
    const auth = getAdminAuth();
    const val = (auth as unknown as Record<PropertyKey, unknown>)[prop];
    return typeof val === 'function' ? val.bind(auth) : val;
  },
});
