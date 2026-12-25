import { useMediaQuery } from './useMediaQuery.ts';

/** Phone layout: narrower than Tailwind's `md` breakpoint (768 px). */
export function useIsMobile(): boolean {
  return useMediaQuery('(max-width: 767.98px)');
}
