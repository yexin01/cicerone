import type { ReactNode } from 'react';
import { useTheme } from '../components/ui/theme.ts';

/**
 * Keeps the page's theme in step with the system setting and with other tabs for as long as the app
 * runs. Components read and change the theme with `useTheme()`.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  useTheme();
  return children;
}
