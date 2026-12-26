import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, type ChatRequest, type ChatStreamEvent } from '../../../shared/api.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import { setViewport } from '../../components/ui/testing/environment.ts';
import { Toaster } from '../../components/ui/Toaster.tsx';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { createTripsStore, useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  controlledStream,
  createQueryWrapper,
  placeSummary,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  sseResponse,
  url,
} from '../../test/msw/server.ts';
import { resetChatStore } from './chatStore.ts';
import { ChatPanel } from './index.ts';
import { CHAT_STORAGE_KEY } from './storage.ts';

const TRIP = 'trip-florence';
const server = setupMswServer();

beforeEach(() => {
  resetChatStore();
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
  useUiStore.getState().resetForTrip(TRIP);
});

const open = (tripId = TRIP) =>
  render(
    <>
      <ChatPanel tripId={tripId} />
      <Toaster />
    </>,
    { wrapper: createQueryWrapper() },
  );

const box = () => screen.getByRole('textbox', { name: 'Message Cicerone' });
const sendButton = () => screen.getByRole('button', { name: 'Send message' });
const ask = async (text: string) => {
  await userEvent.type(box(), text);
  await userEvent.click(sendButton());
};
const trip = () => useTripsStore.getState().trips[TRIP]!;
const titles = (day = 0) => trip().days[day]?.activities.map((a) => a.title);
/** The conversation itself: the screen reader log repeats its words. */
const conversation = () => within(screen.getByRole('region', { name: 'Conversation' }));
const said = (text: string) => waitFor(() => conversation().getByText(text));
const card = () => screen.findByRole('article', { name: /^Suggested change:/ });
const edit = (...ops: ItineraryOp[]) =>
  act(() => void useTripsStore.getState().applyOps(TRIP, ops, { source: 'user' }));

/** Makes the next replies these events, and records what was sent. */
function answer(...events: ChatStreamEvent[]) {
  const sent: ChatRequest[] = [];
  server.use(
    http.post(url(API_PATHS.chat), async ({ request }) => {
      sent.push((await request.json()) as ChatRequest);
      return sseResponse(events.at(-1)?.type === 'done' ? events : [...events, { type: 'done' }]);
    }),
  );
  return sent;
}

const propose = (summary: string, ...ops: ItineraryOp[]): ChatStreamEvent => ({
  type: 'proposal',
  change: { id: `chg-${summary}`, summary, rationale: 'You asked for it.', ops },
});
const gelato = { title: 'Gelato', type: 'food', durationMinutes: 30 } as const;
const addGelato: ItineraryOp = {
  op: 'add_activity',
  dayNumber: 1,
  activity: { ...gelato, time: '17:00' },
};

