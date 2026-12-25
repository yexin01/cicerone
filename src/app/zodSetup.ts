/**
 * The page's Content Security Policy forbids eval. Zod would probe for it when the first schema is
 * built, which the browser reports as a violation, so this module is the entry point's first import.
 */
import { z } from 'zod';

z.config({ jitless: true });
