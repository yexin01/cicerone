/**
 * Runs every live smoke check in this folder, one after another:
 *
 *   npm run smoke:live
 *
 * Each check skips providers that are not configured; the run exits non-zero when a configured
 * provider misbehaves.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const folder = new URL('.', import.meta.url);
const checks = readdirSync(folder)
  .filter((name) => name.endsWith('.ts') && name !== 'all.ts')
  .sort();

const failed = checks.filter((name) => {
  process.stdout.write(`\n=== ${name}\n`);
  // the child inherits this process's environment, the values loaded from .env included
  const { status } = spawnSync(process.execPath, [fileURLToPath(new URL(name, folder))], {
    stdio: 'inherit',
  });
  return status !== 0;
});

process.stdout.write(
  failed.length === 0
    ? '\nEvery live check passed or was skipped.\n'
    : `\nFailed live checks: ${failed.join(', ')}\n`,
);
process.exitCode = failed.length === 0 ? 0 : 1;