describe('proposals', () => {
  it('shows what would change and changes nothing until applied, then can undo', async () => {
    open();
    await ask('Add gelato');
    const suggestion = await card();
    expect(suggestion).toHaveAccessibleName('Suggested change: Add a gelato stop on day 1');
    expect(within(suggestion).getByRole('list', { name: 'Changes' })).toHaveTextContent(
      'Add "Gelato" to Day 1 at 17:00',
    );
    await userEvent.click(within(suggestion).getByRole('button', { name: 'See the new schedule' }));
    const day = within(suggestion).getByRole('list', { name: 'Day 1 after the change' });
    expect(within(day).getByText('Gelato').closest('li')).toHaveTextContent('New');
    expect(titles()).not.toContain('Gelato');

    await userEvent.click(within(suggestion).getByRole('button', { name: /^Apply/ }));
    expect(titles()).toContain('Gelato');
    expect(suggestion).toHaveTextContent('Applied');
    expect(suggestion).toHaveFocus();
    expect(within(suggestion).queryByRole('button', { name: /^Apply/ })).not.toBeInTheDocument();
    expect(within(suggestion).getByRole('list', { name: 'Changes' })).toHaveTextContent('Add "Gelato"');

    await userEvent.click(within(suggestion).getByRole('button', { name: /^Undo/ }));
    expect(titles()).not.toContain('Gelato');
    expect(within(suggestion).getByRole('button', { name: /^Apply/ })).toBeEnabled();
    expect(suggestion).not.toHaveTextContent('Your plan changed');
  });

  it('keeps the change when Apply is double clicked, although Undo takes its place', async () => {
    open();
    await ask('Add gelato');
    const suggestion = await card();
    await userEvent.click(within(suggestion).getByRole('button', { name: /^Apply/ }));
    // In a browser the second click of a double click arrives on whatever is there now.
    fireEvent.click(within(suggestion).getByRole('button', { name: /^Undo/ }), { detail: 2 });
    expect(titles()).toContain('Gelato');
    expect(suggestion).toHaveTextContent('Applied');
  });

  it('dismisses without touching the plan', async () => {
    open();
    await ask('Add gelato');
    const suggestion = await card();
    const before = trip();
    await userEvent.click(within(suggestion).getByRole('button', { name: /^Dismiss/ }));
    expect(suggestion).toHaveTextContent('Dismissed');
    expect(within(suggestion).queryByRole('button')).not.toBeInTheDocument();
    expect(trip()).toBe(before);
  });

  it('says which changes are refused, applies the rest and names what was not applied', async () => {
    edit({ op: 'update_activity', activityId: 'lunch', patch: { isLocked: true } });
    const lunch = titles()?.[1] ?? '';
    answer(propose('Free the afternoon', { op: 'remove_activity', activityId: 'lunch' }, addGelato));
    open();
    await ask('Lighten day 1');
    const suggestion = await card();
    expect(suggestion).toHaveTextContent(`Will not be applied: "${lunch}" is locked`);

    await userEvent.click(
      within(suggestion).getByRole('button', { name: 'Apply 1 of 2: Free the afternoon' }),
    );
    expect(titles()).toContain(lunch);
    expect(titles()).toContain('Gelato');
    expect(suggestion).toHaveTextContent(`Not applied: "${lunch}" is locked`);
    expect(within(suggestion).getByRole('status')).toHaveTextContent('Applied 1 of 2 changes.');
  });

  it('describes the rest as it will be, without what is refused', async () => {
    edit({ op: 'update_activity', activityId: 'uffizi', patch: { isLocked: true } });
    answer(
      propose(
        'A break after the museum',
        { op: 'update_activity', activityId: 'uffizi', patch: { title: 'Uffizi highlights' } },
        { op: 'add_activity', dayNumber: 1, afterActivityId: 'uffizi', activity: gelato },
      ),
    );
    open();
    await ask('Add a break');
    const changes = within(await card()).getByRole('list', { name: 'Changes' });
    expect(changes).toHaveTextContent('"Uffizi" is locked, so only its notes and feedback can change.');
    expect(changes).toHaveTextContent('Add "Gelato" to Day 1 after "Uffizi"');
  });

  it('still names what was refused after it was undone and redone', async () => {
    edit({ op: 'update_activity', activityId: 'lunch', patch: { isLocked: true } });
    answer(propose('Free the afternoon', { op: 'remove_activity', activityId: 'lunch' }, addGelato));
    open();
    await ask('Lighten day 1');
    const suggestion = await card();
    await userEvent.click(within(suggestion).getByRole('button', { name: /^Apply 1 of 2/ }));
    await userEvent.click(within(suggestion).getByRole('button', { name: /^Undo/ }));
    act(() => void useTripsStore.getState().redo(TRIP));
    expect(suggestion).toHaveTextContent('Applied');
    expect(suggestion).toHaveTextContent('Not applied: ');
  });

  it('says so when the plan has the change already', async () => {
    const longer: ItineraryOp = {
      op: 'update_activity',
      activityId: 'duomo',
      patch: { durationMinutes: 200 },
    };
    answer(propose('More time at the Duomo', longer));
    open();
    await ask('More time');
    const suggestion = await card();
    edit(longer);
    expect(suggestion).toHaveTextContent('Your plan already has this change.');
    expect(within(suggestion).getByRole('button', { name: /^Apply/ })).toBeDisabled();
    expect(within(suggestion).getByRole('button', { name: /^Dismiss/ })).toBeEnabled();
  });

  it('cannot be applied when everything in it is refused', async () => {
    edit({ op: 'update_activity', activityId: 'lunch', patch: { isLocked: true } });
    answer(propose('Skip lunch', { op: 'remove_activity', activityId: 'lunch' }));
    open();
    await ask('Skip lunch');
    const suggestion = await card();
    expect(within(suggestion).getByRole('button', { name: /^Apply/ })).toBeDisabled();
    expect(suggestion).toHaveTextContent('None of this can be applied');
  });

  it('checks again when the plan changed since, and leaves alone what changed', async () => {
    answer(propose('Skip lunch', { op: 'remove_activity', activityId: 'lunch' }));
    open();
    await ask('Skip lunch');
    const suggestion = await card();
    expect(suggestion).not.toHaveTextContent('Your plan changed');

    edit({ op: 'update_activity', activityId: 'lunch', patch: { title: 'Lunch with friends' } });
    expect(suggestion).toHaveTextContent('Your plan changed since this was suggested.');
    expect(suggestion).toHaveTextContent('changed after this was suggested');
    expect(within(suggestion).getByRole('button', { name: /^Apply/ })).toBeDisabled();
  });

  it('says so when the plan was edited while the reply was on its way', async () => {
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.chat), () => stream.response()));
    open();
    await ask('Skip lunch');
    await waitFor(() => expect(stream.requested()).toBe(true));
    edit({ op: 'update_activity', activityId: 'duomo', patch: { durationMinutes: 200 } });
    stream.send(propose('Skip lunch', { op: 'remove_activity', activityId: 'lunch' }), { type: 'done' });
    stream.end();
    expect(await card()).toHaveTextContent('Your plan changed since this was suggested.');
  });

  it('names what could not be applied after all', async () => {
    answer(propose('Skip lunch', { op: 'remove_activity', activityId: 'lunch' }));
    open();
    await ask('Skip lunch');
    const suggestion = await card();
    const lunch = titles()?.[1] ?? '';
    const [proposal] = useTripsStore.getState().proposalsFor(TRIP);
    edit({ op: 'update_activity', activityId: 'lunch', patch: { isLocked: true } });
    act(() => void useTripsStore.getState().acceptProposal(TRIP, proposal?.id ?? ''));
    expect(suggestion).toHaveTextContent('Could not apply');
    expect(within(suggestion).getByRole('list', { name: 'Changes' })).toHaveTextContent(`Remove "${lunch}"`);
    expect(suggestion).toHaveTextContent('is locked');
  });

  it('cannot be applied twice', async () => {
    open();
    await ask('Add gelato');
    const suggestion = await card();
    const apply = within(suggestion).getByRole('button', { name: /^Apply/ });
    await userEvent.dblClick(apply);
    expect(titles()?.filter((t) => t === 'Gelato')).toHaveLength(1);
  });

  it('offers no Undo of its own once later edits are on top', async () => {
    open();
    await ask('Add gelato');
    const suggestion = await card();
    await userEvent.click(within(suggestion).getByRole('button', { name: /^Apply/ }));
    edit({ op: 'remove_activity', activityId: 'duomo' });
    expect(within(suggestion).queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument();
    expect(suggestion).toHaveTextContent('edited the plan since');
  });

  it('shows the affected stop on the timeline', async () => {
    answer(propose('Skip lunch', { op: 'remove_activity', activityId: 'lunch' }));
    open();
    await ask('Skip lunch');
    await userEvent.click(within(await card()).getByRole('button', { name: /^Show on timeline/ }));
    expect(useUiStore.getState()).toMatchObject({ selectedDayNumber: 1, selectedActivityId: 'lunch' });
  });

  it('keeps a waiting suggestion reachable after the conversation is cleared', async () => {
    open();
    await ask('Add gelato');
    await card();
    await userEvent.click(screen.getByRole('button', { name: 'Clear conversation' }));
    const waiting = screen.getByRole('region', { name: 'Waiting for your decision' });
    expect(within(waiting).getByRole('article', { name: /^Suggested change:/ })).toBeVisible();
  });

  it('shows that a change to a locked stop was refused before it got this far', async () => {
    answer(
      {
        type: 'tool',
        id: 't',
        name: 'propose_changes',
        status: 'start',
        label: 'Drafting changes to your plan',
      },
      {
        type: 'tool',
        id: 't',
        name: 'propose_changes',
        status: 'error',
        label: 'Drafting changes to your plan',
        summary: '"Uffizi" is locked, so it cannot be removed.',
      },
    );
    open();
    await ask('Remove the Uffizi');
    expect(await screen.findByText('A change was refused')).toBeVisible();
    expect(screen.getByRole('listitem', { name: 'Cicerone' })).toHaveTextContent('"Uffizi" is locked');
  });
});

