import { useSyncExternalStore } from 'react';

/**
 * Light / dark / system theme. `system` is stored as the absence of the `theme` key, which is what
 * the previous app did. public/theme.js applies the same rules before first paint; keep the two in
 * step (theme.test.ts does).
 */
export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'theme';
/** Browser chrome colour per theme; equals `--background`. */
export const THEME_COLORS: Record<ResolvedTheme, string> = { light: '#f6f4ef', dark: '#101318' };

const DARK_QUERY = '(prefers-color-scheme: dark)';
const listeners = new Set<() => void>();
/** Used when storage is unavailable, so the choice still holds for this visit. */
let fallback: ThemePreference = 'system';

export function readThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return fallback;
  }
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference !== 'system') return preference;
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
}

export function applyTheme(theme: ResolvedTheme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme]);
}

function refresh(): void {
  applyTheme(resolveTheme(readThemePreference()));
  for (const listener of listeners) listener();
}

export function setThemePreference(preference: ThemePreference): void {
  fallback = preference;
  try {
    if (preference === 'system') localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // private mode or blocked storage: the in-memory fallback applies
  }
  refresh();
}

function onStorage(event: StorageEvent): void {
  if (event.key === null || event.key === THEME_STORAGE_KEY) refresh();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.matchMedia(DARK_QUERY).addEventListener('change', refresh);
    window.addEventListener('storage', onStorage);
    applyTheme(resolveTheme(readThemePreference()));
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.matchMedia(DARK_QUERY).removeEventListener('change', refresh);
      window.removeEventListener('storage', onStorage);
    }
  };
}

function snapshot(): `${ThemePreference}:${ResolvedTheme}` {
  const preference = readThemePreference();
  return `${preference}:${resolveTheme(preference)}`;
}

export interface Theme {
  /** What the traveller chose. */
  preference: ThemePreference;
  /** What is on screen now. */
  resolved: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
}

export function useTheme(): Theme {
  const [preference, resolved] = useSyncExternalStore(subscribe, snapshot).split(':') as [
    ThemePreference,
    ResolvedTheme,
  ];
  return { preference, resolved, setPreference: setThemePreference };
}
