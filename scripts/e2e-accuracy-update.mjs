/**
 * Capture / refresh e2e/baselines/accuracy-splashbear-6.json
 * Usage:
 *   npm run e2e:accuracy:update
 *   BASE_URL=https://destinychronicle.com npm run e2e:accuracy:update
 */
import { spawnSync } from 'child_process';

process.env.UPDATE_ACCURACY_BASELINE = '1';
const result = spawnSync(
  'npx',
  ['playwright', 'test', 'e2e/accuracy-snapshot.spec.ts'],
  { stdio: 'inherit', env: process.env, shell: true }
);
process.exit(result.status ?? 1);