describe('tool activity', () => {
  it('narrates each step and folds them when they are over', async () => {
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.chat), () => stream.response()));
    open();
    await ask('Plan dinner');
    await waitFor(() => expect(stream.requested()).toBe(true));
    const step = (id: string, status: 'start' | 'done', label: string): ChatStreamEvent => ({
      type: 'tool',
      id,
      name: 'lookup_places',
      status,
      label,
    });
    stream.send(step('a', 'start', 'Looking up ramen'), step('b', 'start', 'Checking the weather'));
    const list = await screen.findByRole('list', { name: 'What Cicerone did' });
    expect(within(list).getByText('Looking up ramen').closest('li')).toHaveTextContent('in progress');

    stream.send(step('a', 'done', 'Looking up ramen'), step('b', 'done', 'Checking the weather'), {
      type: 'done',
    });
    stream.end();
    const folded = await screen.findByRole('button', { name: '2 steps' });
    expect(screen.queryByRole('list', { name: 'What Cicerone did' })).not.toBeInTheDocument();
    await userEvent.click(folded);
    expect(screen.getByRole('list', { name: 'What Cicerone did' })).toHaveTextContent('Checking the weather');
  });
});

describe('live web answers', () => {
  const text = 'Trains are on strike on 5 May.\nBuses run <half> as often, says the union ![x](y).';
  const grounded: ChatStreamEvent = {
    type: 'grounded',
    answer: {
      text,
      generatedAt: '2026-05-01T09:30:00.000Z',
      grounding: {
        sources: [
          { title: 'City transport', url: 'https://transport.example/strike' },
          { title: 'Not a link', url: 'javascript:alert(1)' },
        ],
        searchEntryPointHtml: '<div class="chip">strike florence</div>',
      },
    },
  };

  it('shows the text exactly as returned, apart, with sources, time and suggestions', async () => {
    answer(grounded);
    open();
    await ask('Any strikes?');
    const block = await screen.findByRole('region', { name: 'Live web answer' });
    expect(block.querySelector('p.whitespace-pre-wrap')?.textContent).toBe(text);
    expect(within(block).getByRole('link', { name: /City transport/ })).toHaveAttribute(
      'href',
      'https://transport.example/strike',
    );
    expect(within(block).queryByRole('link', { name: /Not a link/ })).not.toBeInTheDocument();
    expect(block.querySelector('time')).toHaveAttribute('dateTime', '2026-05-01T09:30:00.000Z');
    const frame = within(block).getByTitle('Google Search Suggestions');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts');
    expect(screen.queryByText('strike florence')).not.toBeInTheDocument();
  });

  it('does not call the demo’s scripted answer live', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    answer(grounded);
    open();
    await screen.findByText('Demo mode: the answers are scripted.');
    await ask('Any strikes?');
    const block = await screen.findByRole('region', { name: 'Demo web answer' });
    expect(block).toHaveTextContent('Demo answer, not from the web');
    expect(block).not.toHaveTextContent(/Live from the web|Live results|Retrieved/);
    await waitFor(() => expect(screen.getByRole('log')).toHaveTextContent('A demo answer with sources'));
  });

  it('folds a long answer behind a button, without cutting it', async () => {
    const long = `${'A long sentence about the city. '.repeat(40)}The end.`;
    answer({
      type: 'grounded',
      answer: { text: long, grounding: { sources: [] }, generatedAt: '2026-05-01T09:30:00Z' },
    });
    open();
    await ask('Tell me');
    const block = await screen.findByRole('region', { name: 'Live web answer' });
    await waitFor(() => expect(block).toHaveTextContent('The end.'));
    const more = within(block).getByRole('button', { name: 'Show the whole answer' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);
    expect(within(block).getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not let tildes strike through what was said', async () => {
    const tildes = 'Allow ~20 minutes by bus and ~35 on foot.';
    const source = { title: 'Twice', url: 'https://twice.example' };
    answer({
      type: 'grounded',
      answer: { text: tildes, grounding: { sources: [source, source] }, generatedAt: '2026-05-01T09:30:00Z' },
    });
    const errors = vi.spyOn(console, 'error');
    open();
    await ask('How far?');
    const block = await screen.findByRole('region', { name: 'Live web answer' });
    expect(block).toHaveTextContent(tildes);
    expect(block.querySelector('del')).toBeNull();
    expect(within(block).getAllByRole('link', { name: /Twice/ })).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
  });

  it('puts the sources of grounding events under the reply', async () => {
    answer(
      { type: 'text', delta: 'The guide says so.' },
      {
        type: 'grounding',
        grounding: { sources: [{ title: 'Florence', url: 'https://en.wikivoyage.org/wiki/Florence' }] },
      },
    );
    open();
    await ask('What is nice?');
    const sources = await screen.findByRole('list', { name: 'Sources' });
    expect(within(sources).getByRole('link', { name: /Florence/ })).toBeVisible();
  });
});

describe('places', () => {
  const found = [
    placeSummary({ id: 'n1', name: 'Trattoria Uno', primaryTypeLabel: 'Restaurant' }),
    placeSummary({ id: 'n2', name: 'Due', location: { lat: 43.77, lng: 11.25 } }),
    placeSummary({ id: 'n3', name: 'Tre' }),
    placeSummary({ id: 'n4', name: 'Quattro' }),
  ];

  it('pins them on the map, adds one to the day in view, and opens details', async () => {
    useUiStore.getState().selectDay(2);
    answer({ type: 'places', places: found });
    open();
    await ask('Find dinner');
    const list = await screen.findByRole('list', { name: 'Places found' });
    expect(useUiStore.getState().previewPlaces).toMatchObject({ source: 'chat', places: found });
    expect(within(list).getAllByRole('article')).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));
    expect(within(list).getAllByRole('article')).toHaveLength(4);

    await userEvent.hover(within(list).getByRole('article', { name: 'Due' }));
    expect(useUiStore.getState().previewPlaces?.activeId).toBe('n2');

    await userEvent.click(within(list).getByRole('button', { name: 'Add to day 2: Trattoria Uno' }));
    expect(titles(1)).toContain('Trattoria Uno');
    expect(within(list).getByRole('article', { name: 'Trattoria Uno' })).toHaveTextContent(
      'In your plan, day 2',
    );
    const added = trip().days[1]?.activities.find((a) => a.title === 'Trattoria Uno');
    expect(added).toMatchObject({ type: 'food', place: { provider: 'osm', id: 'n1' } });

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(titles(1)).not.toContain('Trattoria Uno');

    await userEvent.click(within(list).getByRole('button', { name: 'Details for Due' }));
    expect(useUiStore.getState().detailsTarget).toMatchObject({ place: { provider: 'osm', id: 'n2' } });
  });

  it('keeps the keyboard when a button it was on goes away', async () => {
    answer({ type: 'places', places: found.slice(0, 1) }, { type: 'suggestions', prompts: ['More?'] });
    open();
    await ask('Find dinner');
    expect(box()).toHaveFocus();
    const add = await screen.findByRole('button', { name: /^Add to day 1:/ });
    add.focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toContainElement(screen.getByRole('article', { name: 'Trattoria Uno' }));
    await userEvent.click(screen.getByRole('button', { name: 'More?' }));
    expect(box()).toHaveFocus();
  });

  it('does not call up the phone keyboard after a tap', async () => {
    setViewport(390, 844);
    answer({ type: 'suggestions', prompts: ['More?'] });
    open();
    await ask('Hello');
    await userEvent.click(await screen.findByRole('button', { name: 'More?' }));
    expect(box()).not.toHaveFocus();
    expect(screen.getByRole('region', { name: 'Conversation' })).toHaveFocus();
  });

  it('can add to another day', async () => {
    answer({ type: 'places', places: found.slice(0, 1) });
    open();
    await ask('Find dinner');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Choose another day for Trattoria Uno' }),
    );
    await userEvent.click(screen.getByRole('menuitem', { name: 'Day 2' }));
    expect(titles(1)).toContain('Trattoria Uno');
  });

  it('does not copy a Google name or address into the plan', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('googleGlobal'))));
    answer(
      {
        type: 'tool',
        id: 't',
        name: 'lookup_places',
        status: 'start',
        label: 'Looking up dinner near the Duomo',
      },
      {
        type: 'places',
        places: [
          placeSummary({ provider: 'google', id: 'ChIJ1', name: 'GOOGLE NAME', address: 'GOOGLE STREET' }),
        ],
      },
      { type: 'text', delta: 'You could try GOOGLE NAME.' },
    );
    open();
    await ask('Find dinner');
    await userEvent.click(await screen.findByRole('button', { name: /^Add to day 1:/ }));
    const stored = JSON.stringify(trip());
    expect(stored).toContain('Dinner near the Duomo');
    expect(stored).not.toContain('GOOGLE');
    await said('You could try GOOGLE NAME.');
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).toContain('Find dinner');
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).not.toContain('GOOGLE');
  });

  it('does not keep a Google name when the page is left while the reply is arriving', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('googleGlobal'))));
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.chat), () => stream.response()));
    open();
    await ask('Find dinner');
    await waitFor(() => expect(stream.requested()).toBe(true));
    stream.send(
      { type: 'places', places: [placeSummary({ provider: 'google', id: 'ChIJ1', name: 'GOOGLE NAME' })] },
      { type: 'text', delta: 'You could try GOOGLE NAME.' },
    );
    await said('You could try GOOGLE NAME.');
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).toContain('Find dinner');
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).not.toContain('GOOGLE');
    stream.end();
  });
});

