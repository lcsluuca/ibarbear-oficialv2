import { getEnvConfig, type DatabaseProviderName } from '../../config/env.ts';
import type { DatabaseContext } from '../interfaces/repositories.ts';
import { getHomologFirestoreDriver, type FirestoreDriver } from '../providers/firestore/client.ts';
import { createFirestoreDatabaseContext } from '../providers/firestore/repositories.ts';
import { createPostgresDatabaseContext } from '../providers/postgres/index.ts';

let cachedPostgresCtx: DatabaseContext | null = null;

export function getDatabaseContext(options?: {
  provider?: DatabaseProviderName;
  firestoreDriver?: FirestoreDriver;
}): DatabaseContext {
  const cfg = getEnvConfig();
  const provider = options?.provider ?? cfg.databaseProvider;

  if (provider === 'firestore') {
    if (cfg.isProduction) {
      throw new Error(
        'Fase 1 bloqueia DATABASE_PROVIDER=firestore em produção. Utilize DATABASE_PROVIDER=postgres.',
      );
    }
    const driver = options?.firestoreDriver ?? getHomologFirestoreDriver();
    return createFirestoreDatabaseContext(driver);
  }

  if (!cachedPostgresCtx) {
    cachedPostgresCtx = createPostgresDatabaseContext();
  }
  return cachedPostgresCtx;
}
