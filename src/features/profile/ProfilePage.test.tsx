import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { renderProfileForPrompt } from '../../../shared/personalization.ts';
import { Toaster } from '../../components/ui/index.ts';
import { PROFILE_STORAGE_KEY, useProfileStore } from '../../lib/stores/profile.ts';
import { publicConfig, setupMswServer, url } from '../../test/msw/server.ts';
import { createTestQueryClient, resetDataLayer } from '../../test/msw/state.ts';
import { reloadOnboardingState } from '../onboarding/state.ts';
import { useUnsaved } from './autosave.ts';
import { ProfilePage } from './ProfilePage.tsx';

const server = setupMswServer();

beforeEach(() => {
  resetDataLayer();
  reloadOnboardingState();
  useUnsaved.setState({ fields: 0 });
  window.history.replaceState(null, '', '/profile');
  server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
});

function open() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ProfilePage />
      <Toaster />
    </QueryClientProvider>,
  );
}

const state = () => useProfileStore.getState();
const profile = () => state().profile;
const prefs = () => profile().preferences;
const region = (name: string) => within(screen.getByRole('region', { name }));
const click = (element: Element) => userEvent.click(element);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const select = (name: string | RegExp, value: string) =>
  userEvent.selectOptions(screen.getByRole('combobox', { name }), value);

describe('each section edits its own part of the profile', () => {
  it('basics', async () => {
    open();
    const basics = region('Basics');
    await userEvent.type(basics.getByRole('textbox', { name: 'Your name' }), '  Sam ');
    await userEvent.type(basics.getByRole('combobox', { name: 'Home city' }), 'Bologna');
    await userEvent.type(basics.getByRole('textbox', { name: 'Home airport' }), 'BLQ');
    await select('Home currency', 'CHF');
    await select('Language', 'it');
    await click(basics.getByRole('radio', { name: 'Miles' }));
    await userEvent.tab();

    expect(profile()).toMatchObject({
      displayName: 'Sam',
      homeCity: 'Bologna',
      homeAirport: 'BLQ',
      homeCurrency: 'CHF',
      units: 'imperial',
      preferences: { language: 'it' },
    });
  });

  it('a home city can be taken back out', async () => {
    state().updateProfile({ homeCity: 'Bologna' });
    open();
    await click(button('Clear text'));
    await userEvent.tab();
    expect(profile().homeCity).toBeUndefined();
  });

  it('travel style', async () => {
    open();
    const style = region('Travel style');
    await click(style.getByRole('radio', { name: 'Relaxed' }));
    await select('Day starts', '09:30');
    await select('Day ends', '00:00');
    await click(style.getByRole('radio', { name: /Premium/ }));
    await click(style.getByRole('button', { name: 'Public transport' }));
    await click(style.getByRole('button', { name: 'Walking' }));
    await click(style.getByRole('button', { name: 'Art & Museums' }));
    await userEvent.type(
      style.getByRole('textbox', { name: 'Add your own interest' }),
      'rooftop bars{Enter}',
    );
    // typing the name of a suggestion switches it on instead of adding a second one
    await userEvent.type(style.getByRole('textbox', { name: 'Add your own interest' }), 'nightlife{Enter}');
    await click(style.getByRole('button', { name: 'Crowds' }));
    await userEvent.type(
      style.getByRole('textbox', { name: 'Add something to avoid' }),
      'guided tours{Enter}',
    );
    await userEvent.type(
      style.getByRole('textbox', { name: 'Anything else, in your words' }),
      'No early trains',
    );
    await userEvent.tab();

    expect(prefs()).toEqual({
      pace: 'relaxed',
      dayStart: '09:30',
      dayEnd: '00:00',
      budgetStyle: 'premium',
      transportModes: ['transit', 'walk'],
      loves: ['rooftop bars'],
      avoid: ['crowds', 'guided tours'],
      notes: 'No early trains',
    });
    expect(profile().interests).toEqual(['art', 'nightlife']);

    await click(style.getByRole('button', { name: 'Remove guided tours' }));
    // jsdom does not put a space before visually hidden words; browsers do
    await click(style.getByRole('button', { name: /^No preference ?for pace$/ }));
    await click(style.getByRole('button', { name: /^No preference ?for budget$/ }));
    await click(style.getByRole('button', { name: 'Art & Museums' }));
    expect(prefs().avoid).toEqual(['crowds']);
    expect(prefs().pace).toBeUndefined();
    expect(prefs().budgetStyle).toBeUndefined();
    expect(profile().interests).toEqual(['nightlife']);
  });

  it('needs and companions', async () => {
    open();
    const needs = region('Needs');
    await click(needs.getByRole('button', { name: 'Vegan' }));
    await userEvent.type(
      needs.getByRole('textbox', { name: 'Add another food need' }),
      'no shellfish{Enter}',
    );
    await click(needs.getByRole('radio', { name: /Wheelchair access/ }));
    await select('Longest walk between two stops', '15');
    await select('I usually travel', 'family');
    for (const age of ['9', '0']) {
      await select('Child’s age', age);
      await click(button('Add child'));
    }

    expect(prefs()).toEqual({
      dietary: ['vegan', 'no shellfish'],
      mobility: 'wheelchair',
      maxWalkMinutes: 15,
      companions: 'family',
      kidsAges: [0, 9],
    });

    await click(button('Remove child aged under 1'));
    await click(needs.getByRole('radio', { name: 'No particular needs' }));
    expect(prefs().kidsAges).toEqual([9]);
    expect(prefs().mobility).toBeUndefined();
  });
});