describe('memory', () => {
  const memory: ChatStreamEvent = {
    type: 'memory',
    items: [
      {
        id: 'm1',
        kind: 'constraint',
        text: 'Vegetarian',
        source: 'chat',
        confidence: 0.9,
        createdAt: '2026-05-01T10:00:00Z',
      },
    ],
  };
  const saved = () => useProfileStore.getState().profile.memories.map((m) => m.text);

  it('saves nothing until the traveler says so', async () => {
    answer(memory);
    open();
    await ask('I am vegetarian');
    await screen.findByRole('button', { name: 'Remember: Vegetarian' });
    expect(saved()).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Remember: Vegetarian' }));
    expect(saved()).toEqual(['Vegetarian']);
    expect(screen.queryByRole('button', { name: /^Remember:/ })).not.toBeInTheDocument();
    expect(screen.getByText('Remembered: Vegetarian')).toBeVisible();
  });

  it('can be reworded before saving', async () => {
    answer(memory);
    open();
    await ask('I am vegetarian');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit before saving: Vegetarian' }));
    const input = screen.getByRole('textbox', { name: 'What to remember' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Vegetarian, but eats fish{Enter}');
    expect(saved()).toEqual(['Vegetarian, but eats fish']);
  });

  it('can be turned down', async () => {
    answer(memory);
    open();
    await ask('I am vegetarian');
    await userEvent.click(await screen.findByRole('button', { name: 'Not now: Vegetarian' }));
    expect(saved()).toEqual([]);
    expect(useProfileStore.getState().suggestions).toEqual([]);
    expect(screen.queryByText('Remember this?')).not.toBeInTheDocument();
  });

  it('is not offered while personalisation is off', async () => {
    useProfileStore.getState().setLearningEnabled(false);
    const sent = answer({ type: 'text', delta: 'Noted.' }, memory);
    open();
    await ask('I am vegetarian');
    await said('Noted.');
    expect(screen.queryByRole('button', { name: /^Remember:/ })).not.toBeInTheDocument();
    expect(useProfileStore.getState().suggestions).toEqual([]);
    expect(sent[0]).not.toHaveProperty('profile');
    expect(screen.getByText(/your travel profile is not sent/)).toBeVisible();
  });
});

describe('what is sent', () => {
  it('includes the profile, the selection shown in the chips and the history', async () => {
    useUiStore.getState().select('uffizi', { dayNumber: 1 });
    const sent = answer({ type: 'text', delta: 'Yes.' });
    open();
    const chips = screen.getByRole('group', { name: 'Cicerone will consider' });
    expect(chips).toHaveTextContent('Day 1');
    await ask('Is it open?');
    await said('Yes.');
    await ask('And tomorrow?');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]).toMatchObject({
      context: { selectedDayNumber: 1, selectedActivityId: 'uffizi' },
      profile: { version: 1 },
      itinerary: { id: TRIP },
    });
    expect(sent[1]?.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Is it open?'],
      ['model', 'Yes.'],
      ['user', 'And tomorrow?'],
    ]);
  });

  it('leaves out what the traveler removed, until they select something else', async () => {
    useUiStore.getState().select('uffizi', { dayNumber: 1 });
    useUiStore.getState().setUserLocation({ location: { lat: 1, lng: 2 }, at: new Date().toISOString() });
    const sent = answer({ type: 'text', delta: 'Ok.' });
    open();
    await userEvent.click(screen.getByRole('button', { name: /^Leave out .*Uffizi/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Leave out day 1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Leave out my location' }));
    expect(screen.getByRole('group', { name: 'Cicerone will consider' })).toHaveTextContent(
      'your whole trip',
    );
    await ask('Anything else?');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(Object.keys(sent[0]?.context ?? {}).sort()).toEqual(['localTime', 'today']);

    act(() => useUiStore.getState().select('boboli', { dayNumber: 2 }));
    expect(screen.getByRole('group', { name: 'Cicerone will consider' })).toHaveTextContent('Day 2');
  });
});

describe('questions from elsewhere', () => {
  it('fills the box, focuses it and keeps the stop as context', async () => {
    useUiStore.getState().askAssistant({ activityId: 'boboli', text: 'About the gardens: ' });
    const sent = answer({ type: 'text', delta: 'Lovely.' });
    open();
    await waitFor(() => expect(box()).toHaveFocus());
    expect(box()).toHaveValue('About the gardens: ');
    expect(useUiStore.getState().chatRequest).toBeNull();
    expect(screen.getByRole('button', { name: /^Leave out .*Boboli/i })).toBeVisible();
    await userEvent.type(box(), 'busy?{Enter}');
    await waitFor(() => expect(sent[0]).toMatchObject({ context: { selectedActivityId: 'boboli' } }));
  });

  it('replaces an untouched opening with the next, and keeps a touched one', async () => {
    open();
    act(() => useUiStore.getState().askAssistant({ text: 'About Duomo: ' }));
    await waitFor(() => expect(box()).toHaveValue('About Duomo: '));
    act(() => useUiStore.getState().askAssistant({ text: 'About Boboli: ' }));
    await waitFor(() => expect(box()).toHaveValue('About Boboli: '));
    await userEvent.type(box(), 'is it shady?');
    act(() => useUiStore.getState().askAssistant({ text: 'About Uffizi: ' }));
    await waitFor(() => expect(box()).toHaveValue('About Boboli: is it shady?\nAbout Uffizi: '));
  });

  it('sends at once when asked to', async () => {
    const sent = answer({ type: 'text', delta: 'Sunny.' });
    open();
    act(() => useUiStore.getState().askAssistant({ text: 'Weather?', autoSend: true }));
    expect(await said('Sunny.')).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(box()).toHaveValue('');
  });

  it('waits in the box, after what was typed, when it cannot be sent', async () => {
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json(
          publicConfig('openData', { features: { ...publicConfig('openData').features, llm: false } }),
        ),
      ),
    );
    open();
    await screen.findByText(/The assistant needs a language model/);
    act(() => useUiStore.getState().askAssistant({ text: 'Weather?', autoSend: true }));
    await waitFor(() => expect(box()).toHaveValue('Weather?'));
    expect(screen.queryByRole('listitem', { name: 'You' })).not.toBeInTheDocument();
  });
});

