import 'dotenv/config';
import fs from 'node:fs';
import {
  diagnoseOfficialFirestoreReadOnly,
  STANDALONE_FIREBASE_PROJECT_ID,
  STANDALONE_FIRESTORE_DATABASE_ID,
} from '../src/database/providers/firestore/connection.ts';

function readInstalledVersion(pkg: string): string {
  try {
    const raw = fs.readFileSync(`node_modules/${pkg}/package.json`, 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version || 'unknown';
  } catch {
    return 'not_installed';
  }
}

async function main() {
  const envProj = process.env['FIREBASE_PROJECT_ID']?.trim();
  const envDb =
    process.env['FIRESTORE_DATABASE_ID']?.trim() || process.env['FIREBASE_DATABASE_ID']?.trim();

  // Strictly targets standalone projects/ibarbear/databases/(default) when unset.
  // ZERO automatic fallback to Korte or ELECE.
  const targetProjectId = envProj || STANDALONE_FIREBASE_PROJECT_ID;
  const targetDatabaseId = envDb || STANDALONE_FIRESTORE_DATABASE_ID;

  const report = await diagnoseOfficialFirestoreReadOnly({
    timeoutMs: 10_000,
    overrideProjectId: targetProjectId,
    overrideDatabaseId: targetDatabaseId,
    allowDefaultDatabase:
      targetDatabaseId === '(default)' && targetProjectId === STANDALONE_FIREBASE_PROJECT_ID,
  });

  const output = {
    command: 'firebase:diagnose',
    readOnly: true,
    neverFallsBackToKorte: true,
    neverFallsBackToSimulation: true,
    targetResource: report.effectiveTarget,
    sdk: {
      firebaseAdmin: readInstalledVersion('firebase-admin'),
      googleCloudFirestore: readInstalledVersion('@google-cloud/firestore'),
      firebaseClient: readInstalledVersion('firebase'),
    },
    envPresence: {
      DATABASE_PROVIDER: process.env['DATABASE_PROVIDER']?.trim() || 'firestore (exclusive)',
      APP_ENV: process.env['APP_ENV']?.trim() || 'development (default)',
      FIREBASE_PROJECT_ID: envProj || '(default->ibarbear)',
      FIRESTORE_DATABASE_ID: envDb || '(default->(default))',
      FIREBASE_PLAN_MODE: process.env['FIREBASE_PLAN_MODE']?.trim() || 'spark',
      FIREBASE_EDITION: process.env['FIREBASE_EDITION']?.trim() || 'standard',
      FIREBASE_REGION: process.env['FIREBASE_REGION']?.trim() || '(esperada: southamerica-east1 — não verificada)',
      FIREBASE_CLIENT_EMAIL: Boolean(process.env['FIREBASE_CLIENT_EMAIL']?.trim()),
      FIREBASE_PRIVATE_KEY: Boolean(process.env['FIREBASE_PRIVATE_KEY']?.trim()),
      GOOGLE_APPLICATION_CREDENTIALS: Boolean(process.env['GOOGLE_APPLICATION_CREDENTIALS']?.trim()),
      FIRESTORE_EMULATOR_HOST: Boolean(process.env['FIRESTORE_EMULATOR_HOST']?.trim()),
    },
    diagnostic: report,
  };

  console.log(JSON.stringify(output, null, 2));

  // Exit 0 only on real connection; exit 2 otherwise so CI detects missing IAM/auth clearly.
  if (report.status !== 'CONNECTED_REAL_FIRESTORE') {
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      command: 'firebase:diagnose',
      status: 'ENVIRONMENT_BLOCKED',
      writesPerformed: 0,
      error: err instanceof Error ? err.message : 'unknown error',
    }),
  );
  process.exit(2);
});