describe('autosave', () => {
  it('saves shortly after typing stops and says so', async () => {
    open();
    const name = screen.getByRole('textbox', { name: 'Your name' });
    await userEvent.type(name, 'Sam ');
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    await waitFor(() => expect(profile().displayName).toBe('Sam'));
    expect(screen.getByText('All changes saved on this device')).toBeInTheDocument();
    // the box keeps what is being typed, trailing space included
    expect(name).toHaveValue('Sam ');
    await userEvent.tab();
    expect(name).toHaveValue('Sam');
  });

  it('saves what is pending when the page is left', async () => {
    const view = open();
    await userEvent.type(screen.getByRole('textbox', { name: 'Home airport' }), 'LIS');
    view.unmount();
    expect(profile().homeAirport).toBe('LIS');
    expect(useUnsaved.getState().fields).toBe(0);
    expect(localStorage.getItem(PROFILE_STORAGE_KEY)).toContain('"homeAirport":"LIS"');
  });

  it('clears a field that was emptied and never goes over the limit', async () => {
    state().updateProfile({ displayName: 'Sam' });
    open();
    const name = screen.getByRole('textbox', { name: 'Your name' });
    await userEvent.clear(name);
    await userEvent.tab();
    expect(profile().displayName).toBeUndefined();
    await userEvent.type(name, 'x'.repeat(90));
    await userEvent.tab();
    expect(profile().displayName).toHaveLength(80);
  });

  it('follows changes from elsewhere, but not over someone typing', async () => {
    open();
    const name = screen.getByRole('textbox', { name: 'Your name' });
    act(() => void state().updateProfile({ displayName: 'From another tab' }));
    expect(name).toHaveValue('From another tab');
    await userEvent.clear(name);
    await userEvent.type(name, 'Mine');
    act(() => void state().updateProfile({ displayName: 'Again elsewhere' }));
    expect(name).toHaveValue('Mine');
  });
});

