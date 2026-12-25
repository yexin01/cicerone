import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../shared/api.ts';
import { setViewport } from '../components/ui/testing/environment.ts';
import { useProfileStore } from '../lib/stores/profile.ts';
import { useTripsStore } from '../lib/stores/trips.ts';
import { publicConfig, resetDataLayer, sampleItinerary, setupMswServer, url } from '../test/msw/server.ts';
import App from './App.tsx';
import { queryClient } from './queryClient.ts';

const server = setupMswServer();

const slow = { timeout: 8000 }; // the first visit to a lazy page also compiles it
const heading = (name: string) => screen.findByRole('heading', { level: 1, name }, slow);
const visit = (path: string) => window.history.replaceState(null, '', path);
// not getByRole('banner'): jsdom also counts the <header>s of pages, which browsers do not
const appHeader = () => document.querySelector('a[href="#main"] ~ header');

beforeEach(() => {
  resetDataLayer();
  // a traveler who has been through the setup: its dialog would cover the pages under test
  useProfileStore.getState().completeOnboarding();
  queryClient.clear();
  server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
  visit('/');
});

const HOME = 'Plan a trip you can actually take';

describe('routes', () => {
  it.each([
    ['/', HOME, 'Cicerone | AI travel planner'],
    ['/plan', 'Plan your trip', 'New trip | Cicerone'],
    ['/trips', 'My trips', 'My trips | Cicerone'],
    ['/import', 'Import places', 'Import | Cicerone'],
    ['/trip/lisbon-1', 'We could not find that trip', 'Trip not found | Cicerone'],
    ['/trip/lisbon-1/today', 'We could not find that trip', 'Trip not found | Cicerone'],
    ['/trip/lisbon-1/print', 'We could not find that trip', 'Print | Cicerone'],
    ['/profile', 'Your travel profile', 'Profile | Cicerone'],
    ['/shared/abc123', 'This link does not open a trip', 'Shared trip | Cicerone'],
    ['/s#payload', 'This link does not open a trip', 'Shared trip | Cicerone'],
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
    await heading(HOME);
    expect(document.body).toHaveFocus();

    const primary = screen.getByRole('navigation', { name: 'Primary' });
    await userEvent.click(within(primary).getByRole('link', { name: 'My trips' }));
    const trips = await heading('My trips');
    await waitFor(() => expect(trips).toHaveFocus());
    expect(document.title).toBe('My trips | Cicerone');
    expect(within(primary).getByRole('link', { name: 'My trips' })).toHaveAttribute('aria-current', 'page');

    await userEvent.click(within(primary).getByRole('link', { name: 'Profile' }));
    const profile = await heading('Your travel profile');
    await waitFor(() => expect(profile).toHaveFocus());

    act(() => window.history.back());
    const back = await heading('My trips');
    await waitFor(() => expect(back).toHaveFocus());
    expect(document.title).toBe('My trips | Cicerone');
  });

  it('starts new pages at the top and returns to the old position on Back', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo');
    render(<App />);
    await heading(HOME);
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 340 });
    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });

    await userEvent.click(screen.getByRole('link', { name: 'Plan a trip' }));
    await heading('Plan your trip');
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);

    act(() => window.history.back());
    await heading(HOME);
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
    await heading(HOME);
    const primary = screen.getByRole('navigation', { name: 'Primary' });
    expect(primary).toHaveAttribute('data-tabbar');
    expect(appHeader()).not.toContainElement(primary);

    act(() => setViewport(1280, 800));
    expect(screen.getAllByRole('navigation', { name: 'Primary' })).toHaveLength(1);
    expect(appHeader()).toContainElement(screen.getByRole('navigation', { name: 'Primary' }));
  });

  it('gives the trip workspace the whole phone screen', async () => {
    setViewport(390, 844);
    useTripsStore.getState().createTrip(sampleItinerary());
    visit('/trip/trip-florence');
    render(<App />);
    await heading('Two days in Florence');
    expect(appHeader()).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).not.toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Trip views' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Back to my trips' }));
    await heading('My trips');
    expect(appHeader()).not.toBeNull();
  });

  it('switches theme from the header menu and remembers it', async () => {
    render(<App />);
    await heading(HOME);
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
    await heading(HOME);
    expect(screen.queryByText(/You are offline/)).not.toBeInTheDocument();
    onLine.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByText(/You are offline/).closest('[role="status"]')).toBeInTheDocument();
  });
});
