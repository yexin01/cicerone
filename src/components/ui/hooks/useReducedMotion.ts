import { useMediaQuery } from './useMediaQuery.ts';

/** True when the traveller asked the system for less movement. */
export function useReducedMotion(): boolean {
  return useMediaQuery('(prefers-reduced-motion: reduce)');
}
