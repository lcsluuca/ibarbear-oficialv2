import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';

/**
 * Public Firebase Web SDK configuration for client-side Google Sign-In.
 * Reads ONLY public VITE_FIREBASE_* variables (never private service account keys
 * and never falls back to the AI Studio internal Korte project).
 */
const firebaseWebConfig = {
  apiKey: (import.meta.env['VITE_FIREBASE_API_KEY'] as string | undefined)?.trim() || '',
  authDomain: (import.meta.env['VITE_FIREBASE_AUTH_DOMAIN'] as string | undefined)?.trim() || '',
  projectId: (import.meta.env['VITE_FIREBASE_PROJECT_ID'] as string | undefined)?.trim() || '',
  storageBucket:
    (import.meta.env['VITE_FIREBASE_STORAGE_BUCKET'] as string | undefined)?.trim() || '',
  messagingSenderId:
    (import.meta.env['VITE_FIREBASE_MESSAGING_SENDER_ID'] as string | undefined)?.trim() || '',
  appId: (import.meta.env['VITE_FIREBASE_APP_ID'] as string | undefined)?.trim() || '',
};

export const isFirebaseWebAuthConfigured = Boolean(
  firebaseWebConfig.apiKey && firebaseWebConfig.authDomain && firebaseWebConfig.projectId,
);

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

function ensureWebAuth(): Auth {
  if (!isFirebaseWebAuthConfigured) {
    throw new Error(
      'Login com Google não está configurado neste ambiente. Defina as variáveis públicas VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN e VITE_FIREBASE_PROJECT_ID do projeto ibarbear.',
    );
  }
  if (!cachedApp) {
    cachedApp = getApps().length ? getApp() : initializeApp(firebaseWebConfig);
  }
  if (!cachedAuth) {
    cachedAuth = getAuth(cachedApp);
  }
  return cachedAuth;
}

export const auth: Auth | null = isFirebaseWebAuthConfigured ? ensureWebAuth() : null;
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const signInWithGoogle = () => signInWithPopup(ensureWebAuth(), googleAuthProvider);
export const firebaseLogOut = () => {
  if (!isFirebaseWebAuthConfigured) return Promise.resolve();
  return signOut(ensureWebAuth());
};
