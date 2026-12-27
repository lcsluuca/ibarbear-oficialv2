import type { DatabaseContext } from '../interfaces/repositories.ts';
import { getHomologFirestoreDriver, type FirestoreDriver } from '../providers/firestore/client.ts';
import { createFirestoreDatabaseContext } from '../providers/firestore/repositories.ts';

/**
 * Firestore-exclusive database context factory (iBarbear Studio 4.0.0-beta.9).
 * Dual-DB switching and PostgreSQL fallbacks have been completely removed from runtime.
 */
export function getDatabaseContext(options?: {
  firestoreDriver?: FirestoreDriver;
}): DatabaseContext {
  const driver = options?.firestoreDriver ?? getHomologFirestoreDriver();
  return createFirestoreDatabaseContext(driver);
}
