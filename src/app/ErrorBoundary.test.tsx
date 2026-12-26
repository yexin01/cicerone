import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { errorDetails, isChunkLoadError } from './errorDetails.ts';
import { ErrorScreen } from './ErrorScreen.tsx';

function Bomb({ error }: { error?: Error }) {
  if (error) throw error;
  return <p>Fine</p>;
}

const boundary = (error: Error | undefined, resetKey = 'a') => (
  <ErrorBoundary resetKey={resetKey} fallback={({ error }) => <ErrorScreen error={error} fullPage />}>
    <Bomb {...(error ? { error } : {})} />
  </ErrorBoundary>
);

// React reports caught errors on the console; that is expected here
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('ErrorBoundary with ErrorScreen', () => {
  it('offers reload, home and copyable details', async () => {
    const user = userEvent.setup();
    render(boundary(new Error('kaboom')));
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go home' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy error details' }));
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    await expect(navigator.clipboard.readText()).resolves.toContain('kaboom');
  });

  it('recovers when the route changes', () => {
    const { rerender } = render(boundary(new Error('kaboom')));
    rerender(boundary(undefined, 'a'));
    expect(screen.queryByText('Fine')).not.toBeInTheDocument();
    rerender(boundary(undefined, 'b'));
    expect(screen.getByText('Fine')).toBeInTheDocument();
  });

  it.each([
    ['Chromium', 'Failed to fetch dynamically imported module: https://x.test/assets/x.js'],
    ['Firefox', 'error loading dynamically imported module: https://x.test/assets/x.js'],
    ['Safari', 'Importing a module script failed.'],
    ['Vite, for a page with styles of its own', 'Unable to preload CSS for /assets/PrintPage-x.css'],
  ])('explains a failed download of a page (%s)', (_says, message) => {
    const error = new TypeError(message);
    expect(isChunkLoadError(error)).toBe(true);
    render(boundary(error));
    expect(screen.getByRole('heading', { name: 'Cicerone needs a reload' })).toBeInTheDocument();
  });

  it('never puts the query or hash in the details (shared trips travel there)', () => {
    window.history.replaceState(null, '', '/s?t=secret#trip-payload');
    const details = errorDetails(new Error('x'), new Date('2027-01-02T03:04:05Z'));
    expect(details).toContain('Page: /s\n');
    expect(details).toContain('Time: 2027-01-02T03:04:05.000Z');
    expect(details).not.toContain('secret');
    expect(details).not.toContain('trip-payload');
    window.history.replaceState(null, '', '/');
  });
});