describe('the box', () => {
  it('sends on Enter and breaks the line on Shift+Enter', async () => {
    const sent = answer({ type: 'text', delta: 'Ok.' });
    open();
    await userEvent.type(box(), 'one{Shift>}{Enter}{/Shift}two');
    expect(box()).toHaveValue('one\ntwo');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(sent[0]?.messages[0]?.text).toBe('one\ntwo'));
    expect(box()).toHaveValue('');
  });

  it('does not send on the Enter that ends a word written with an input method', () => {
    const sent = answer({ type: 'text', delta: 'Ok.' });
    open();
    fireEvent.change(box(), { target: { value: '近くの美術館' } });
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true });
    // Safari reports that key after the composition is over; only the old code tells it apart
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 });
    expect(box()).toHaveValue('近くの美術館');
    expect(sent).toHaveLength(0);
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 13 });
    expect(box()).toHaveValue('');
  });

  it('breaks the line on Enter on a phone', async () => {
    setViewport(390, 844);
    open();
    await userEvent.type(box(), 'one{Enter}two');
    expect(box()).toHaveValue('one\ntwo');
  });

  it('does not send nothing, or too much, and cuts nothing off', async () => {
    open();
    expect(sendButton()).toBeDisabled();
    await userEvent.type(box(), '   ');
    expect(sendButton()).toBeDisabled();
    await userEvent.clear(box());
    await userEvent.click(box());
    await userEvent.paste('x'.repeat(2100));
    expect(box()).toHaveValue('x'.repeat(2100));
    expect(sendButton()).toBeDisabled();
    expect(screen.getByText(/Too long to send: 2,100 of 2,000/)).toBeVisible();
  });

  it('offers to import a pasted link instead, and hands it to the inbox', async () => {
    open();
    await userEvent.click(box());
    await userEvent.paste('https://blog.example/ten-places');
    await userEvent.click(screen.getByRole('button', { name: 'Import this link instead' }));
    expect(useUiStore.getState().activePanel).toBe('inbox');
    expect(box()).toHaveValue('');
    expect(useUiStore.getState().inboxDraft).toBe('https://blog.example/ten-places');
  });

  it('offers no import for ordinary text', async () => {
    open();
    await userEvent.click(box());
    await userEvent.paste('see https://blog.example please');
    expect(screen.queryByRole('button', { name: 'Import this link instead' })).not.toBeInTheDocument();
  });

  it('dictates when the browser can, only once asked', async () => {
    class Recognition {
      static latest: Recognition | undefined;
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn(() => {
        Recognition.latest = this;
      });
      stop = vi.fn();
      abort = vi.fn();
    }
    vi.stubGlobal('webkitSpeechRecognition', Recognition);
    open();
    expect(Recognition.latest).toBeUndefined();
    await userEvent.click(screen.getByRole('button', { name: 'Dictate message' }));
    expect(screen.getByText(/Listening/)).toBeVisible();
    const say = (transcript: string, isFinal: boolean) =>
      act(() =>
        Recognition.latest?.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] }),
      );
    say('museums near', false);
    expect(screen.getByText('museums near')).toBeVisible();
    expect(box()).toHaveValue('');
    say('museums near me', true);
    expect(box()).toHaveValue('museums near me');

    // two results in one report both arrive
    act(() =>
      Recognition.latest?.onresult?.({
        resultIndex: 0,
        results: [
          { isFinal: true, 0: { transcript: 'and parks' } },
          { isFinal: true, 0: { transcript: 'too' } },
        ],
      }),
    );
    expect(box()).toHaveValue('museums near me and parks too');

    // stopping by hand lets the last words arrive
    const first = Recognition.latest;
    await userEvent.click(screen.getByRole('button', { name: 'Stop dictating' }));
    expect(first?.stop).toHaveBeenCalled();
    act(() => first?.onend?.());
    expect(screen.queryByText(/Listening/)).not.toBeInTheDocument();

    // sending ends it at once; what that session still reports no longer counts
    await userEvent.click(screen.getByRole('button', { name: 'Dictate message' }));
    const second = Recognition.latest;
    await userEvent.click(sendButton());
    expect(second?.abort).toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Dictate message' }));
    act(() => second?.onend?.());
    expect(screen.getByRole('button', { name: 'Stop dictating' })).toBeVisible();
    act(() => Recognition.latest?.onerror?.({ error: 'not-allowed' }));
    expect(screen.getByRole('alert')).toHaveTextContent('microphone is blocked');
  });

  it('does not repeat every half-heard phrase on Android', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Mobile Safari/537.36',
    );
    /** Chrome for Android, at least up to 144, calls every guess final while `continuous` is on. */
    class Recognition {
      static latest: Recognition | undefined;
      continuous = false;
      interimResults = false;
      onresult: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      results: object[] = [];
      start() {
        Recognition.latest = this;
      }
      abort() {}
      hear(transcript: string, over: boolean) {
        const isFinal = over || this.continuous;
        const at = this.results.findIndex((r) => !(r as { isFinal: boolean }).isFinal);
        const index = at === -1 ? this.results.length : at;
        this.results[index] = { isFinal, 0: { transcript } };
        this.onresult?.({ resultIndex: index, results: this.results });
        if (over) this.onend?.();
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', Recognition);
    open();
    await userEvent.click(screen.getByRole('button', { name: 'Dictate message' }));
    act(() => Recognition.latest?.hear('museums', false));
    act(() => Recognition.latest?.hear('museums near', false));
    expect(screen.getByText('museums near')).toBeVisible();
    act(() => Recognition.latest?.hear('museums near me', true));
    expect(box()).toHaveValue('museums near me');
    expect(screen.getByRole('button', { name: 'Dictate message' })).toBeVisible();
  });

  it('says so when the language of the browser cannot be dictated', async () => {
    class Recognition {
      static latest: Recognition | undefined;
      onerror: ((event: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        Recognition.latest = this;
      }
      abort() {}
    }
    vi.stubGlobal('webkitSpeechRecognition', Recognition);
    open();
    await userEvent.click(screen.getByRole('button', { name: 'Dictate message' }));
    act(() => Recognition.latest?.onerror?.({ error: 'language-not-supported' }));
    act(() => Recognition.latest?.onend?.());
    expect(screen.getByRole('alert')).toHaveTextContent('does not support your browser’s language');
  });

  it('has no dictation button where the browser cannot', () => {
    open();
    expect(screen.queryByRole('button', { name: 'Dictate message' })).not.toBeInTheDocument();
  });
});