describe('what the planner is told', () => {
  it('is exactly the text built for the prompt, for plans and for chat', async () => {
    state().updateProfile({ preferences: { pace: 'packed', dietary: ['halal'] }, interests: ['food'] });
    for (let index = 0; index < 20; index += 1) state().addMemory({ text: `Memory ${index}`, kind: 'fact' });
    open();
    await click(button('What the planner is told'));
    const shown = () => screen.getByLabelText('Text sent about you').textContent;
    expect(shown()).toBe(renderProfileForPrompt(profile()));

    await click(screen.getByRole('radio', { name: 'Chat' }));
    expect(shown()).toBe(renderProfileForPrompt(profile(), undefined, { maxMemories: 15 }));

    const learns = () => screen.queryByText(/learning also sends your memories/);
    expect(learns()).toBeInTheDocument();
    await click(screen.getByRole('switch', { name: 'Learn from what I do' }));
    expect(learns()).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Text sent about you')).not.toBeInTheDocument();
    const summary = region('How Cicerone sees you');
    expect(summary.getByText(/the chat is told nothing about you\.$/)).toBeInTheDocument();
  });

  it('updates the summary as the page is edited', async () => {
    open();
    const summary = region('How Cicerone sees you');
    expect(summary.getByText(/Nothing in particular yet/)).toBeInTheDocument();
    await click(screen.getByRole('radio', { name: 'Relaxed' }));
    expect(summary.getByText('Relaxed pace')).toBeInTheDocument();
  });

  it('opens the quick questions again', async () => {
    open();
    await click(button('Answer a few quick questions'));
    const dialog = await screen.findByRole('dialog', { name: 'Your travel taste' });
    await click(within(dialog).getByRole('button', { name: 'Skip setup' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(profile().onboardingCompleted).toBe(false);
  });
});

describe('memories', () => {
  it('can be added, edited, deleted and brought back, each with its origin', async () => {
    const told = state().addMemory({ text: 'Is vegetarian', kind: 'constraint', source: 'chat' });
    state().addMemory({
      text: 'Likes markets',
      kind: 'like',
      source: 'feedback',
      evidence: 'Liked 3 markets',
    });
    open();
    const memories = region('Memories');
    expect(memories.getByText('Told in chat')).toBeInTheDocument();
    expect(memories.getByText('Learned from your edits and ratings · Liked 3 markets')).toBeInTheDocument();

    const add = memories.getByRole('textbox', { name: 'Add something to remember' });
    await userEvent.type(add, 'Loves long lunches{Enter}');
    expect(memories.getByText('Added by you')).toBeInTheDocument();
    await userEvent.type(add, 'loves long lunches!{Enter}');
    expect(screen.getByText('Already remembered.')).toBeInTheDocument();
    expect(profile().memories).toHaveLength(3);

    await click(button('Edit: Likes markets'));
    const box = memories.getByRole('textbox', { name: 'Memory' });
    await userEvent.clear(box);
    await userEvent.type(box, 'Likes flower markets');
    await userEvent.selectOptions(memories.getByRole('combobox', { name: 'Kind of memory' }), 'fact');
    await click(memories.getByRole('button', { name: 'Save' }));
    expect(profile().memories[1]).toMatchObject({ text: 'Likes flower markets', kind: 'fact' });
    expect(button('Edit: Likes flower markets')).toHaveFocus();

    await click(button('Forget: Is vegetarian'));
    expect(profile().memories.map((m) => m.text)).not.toContain('Is vegetarian');
    expect(state().rejected).toHaveLength(1);

    await click(button('Undo'));
    expect(profile().memories[0]).toEqual(told);
    expect(state().rejected).toEqual([]);
  });
});

describe('taste', () => {
  it('shows each score and can forget one, with the way back', async () => {
    state().updateProfile({ affinities: { 'street-food': 0.72, history: 0.25, nightlife: -0.45 } });
    open();
    const taste = region('Taste');
    expect(taste.getByText('+0.7')).toBeInTheDocument();
    // cut, not rounded: 0.25 must not read as the 0.3 the planner hears about
    expect(taste.getByText('+0.2')).toBeInTheDocument();
    expect(taste.getByText('−0.4')).toBeInTheDocument();

    await click(button('Reset street food'));
    expect(profile().affinities).toEqual({ history: 0.25, nightlife: -0.45 });
    await click(button('Undo'));
    expect(profile().affinities['street-food']).toBe(0.72);

    await click(button('Reset all'));
    expect(profile().affinities).toEqual({});
  });
});

describe('data sources', () => {
  it('lists every credit and the map tiles’, one per line', async () => {
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json(
          publicConfig('openData', {
            attributions: ['Text from Wikipedia, CC BY-SA 4.0', 'Weather data by Open-Meteo.com'],
            tiles: {
              url: 'https://tiles.example/{z}/{x}/{y}.png',
              attribution:
                'Tiles <a href="https://tiles.example/terms">Example Maps</a> <img src=x onerror=alert(1)> <a href="javascript:alert(1)">bad</a>',
            },
          }),
        ),
      ),
    );
    open();
    const sources = region('Data sources');
    expect(await sources.findByText('Text from Wikipedia, CC BY-SA 4.0')).toBeInTheDocument();
    expect(sources.getByRole('link', { name: /^OpenStreetMap/ })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/copyright',
    );
    expect(sources.getByRole('link', { name: /^Open-Meteo\.com/ })).toBeInTheDocument();
    // markup from a tile server is read as text and safe links, never inserted
    expect(sources.getByRole('link', { name: /^Example Maps/ })).toHaveAttribute(
      'href',
      'https://tiles.example/terms',
    );
    expect(sources.queryByRole('link', { name: /^bad/ })).not.toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('can be linked to', async () => {
    window.history.replaceState(null, '', '/profile#data-sources');
    const into = vi.spyOn(Element.prototype, 'scrollIntoView');
    open();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Data sources' })).toHaveFocus());
    expect(into).toHaveBeenCalled();
    into.mockRestore();
  });
});
