import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setViewport } from '../components/ui/testing/environment.ts';
import App from './App.tsx';

const slow = { timeout: 8000 }; // the first visit to a lazy page also compiles it
const heading = (name: string) => screen.findByRole('heading', { level: 1, name }, slow);
const visit = (path: string) => window.history.replaceState(null, '', path);
// not getByRole('banner'): jsdom also counts the <header>s of pages, which browsers do not
const appHeader = () => document.querySelector('a[href="#main"] ~ header');

beforeEach(() => {
  localStorage.clear();
  visit('/');
});

describe('routes', () => {
  it.each([
    ['/', 'Trips you can actually walk through.', 'Cicerone | AI travel planner'],
    ['/plan', 'Where to?', 'New trip | Cicerone'],
    ['/trips', 'My trips', 'My trips | Cicerone'],
    ['/trip/lisbon-1', 'Your trip', 'Trip | Cicerone'],
    ['/trip/lisbon-1/today', 'Today', 'Today | Cicerone'],
    ['/profile', 'Profile', 'Profile | Cicerone'],
    ['/shared/abc123', 'Shared trip', 'Shared trip | Cicerone'],
    ['/s#payload', 'Shared trip', 'Shared trip | Cicerone'],
    ['/no/such/page', 'Page not found', 'Page not found | Cicerone'],
    ['/dev/ui', 'UI kit', 'UI kit | Cicerone'],
    ['/dev/ui/workspace', 'Lisbon, slow and steep', 'Workspace demo | Cicerone'],
  ])('%s renders "%s"', async (path, name, title) => {
    visit(path);
    render(<App />);
    expect(await heading(name)).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe(title));
    expect(screen.getByRole('main')).toBeInTheDocument();
  });
});

describe('navigation', () => {
  it('leaves focus alone on first load, then moves it to each new page heading', async () => {
    render(<App />);
    await heading('Trips you can actually walk through.');
    expect(document.body).toHaveFocus();

    const primary = screen.getByRole('navigation', { name: 'Primary' });
    await userEvent.click(within(primary).getByRole('link', { name: 'My trips' }));
    const trips = await heading('My trips');
    await waitFor(() => expect(trips).toHaveFocus());
    expect(document.title).toBe('My trips | Cicerone');
    expect(within(primary).getByRole('link', { name: 'My trips' })).toHaveAttribute('aria-current', 'page');

    await userEvent.click(within(primary).getByRole('link', { name: 'Profile' }));
    const profile = await heading('Profile');
    await waitFor(() => expect(profile).toHaveFocus());

    act(() => window.history.back());
    const back = await heading('My trips');
    await waitFor(() => expect(back).toHaveFocus());
    expect(document.title).toBe('My trips | Cicerone');
  });

  it('starts new pages at the top and returns to the old position on Back', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo');
    render(<App />);
    await heading('Trips you can actually walk through.');
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 340 });
    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });

    await userEvent.click(screen.getByRole('link', { name: 'Plan a trip' }));
    await heading('Where to?');
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);

    act(() => window.history.back());
    await heading('Trips you can actually walk through.');
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith(0, 340));
  });

  it('offers a skip link that focuses the main content without touching the URL', async () => {
    visit('/trips#keep');
    render(<App />);
    await heading('My trips');
    await userEvent.tab();
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.hash).toBe('#keep');
  });
});

describe('shell', () => {
  it('uses one primary navigation: in the header, or a bottom tab bar on phones', async () => {
    setViewport(390, 844);
    render(<App />);
    await heading('Trips you can actually walk through.');
    const primary = screen.getByRole('navigation', { name: 'Primary' });
    expect(primary).toHaveAttribute('data-tabbar');
    expect(appHeader()).not.toContainElement(primary);

    act(() => setViewport(1280, 800));
    expect(screen.getAllByRole('navigation', { name: 'Primary' })).toHaveLength(1);
    expect(appHeader()).toContainElement(screen.getByRole('navigation', { name: 'Primary' }));
  });

  it('gives the trip workspace the whole phone screen', async () => {
    setViewport(390, 844);
    visit('/trip/x');
    render(<App />);
    await heading('Your trip');
    expect(appHeader()).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).not.toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Trip views' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Back to my trips' }));
    await heading('My trips');
    expect(appHeader()).not.toBeNull();
  });

  it('switches theme from the header menu and remembers it', async () => {
    render(<App />);
    await heading('Trips you can actually walk through.');
    const change = screen.getByRole('button', { name: 'Change theme' });
    await userEvent.click(change);
    expect(screen.getByRole('menuitemradio', { name: 'Same as device' })).toBeChecked();
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('dark');

    await userEvent.click(change);
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Same as device' }));
    expect(document.documentElement).not.toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBeNull();
  });

  it('says so when the connection drops', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    render(<App />);
    await heading('Trips you can actually walk through.');
    expect(screen.queryByText(/You are offline/)).not.toBeInTheDocument();
    onLine.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByText(/You are offline/).closest('[role="status"]')).toBeInTheDocument();
  });
});
