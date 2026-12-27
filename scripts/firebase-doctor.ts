import 'dotenv/config';
import { runFirebaseDoctor } from '../src/database/providers/firestore/connection.ts';

async function main() {
  const report = await runFirebaseDoctor();
  console.log(JSON.stringify({ command: 'firebase:doctor', ...report }, null, 2));

  // Do not fail doctor solely because preview container lacks IAM on Starter Tier,
  // unless critical local config/rules/schema files are missing.
  const criticalMissing =
    !report.schemaCoverage.firestoreRulesExists ||
    !report.schemaCoverage.firestoreIndexesExists ||
    !report.schemaCoverage.blueprintExists ||
    !report.securityChecks.noHardcodedPrivateKeyInEnvExample;

  if (criticalMissing) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      command: 'firebase:doctor',
      status: 'ENVIRONMENT_BLOCKED',
      error: err instanceof Error ? err.message : 'unknown error',
    }),
  );
  process.exit(1);
});
