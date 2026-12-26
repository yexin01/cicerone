import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Where a test writes what is broken, and where the stand-in for the internet reads it. */
export const faultsFile = join(tmpdir(), `cicerone-faults-${process.env.E2E_PORT ?? 3100}.json`);
