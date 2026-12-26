import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { ConfirmHost, Toaster, toast } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { publicConfig, sampleItinerary, setupMswServer, url } from '../../test/msw/server.ts';
import { createTestQueryClient, resetDataLayer } from '../../test/msw/state.ts';
import { OnboardingGate } from './OnboardingGate.tsx';
import { PAIRS } from './quiz.ts';
import { patchState, readState, reloadOnboardingState } from './state.ts';

const server = setupMswServer();

beforeEach(() => {
  resetDataLayer();
  reloadOnboardingState();
  window.history.replaceState(null, '', '/');
  server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
});

function open(path = '/') {
  window.history.replaceState(null, '', path);
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <OnboardingGate />
      <Toaster />
      <ConfirmHost />
    </QueryClientProvider>,
  );
}

const state = () => useProfileStore.getState();
const welcome = () => screen.findByRole('dialog', { name: 'Welcome to Cicerone' });
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', { name }));
const go = (path: string) => act(() => void window.history.pushState(null, '', path));
/** Lets a lazy dialog arrive, if one is on its way. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe('a first visit', () => {
  it('offers the setup, and can be skipped by keyboard without saving anything', async () => {
    const view = open();
    await welcome();
    expect(screen.getByRole('button', { name: 'Start' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(state().profile.onboardingCompleted).toBe(true);
    expect(state().profile.preferences).toEqual({});
    expect(screen.getByText(/Setup skipped/)).toBeInTheDocument();

    view.unmount();
    open();
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('promises storage in this browser, not that the answers never leave it', async () => {
    open();
    const dialog = await welcome();
    expect(dialog).toHaveTextContent('it is saved in this browser');
    expect(dialog).not.toHaveTextContent('stays in this browser');
  });

  it.each(['Skip for now', 'Close'])('is over after "%s"', async (name) => {
    open();
    await welcome();
    await press(name);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(state().profile.onboardingCompleted).toBe(true);
  });

  it('can be left in the middle, which saves none of the answers', async () => {
    open();
    await press('Start');
    await press(/Street food and markets/);
    await press('Skip setup');
    expect(state().profile).toMatchObject({ interests: [], affinities: {}, onboardingCompleted: true });
  });

  it('does not throw answers away for a slip on Escape or the cross', async () => {
    open();
    await press('Start');
    // nothing answered yet, so there is nothing to ask about
    await press('No preference');
    await press(/Galleries and design/);
    await userEvent.keyboard('{Escape}');
    expect(await screen.findByRole('dialog', { name: 'Stop without saving?' })).toBeInTheDocument();
    await press('Keep going');
    expect(screen.getByRole('dialog', { name: 'Your travel taste' })).toBeInTheDocument();
    expect(screen.getByText('Question 3 of 11')).toBeInTheDocument();
    await press('Back');
    expect(screen.getByRole('button', { name: /Galleries and design/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await press('Close');
    await press('Discard answers');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(state().profile).toMatchObject({ interests: [], affinities: {}, onboardingCompleted: true });
  });

  it('closes at once as long as nothing was answered', async () => {
    open();
    await press('Start');
    await press('No preference');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(state().profile.onboardingCompleted).toBe(true);
  });

  it.each(['/shared/abc', '/s#payload', '/import', '/trip/x', '/plan', '/trips', '/profile'])(
    'leaves %s alone',
    async (path) => {
      open(path);
      await settle();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(state().profile.onboardingCompleted).toBe(false);
    },
  );

  it('is still on offer on the start page after a shared link, even with a trip saved from it', async () => {
    open('/shared/abc');
    await settle();
    act(() => void useTripsStore.getState().createTrip(sampleItinerary()));
    go('/');
    await welcome();
  });

  it('turns the answers into the profile and leads on to planning', async () => {
    open();
    await press('Start');
    for (const [index, pair] of PAIRS.entries()) {
      expect(await screen.findByText(`Question ${index + 1} of 11`)).toBeInTheDocument();
      if (index > 0) expect(screen.getByRole('heading', { name: pair.question })).toHaveFocus();
      if (index === 3) await press('No preference');
      else await press(new RegExp(pair.choices[0].label));
    }
    await userEvent.click(screen.getByRole('radio', { name: 'Relaxed' }));
    await press('Next');
    await userEvent.click(screen.getByRole('radio', { name: 'Mid-range' }));
    await press('Next');
    await press('Vegetarian');
    await userEvent.click(screen.getByRole('radio', { name: 'With a stroller' }));
    expect(state().profile.interests).toEqual([]);
    await press('Save and finish');

    expect(await screen.findByRole('heading', { name: 'Here is how Cicerone sees you' })).toHaveFocus();
    expect(screen.getByText('Relaxed pace')).toBeInTheDocument();
    const { profile } = state();
    expect(profile.onboardingCompleted).toBe(true);
    expect(profile.preferences).toEqual({
      pace: 'relaxed',
      budgetStyle: 'mid',
      dietary: ['vegetarian'],
      mobility: 'stroller',
    });
    expect(profile.interests).toContain('food');
    expect(profile.interests).not.toContain('nightlife');
    expect(profile.affinities['street-food']).toBeGreaterThan(0.3);

    await press('Plan my first trip');
    expect(window.location.pathname).toBe('/plan');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('goes back to a question with the answer marked', async () => {
    open();
    await press('Start');
    await press(/A table worth booking/);
    await press('Back');
    expect(screen.getByRole('button', { name: /A table worth booking/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('closes quietly when the answer arrives from another tab', async () => {
    open();
    await welcome();
    act(() => state().completeOnboarding());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/Setup skipped/)).not.toBeInTheDocument();
  });
});

describe('someone who has been here before', () => {
  it('is not told to check a profile that holds nothing', async () => {
    useTripsStore.getState().createTrip(sampleItinerary());
    open();
    expect(await screen.findByText(/tell Cicerone how you like to travel/)).toBeInTheDocument();
    expect(screen.queryByText(/Check what Cicerone knows/)).not.toBeInTheDocument();
    await press('Set up profile');
    expect(window.location.pathname).toBe('/profile');
  });

  it('is not asked, and is told once that the profile can be reviewed', async () => {
    state().updateProfile({ homeCity: 'Turin' });
    const view = open();
    expect(await screen.findByText(/Check what Cicerone knows about you/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(readState()).toMatchObject({ audience: 'returning', reviewNote: 'shown' });

    await press('Review profile');
    expect(window.location.pathname).toBe('/profile');

    view.unmount();
    act(() => toast.dismiss());
    open('/trips');
    await settle();
    expect(screen.queryByText(/Check what Cicerone knows/)).not.toBeInTheDocument();
  });

  it('is not asked when the profile already says something', async () => {
    state().updateProfile({ preferences: { pace: 'packed' } });
    open();
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('gets no note after having done the setup', async () => {
    state().completeOnboarding();
    open();
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/Check what Cicerone knows/)).not.toBeInTheDocument();
  });

  it('is remembered as such on this device', async () => {
    patchState({ audience: 'returning', reviewNote: 'done' });
    open();
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
