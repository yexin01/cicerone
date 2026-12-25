import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import themeScript from '../../../public/theme.js?raw';
import { setColorScheme } from './testing/environment.ts';
import { setThemePreference, THEME_COLORS, useTheme } from './theme.ts';

const root = document.documentElement;
const meta = () => document.querySelector('meta[name="theme-color"]');

beforeEach(() => {
  localStorage.clear();
  setThemePreference('system');
  root.classList.remove('dark');
  document.head.innerHTML = '<meta name="theme-color" content="">';
});

describe('useTheme', () => {
  it('follows the system while the traveller has not chosen', () => {
    const { result } = renderHook(() => useTheme());
    expect(result.current).toMatchObject({ preference: 'system', resolved: 'light' });
    expect(root).not.toHaveClass('dark');

    act(() => setColorScheme('dark'));
    expect(result.current.resolved).toBe('dark');
    expect(root).toHaveClass('dark');
    expect(meta()).toHaveAttribute('content', THEME_COLORS.dark);
  });

  it('stores an explicit choice and stops following the system', () => {
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setPreference('dark'));
    expect(localStorage.getItem('theme')).toBe('dark');
    expect(root).toHaveClass('dark');

    act(() => result.current.setPreference('light'));
    act(() => setColorScheme('dark'));
    expect(result.current).toMatchObject({ preference: 'light', resolved: 'light' });
    expect(root).not.toHaveClass('dark');
    expect(meta()).toHaveAttribute('content', THEME_COLORS.light);
  });

  it('stores "same as device" as no key at all', () => {
    setThemePreference('dark');
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setPreference('system'));
    expect(localStorage.getItem('theme')).toBeNull();
    expect(result.current.preference).toBe('system');
  });

  it('picks up a change made in another tab', () => {
    const { result } = renderHook(() => useTheme());
    act(() => {
      localStorage.setItem('theme', 'dark');
      window.dispatchEvent(new StorageEvent('storage', { key: 'theme' }));
    });
    expect(result.current.resolved).toBe('dark');
    expect(root).toHaveClass('dark');
  });
});

// public/theme.js runs before the app to avoid a flash; it must reach the same answer
describe('public/theme.js', () => {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs our own static file
  const boot = new Function(themeScript) as () => void;

  it.each([
    { stored: null, system: 'light', expected: 'light' },
    { stored: null, system: 'dark', expected: 'dark' },
    { stored: 'dark', system: 'light', expected: 'dark' },
    { stored: 'light', system: 'dark', expected: 'light' },
    { stored: 'banana', system: 'dark', expected: 'dark' },
  ] as const)('stored $stored on a $system device is $expected', ({ stored, system, expected }) => {
    setColorScheme(system);
    if (stored) localStorage.setItem('theme', stored);
    boot();
    expect(root.classList.contains('dark')).toBe(expected === 'dark');
    expect(meta()).toHaveAttribute('content', THEME_COLORS[expected]);
  });
});
