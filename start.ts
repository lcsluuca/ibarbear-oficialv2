import { createApp, startHttpServer } from './server.ts';
import { redactStringSecrets } from './src/lib/logger.ts';

export { createApp, startHttpServer };

let bootstrapPromise: Promise<void> | null = null;

function logBootstrapEvent(payload: Record<string, unknown>): void {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      category: 'bootstrap',
      ...payload,
    }),
  );
}

/**
 * Unconditional application bootstrap entrypoint (dev via `tsx start.ts` and
 * compiled bundle via `node server.js` or external hosting runner `import('./server.js')`).
 *
 * Intentionally contains ZERO `isEntryPoint` / `require.main === module` /
 * `import.meta.url === process.argv[1]` guards so hosting platforms (Hostinger)
 * that load `server.js` through an external wrapper always invoke `listen()` once
 * well under the 3-second startup budget.
 */
export function startApplication(): Promise<void> {
  if (bootstrapPromise) {
    return bootstrapPromise;
  }

  const bootstrapStartedAtMs = Date.now();
  logBootstrapEvent({
    level: 'info',
    stage: 'bootstrap_start',
    nodeVersion: process.version,
    pid: process.pid,
  });

  bootstrapPromise = createApp({
    attachVite: true,
    listen: true,
    bootstrapStartedAtMs,
  })
    .then(() => undefined)
    .catch((err) => {
      const rawMessage = err instanceof Error ? err.message : String(err);
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: 'critical',
          category: 'bootstrap',
          stage: 'startup_error',
          elapsedMs: Date.now() - bootstrapStartedAtMs,
          error: redactStringSecrets(rawMessage),
        }),
      );
      process.exit(1);
    });

  return bootstrapPromise;
}

void startApplication();