describe('a reply in progress', () => {
  it('stops the request, keeps what arrived and ignores the rest', async () => {
    const stream = controlledStream();
    let aborted = false;
    server.use(
      http.post(url(API_PATHS.chat), ({ request }) => {
        request.signal.addEventListener('abort', () => (aborted = true));
        return stream.response();
      }),
    );
    open();
    await ask('Tell me everything');
    await waitFor(() => expect(stream.requested()).toBe(true));
    stream.send({ type: 'text', delta: 'Florence is' });
    await said('Florence is');

    await userEvent.click(screen.getByRole('button', { name: 'Stop reply' }));
    expect(screen.getByText('Stopped.')).toBeVisible();
    await waitFor(() => expect(aborted).toBe(true));
    expect(conversation().getByText('Florence is')).toBeVisible();
    expect(sendButton()).toBeVisible();
    expect(box()).toHaveFocus();
  });

  it('only stops when stopped: what is being typed is not sent', async () => {
    const stream = controlledStream();
    let requests = 0;
    server.use(
      http.post(url(API_PATHS.chat), () => {
        requests += 1;
        return stream.response();
      }),
    );
    open();
    await ask('First');
    await waitFor(() => expect(stream.requested()).toBe(true));
    await userEvent.type(box(), 'a follow-up, not yet');
    await userEvent.click(screen.getByRole('button', { name: 'Stop reply' }));
    expect(box()).toHaveValue('a follow-up, not yet');
    expect(screen.getAllByRole('listitem', { name: 'You' })).toHaveLength(1);
    expect(requests).toBe(1);
  });

  it('is not stopped by the second click of a double click on send', async () => {
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.chat), () => stream.response()));
    open();
    await userEvent.type(box(), 'Hello');
    await userEvent.dblClick(sendButton());
    expect(screen.getByRole('button', { name: 'Stop reply' })).toBeVisible();
    expect(screen.queryByText('Stopped.')).not.toBeInTheDocument();
  });

  it('keeps the partial answer and the error when it breaks off, and asks again', async () => {
    server.use(
      http.post(
        url(API_PATHS.chat),
        () =>
          sseResponse([
            { type: 'text', delta: 'Half an' },
            { type: 'error', code: 'upstream_error', message: 'The model is busy.', retryable: true },
          ]),
        { once: true },
      ),
    );
    open();
    await ask('Add gelato');
    const reply = await screen.findByRole('listitem', { name: 'Cicerone' });
    await waitFor(() => expect(reply).toHaveTextContent('The model is busy.'));
    expect(reply).toHaveTextContent('Half an');

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await card()).toBeVisible();
    expect(screen.getAllByRole('listitem', { name: 'You' })).toHaveLength(1);
    expect(conversation().queryByText('Half an')).not.toBeInTheDocument();
  });

  it('can be asked again after signing in', async () => {
    server.use(
      http.post(
        url(API_PATHS.chat),
        () =>
          HttpResponse.json(
            { error: { code: 'unauthorized', message: 'Please sign in to continue.' } },
            { status: 401 },
          ),
        { once: true },
      ),
    );
    open();
    await ask('Add gelato');
    expect(await conversation().findByText('Please sign in to continue.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await card()).toBeVisible();
    expect(screen.getAllByRole('listitem', { name: 'You' })).toHaveLength(1);
  });

  it('tells the assistant which suggestions are still there when it is asked again', async () => {
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.chat), () => stream.response(), { once: true }));
    open();
    await ask('Add gelato');
    await waitFor(() => expect(stream.requested()).toBe(true));
    stream.send(propose('A gelato stop', addGelato));
    await card();
    await userEvent.click(screen.getByRole('button', { name: 'Stop reply' }));

    const sent = answer({ type: 'text', delta: 'It is above.' });
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    await said('It is above.');
    expect(sent[0]?.messages.map((m) => m.text)).toEqual([
      'Suggested change the traveler has not decided on yet: A gelato stop',
      'Add gelato',
    ]);
    expect(await card()).toBeVisible();
  });

  it('gives the words back when nothing could be sent, without doubling them', async () => {
    server.use(http.post(url(API_PATHS.chat), () => HttpResponse.error(), { once: true }));
    open();
    await ask('Add gelato');
    await screen.findByRole('button', { name: 'Try again' });
    await waitFor(() => expect(box()).toHaveValue('Add gelato'));

    await userEvent.click(sendButton());
    expect(await card()).toBeVisible();
    expect(screen.getAllByRole('listitem', { name: 'You' })).toHaveLength(1);
    expect(screen.getAllByRole('listitem', { name: 'Cicerone' })).toHaveLength(1);
    expect(box()).toHaveValue('');
  });

  it('says so when no answer came', async () => {
    answer();
    open();
    await ask('Hello');
    expect(await screen.findByText('No answer came back.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask again' })).toBeVisible();
  });

  it('reads the answer out a sentence at a time', async () => {
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.chat), () => stream.response()));
    open();
    await ask('Tell me');
    await waitFor(() => expect(stream.requested()).toBe(true));
    const log = screen.getByRole('log');
    stream.send({ type: 'text', delta: 'The first sentence. The sec' });
    await waitFor(() => expect(log).toHaveTextContent('The first sentence.'));
    expect(log).not.toHaveTextContent('The sec');
    stream.send({ type: 'text', delta: 'ond **one**.' }, { type: 'done' });
    stream.end();
    await waitFor(() => expect(log).toHaveTextContent('The second one.'));
    expect(log).toHaveTextContent('Reply complete.');
    expect(within(log).getAllByText(/first sentence/)).toHaveLength(1);
  });
});

