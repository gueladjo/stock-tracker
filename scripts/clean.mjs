/**
 * Remove build outputs, test reports, screenshots, and optionally node_modules.
 *
 *   npm run clean               # deletes generated outputs + node_modules
 *   npm run clean -- --keep-deps # keeps node_modules
 */
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const keepDeps = process.argv.includes('--keep-deps');
const targets = [
  'dist',
  'dev-dist',
  'playwright-report',
  'test-results',
  'coverage',
  'screenshots',
  'work',
  'worker/.wrangler',
  ...(keepDeps ? [] : ['node_modules']),
];

for (const target of targets) {
  rmSync(resolve(process.cwd(), target), { recursive: true, force: true });
}
console.log(`Cleaned: ${targets.join(', ')}`);