describe('scrolling', () => {
  it('follows a reply, but not while the reader is looking elsewhere', async () => {
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.chat), () => stream.response()));
    open();
    const region = screen.getByRole('region', { name: 'Conversation' });
    // jsdom lays nothing out, so the sizes are given: a 400px window on `height` of content
    let height = 1000;
    let top = 0;
    Object.defineProperties(region, {
      scrollHeight: { get: () => height },
      clientHeight: { get: () => 400 },
      scrollTop: { get: () => top, set: (value: number) => (top = Math.min(value, height - 400)) },
    });
    const atEnd = () => top === height - 400;
    const grow = async (word: string, to: number) => {
      height = to;
      stream.send({ type: 'text', delta: `${word} ` });
      await waitFor(() => expect(conversation().getByText(new RegExp(word))).toBeVisible());
    };

    await ask('Tell me');
    await waitFor(() => expect(stream.requested()).toBe(true));
    await grow('One.', 1200);
    expect(atEnd()).toBe(true);

    top = 300;
    fireEvent.scroll(region);
    await grow('Two.', 1400);
    expect(top).toBe(300);
    await userEvent.click(screen.getByRole('button', { name: 'Latest' }));
    expect(atEnd()).toBe(true);

    // a wheel turned up stops the following before any scroll is reported
    fireEvent.wheel(region, { deltaY: -40 });
    await grow('Three.', 1600);
    expect(top).toBe(1000);

    // opening something to read it must not jump past it
    fireEvent.scroll(region);
    await userEvent.click(screen.getByRole('button', { name: 'Latest' }));
    stream.send({
      type: 'grounded',
      answer: { text: 'Long. '.repeat(200), grounding: { sources: [] }, generatedAt: '2026-05-01T09:30:00Z' },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show the whole answer' }));
    const reading = top;
    await grow('Four.', 2400);
    expect(top).toBe(reading);
  });
});

describe('states', () => {
  it('tells a screen reader about refusals and things to remember', async () => {
    answer(
      { type: 'tool', id: 't', name: 'propose_changes', status: 'start', label: 'Drafting changes' },
      {
        type: 'tool',
        id: 't',
        name: 'propose_changes',
        status: 'error',
        label: 'Drafting changes',
        summary: '"Uffizi" is locked.',
      },
      {
        type: 'memory',
        items: [
          {
            id: 'm1',
            kind: 'like',
            text: 'Gardens',
            source: 'chat',
            confidence: 1,
            createdAt: '2026-05-01T10:00:00Z',
          },
        ],
      },
    );
    open();
    await ask('I love gardens, drop the Uffizi');
    const log = screen.getByRole('log');
    await waitFor(() => expect(log).toHaveTextContent('Reply complete.'));
    expect(log).toHaveTextContent('A change was refused. "Uffizi" is locked.');
    expect(log).toHaveTextContent('asks whether to remember something');
  });

  it('tells apart a server that cannot be reached', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.error()));
    open();
    expect(
      await screen.findByText(/The server cannot be reached/, undefined, { timeout: 8000 }),
    ).toBeVisible();
  }, 15_000);

  it('says that demo answers are scripted', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    open();
    expect(await screen.findByText('Demo mode: the answers are scripted.')).toBeVisible();
  });

  it('explains a server without a language model and offers no dead ends', async () => {
    const config = publicConfig('openData');
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json({ ...config, features: { ...config.features, llm: false } }),
      ),
    );
    open();
    expect(await screen.findByText(/The assistant needs a language model/)).toBeVisible();
    expect(box()).toBeDisabled();
    for (const starter of within(screen.getByRole('list', { name: 'Suggested questions' })).getAllByRole(
      'button',
    )) {
      expect(starter).toBeDisabled();
    }
  });

  it('keeps what is typed while offline', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    open();
    expect(screen.getByRole('status')).toHaveTextContent('You are offline');
    await userEvent.type(box(), 'Later then{Enter}');
    expect(box()).toHaveValue('Later then');
    expect(sendButton()).toBeDisabled();
    online.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event('online')));
    expect(sendButton()).toBeEnabled();
  });

  it('says when to try again after too many messages', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.use(
      http.post(
        url(API_PATHS.chat),
        () =>
          HttpResponse.json(
            {
              error: {
                code: 'rate_limited',
                message: 'Too many requests. Try again in 20 seconds.',
                retryable: true,
              },
            },
            { status: 429, headers: { 'retry-after': '20' } },
          ),
        { once: true },
      ),
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    open();
    await user.type(box(), 'Add gelato{Enter}');
    expect(await screen.findByRole('button', { name: /^Try again in (20|19) seconds$/ })).toBeDisabled();
    expect(sendButton()).toBeDisabled();
    expect(box()).toHaveValue('Add gelato');
    // once is enough, while the refused reply is on screen
    expect(screen.queryByText(/You can send the next one/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear conversation' }));
    expect(screen.getByText(/You can send the next one in \d+ seconds/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Undo' }));

    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(screen.queryByRole('button', { name: /^Try again in/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await card()).toBeVisible();
    vi.useRealTimers();
  });

  it('gives a wait of minutes in minutes', async () => {
    server.use(
      http.post(url(API_PATHS.chat), () =>
        HttpResponse.json(
          { error: { code: 'rate_limited', message: 'Too many requests.', retryable: true } },
          { status: 429, headers: { 'retry-after': '500' } },
        ),
      ),
    );
    open();
    await userEvent.type(box(), 'Add gelato{Enter}');
    expect(await screen.findByRole('button', { name: 'Try again in 9 minutes' })).toBeDisabled();
  });

  it('starts with questions about this trip, sent on a tap', async () => {
    const sent = answer({ type: 'text', delta: 'Sure.' });
    useUiStore.getState().selectDay(2);
    open();
    const starters = within(screen.getByRole('list', { name: 'Suggested questions' }));
    expect(starters.getByRole('button', { name: 'What should I book ahead?' })).toBeVisible();
    await userEvent.click(starters.getByRole('button', { name: 'Make day 2 less packed' }));
    await waitFor(() => expect(sent[0]?.messages[0]?.text).toBe('Make day 2 less packed'));
  });

  it('keeps what was being typed when a suggestion is tapped', async () => {
    const sent = answer({ type: 'text', delta: 'Done.' });
    open();
    await userEvent.type(box(), 'half a thought');
    await userEvent.click(screen.getByRole('button', { name: 'What should I book ahead?' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(box()).toHaveValue('half a thought');
  });

  it('offers no follow-up questions beside a suggested change, so its buttons stay put', async () => {
    answer(propose('Add a gelato stop on day 1', addGelato), {
      type: 'suggestions',
      prompts: ['And the evening?'],
    });
    open();
    await ask('Gelato?');
    await card();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop reply' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'And the evening?' })).not.toBeInTheDocument();
  });

  it('offers the follow-up questions of the latest reply', async () => {
    const sent = answer(
      { type: 'text', delta: 'Done.' },
      { type: 'suggestions', prompts: ['And the evening?'] },
    );
    open();
    await ask('Morning plans?');
    await userEvent.click(await screen.findByRole('button', { name: 'And the evening?' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.messages.at(-1)?.text).toBe('And the evening?');
  });
});

describe('the saved conversation', () => {
  it('keeps the words across a reload and says what is gone', async () => {
    const first = open();
    await ask('A private question');
    await card();
    const stored = localStorage.getItem(CHAT_STORAGE_KEY) ?? '';
    expect(stored).toContain('A private question');
    expect(stored).toContain('Here is a gelato stop');
    expect(stored).not.toContain('Mercato');
    expect(stored).not.toContain('Add a gelato stop on day 1');
    first.unmount();

    resetChatStore();
    open();
    expect(screen.getByRole('listitem', { name: 'You' })).toHaveTextContent('A private question');
    const reply = screen.getByRole('listitem', { name: 'Cicerone' });
    expect(reply).toHaveTextContent('Here is a gelato stop for the afternoon');
    expect(reply).toHaveTextContent('Results are not saved');
    expect(within(reply).queryByRole('article', { name: 'Mercato Centrale' })).not.toBeInTheDocument();
  });

  it('offers to ask again when the reply was lost', async () => {
    localStorage.setItem(
      CHAT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        conversations: {
          [TRIP]: {
            updatedAt: '2026-05-01T10:00:00Z',
            messages: [{ id: 'u', role: 'user', text: 'Add gelato', createdAt: '2026-05-01T10:00:00Z' }],
          },
        },
      }),
    );
    open();
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(await card()).toBeVisible();
    expect(screen.getAllByRole('listitem', { name: 'You' })).toHaveLength(1);
  });

  it('can be cleared, and brought back', async () => {
    answer({ type: 'text', delta: 'Kept.' });
    open();
    await ask('Remember me');
    await said('Kept.');
    await userEvent.click(screen.getByRole('button', { name: 'Clear conversation' }));
    expect(screen.queryByRole('listitem', { name: 'You' })).not.toBeInTheDocument();
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).not.toContain('Remember me');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('listitem', { name: 'You' })).toHaveTextContent('Remember me');
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).toContain('Remember me');
  });

  it('belongs to its trip', async () => {
    useTripsStore.getState().createTrip(sampleItinerary({ id: 'other' }));
    answer({ type: 'text', delta: 'About Florence.' });
    const view = open();
    await ask('First trip');
    await said('About Florence.');
    await userEvent.type(box(), 'a draft');
    view.rerender(<ChatPanel tripId="other" />);
    expect(screen.queryByText('First trip')).not.toBeInTheDocument();
    expect(box()).toHaveValue('');
    view.rerender(<ChatPanel tripId={TRIP} />);
    expect(screen.getByRole('listitem', { name: 'You' })).toHaveTextContent('First trip');
    expect(box()).toHaveValue('a draft');
  });

  it('follows what another tab wrote', async () => {
    answer({ type: 'text', delta: 'Here.' });
    open();
    await ask('From this tab');
    await said('Here.');
    const file = JSON.parse(localStorage.getItem(CHAT_STORAGE_KEY) ?? '{}') as {
      conversations: Record<string, { messages: object[] }>;
    };
    file.conversations[TRIP]?.messages.push({
      id: 'other-tab',
      role: 'user',
      text: 'From the other tab',
      createdAt: new Date().toISOString(),
    });
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(file));
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: CHAT_STORAGE_KEY })));
    expect(conversation().getByText('From the other tab')).toBeVisible();
    expect(conversation().getByText('Here.')).toBeVisible();
  });

  it('survives a page left while the list of trips is empty for unknown reasons', async () => {
    localStorage.setItem(
      CHAT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        conversations: { elsewhere: { updatedAt: '2026-05-01T10:00:00Z', messages: [] } },
      }),
    );
    useTripsStore.setState({ trips: {} });
    resetChatStore();
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).toContain('elsewhere');
  });

  it('goes with its trip once the page is left', async () => {
    answer({ type: 'text', delta: 'Ok.' });
    const view = open();
    await ask('About a trip to be deleted');
    await said('Ok.');
    view.unmount();
    act(() => void useTripsStore.getState().deleteTrip(TRIP));
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).not.toContain('deleted');
  });

  it('of a trip made in another tab is not deleted by a tab that has not heard of it', async () => {
    answer({ type: 'text', delta: 'Ok.' });
    open();
    await ask('In this tab');
    await said('Ok.');
    // the other tab saves its trip and its words; this one is left before the news arrives
    const other = createTripsStore({ listen: false });
    other.getState().createTrip(sampleItinerary({ id: 'made-elsewhere' }));
    const file = JSON.parse(localStorage.getItem(CHAT_STORAGE_KEY) ?? '{}') as {
      conversations: Record<string, object>;
    };
    file.conversations['made-elsewhere'] = { updatedAt: new Date().toISOString(), messages: [] };
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(file));
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).toContain('made-elsewhere');
  });
});
