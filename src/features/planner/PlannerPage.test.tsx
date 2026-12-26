import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, GenerateRequestSchema, type GenerateRequest } from '../../../shared/api.ts';
import { todayInTimeZone } from '../../../shared/engine/time.ts';
import type { WishlistItem } from '../../../shared/schemas.ts';
import { Toaster } from '../../components/ui/index.ts';
import { useGenerationStore } from '../../lib/stores/generation.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  controlledStream,
  createTestQueryClient,
  planStream,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  sseResponse,
  url,
} from '../../test/msw/server.ts';
import type { Session } from '../auth/index.ts';
import { leaveForSetup, takeForSetup } from '../import/handoff.ts';
import { useInboxStore } from '../import/inbox.ts';
import { flexibleStart } from './dates.ts';
import { loadDraft, saveDraft } from './draft.ts';
import { PlannerPage, PlanSummary, startFromIdea } from './index.ts';
import { emptyDraft } from './model.ts';

const account = vi.hoisted((): { session: Session } => ({
  session: { status: 'signed-out', user: null },
}));
vi.mock('../auth/index.ts', async (original) => ({
  ...(await original<object>()),
  useSession: () => account.session,
}));

const server = setupMswServer();

beforeEach(() => {
  resetDataLayer();
  account.session = { status: 'signed-out', user: null };
  useInboxStore.getState().reload();
  window.history.replaceState(null, '', '/plan');
  // only the calendar is frozen; timers run as usual
  vi.useFakeTimers({ toFake: ['Date'] });
  // local noon: the form counts from the traveler's own date
  vi.setSystemTime(new Date(2026, 4, 1, 12));
});
afterEach(() => {
  vi.useRealTimers();
});

function open() {
  const user = userEvent.setup();
  const view = render(
    <StrictMode>
      <QueryClientProvider client={createTestQueryClient()}>
        <PlannerPage />
        <Toaster />
      </QueryClientProvider>
    </StrictMode>,
  );
  return { user, ...view };
}

/** Records what is sent to be planned; answers with a finished plan unless told otherwise. */
function planning(answer: () => Response = () => sseResponse(planStream(sampleItinerary()))) {
  const sent: GenerateRequest[] = [];
  server.use(
    http.post(url(API_PATHS.tripsGenerate), async ({ request }) => {
      sent.push(GenerateRequestSchema.parse(await request.json()));
      return answer();
    }),
  );
  return sent;
}

const destination = () => screen.getByRole('combobox', { name: 'Destination' });
const submit = () => screen.getByRole('button', { name: 'Plan my trip' });
const ready = () => waitFor(() => expect(submit()).toBeEnabled());

async function ask(user: ReturnType<typeof userEvent.setup>, where = 'Rome') {
  await user.type(destination(), where);
  await ready();
  await user.click(submit());
}

describe('the planner form', () => {
  it('asks for a destination before anything is sent', async () => {
    const sent = planning();
    const { user } = open();
    await ready();
    await user.click(submit());
    expect(screen.getByRole('alert')).toHaveTextContent('Say where you want to go.');
    expect(destination()).toHaveFocus();
    expect(destination()).toHaveAttribute('aria-invalid', 'true');
    expect(sent).toEqual([]);
  });

  it('sends exactly what an untouched form shows', async () => {
    const sent = planning();
    const { user } = open();
    await ask(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    const { input } = sent[0]!;
    expect(input).toMatchObject({
      destination: 'Rome',
      startDate: '2026-05-15',
      durationDays: 3,
      travelers: 2,
      currency: 'EUR',
      interests: [],
    });
    expect(input.budgetAmount).toBeUndefined();
    expect(input.logistics.accommodation).toEqual({ name: '', address: '' });
  });

  it('can be completed with the keyboard alone', async () => {
    const sent = planning();
    const { user } = open();
    await ready();
    destination().focus();
    await user.keyboard('Rom');
    // the list may also offer the text as typed; the first row is the suggestion
    await screen.findAllByRole('option', { name: /Rom/ });
    await user.keyboard('{ArrowDown}{Enter}');
    submit().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.input.destinationPlace?.placeId).toBe('osm:node/1');
  });

  it('does not take Enter in a box with suggestions for the start of a plan', async () => {
    const sent = planning();
    const { user } = open();
    await ready();
    await user.type(destination(), 'Rom{Enter}');
    await screen.findAllByRole('option', { name: /Rom/ });
    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowDown}{Enter}{Enter}');
    expect(screen.queryByRole('heading', { name: /^Planning/ })).not.toBeInTheDocument();
    expect(destination()).toHaveFocus();
    expect(sent).toEqual([]);

    // in a plain box it does what it does in every form
    await user.type(screen.getByRole('textbox', { name: /Budget/ }), '900{Enter}');
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it('starts from the profile and lets one trip differ without changing it', async () => {
    useProfileStore.getState().updateProfile({
      interests: ['art'],
      homeCurrency: 'GBP',
      preferences: { pace: 'relaxed', dietary: ['vegan'] },
    });
    const before = useProfileStore.getState().profile;
    const sent = planning();
    const { user } = open();
    expect(screen.getByRole('radio', { name: /Relaxed/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Art & Museums' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('combobox', { name: 'Currency' })).toHaveValue('GBP');

    await user.click(screen.getByRole('radio', { name: /Packed/ }));
    await user.click(screen.getByRole('button', { name: 'Art & Museums' }));
    await user.click(screen.getByRole('button', { name: 'Food & Dining' }));
    expect(screen.getByRole('button', { name: 'Use my profile: pace' })).toBeInTheDocument();
    await ask(user);

    await waitFor(() => expect(sent).toHaveLength(1));
    const { input, profile } = sent[0]!;
    expect(input.preferences).toMatchObject({ pace: 'packed', dietary: ['vegan'] });
    expect(input.interests).toEqual(['food']);
    expect(input.currency).toBe('GBP');
    expect(profile).toMatchObject({ preferences: { pace: 'packed' }, interests: ['food'] });
    expect(useProfileStore.getState().profile).toEqual(before);
  });

  it('turns the rough month into exact dates in that month, and back', async () => {
    const { user } = open();
    await user.click(screen.getByRole('radio', { name: 'A rough month' }));
    const month = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Month' });
    const later = month.options[5]!.value;
    await user.selectOptions(month, later);
    await user.click(screen.getByRole('radio', { name: 'Exact dates' }));
    const start = screen.getByLabelText<HTMLInputElement>('Start date');
    expect(start.value).toBe(flexibleStart(later, todayInTimeZone(), 3));

    // a day of their own in that month is not moved
    fireEvent.change(start, { target: { value: `${later}-20` } });
    await user.click(screen.getByRole('radio', { name: 'A rough month' }));
    expect(screen.getByRole('combobox', { name: 'Month' })).toHaveValue(later);
    await user.click(screen.getByRole('radio', { name: 'Exact dates' }));
    expect(screen.getByLabelText('Start date')).toHaveValue(`${later}-20`);

    // and the month follows the day
    const other = month.options[8]!.value;
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: `${other}-02` } });
    await user.click(screen.getByRole('radio', { name: 'A rough month' }));
    expect(screen.getByRole('combobox', { name: 'Month' })).toHaveValue(other);
  });

  it('never sends a head count next to company it cannot be', async () => {
    useProfileStore.getState().updateProfile({ preferences: { companions: 'solo' } });
    const sent = planning();
    const { user } = open();
    const company = screen.getByRole('combobox', { name: 'Who is going' });
    const travelers = screen.getByRole('spinbutton', { name: 'Travelers' });
    expect(company).toHaveDisplayValue('Just me');
    expect(screen.getByText('From your profile')).toBeInTheDocument();
    expect(travelers).toHaveValue('1');

    await user.click(screen.getByRole('button', { name: 'Increase travelers' }));
    expect(company).toHaveDisplayValue('No preference');
    expect(screen.queryByText('From your profile')).not.toBeInTheDocument();
    await user.selectOptions(company, 'Family with children');
    expect(travelers).toHaveValue('2');
    await user.type(screen.getByRole('textbox', { name: 'Children’s ages' }), '4, 9');
    await ask(user);
    // the traveler said two, and the ages say otherwise: theirs to sort out
    expect(screen.getByText(/Raise it, remove an age or change who is going/)).toBeInTheDocument();
    await user.selectOptions(company, 'A couple');
    await user.click(submit());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.input).toMatchObject({ travelers: 2, preferences: { companions: 'couple' } });
    expect(sent[0]!.input.preferences).not.toHaveProperty('kidsAges');
    expect(sent[0]!.profile?.preferences).toMatchObject({ companions: 'couple' });
  });

  it('says so at once when a pasted text is too long, and sends no part of it', async () => {
    const sent = planning();
    const { user } = open();
    await user.type(destination(), 'Rome');
    await user.click(screen.getByRole('button', { name: /Anything else/ }));
    const notes = screen.getByRole('textbox', { name: 'Notes for the planner' });
    await user.click(notes);
    await user.paste('No boats. '.repeat(300));
    expect(notes).toHaveAccessibleDescription(/Shorten this to 1,900 characters. It has 2,999/);
    // folded away, it opens again when it stands in the way
    await user.click(screen.getByRole('button', { name: /Anything else/ }));
    expect(notes).toBeVisible();
    await user.click(submit());
    expect(notes).toHaveFocus();
    expect(sent).toHaveLength(0);
  });

  it('says when a list holds more must-sees than one plan takes', async () => {
    const { user } = open();
    await user.click(screen.getByRole('button', { name: /Must-sees and saved places/ }));
    const list = Array.from({ length: 16 }, (_, i) => `Place ${i + 1}`);
    await user.click(screen.getByRole('textbox', { name: 'Must-sees' }));
    await user.paste(list.slice(0, 15).join('\n'));
    expect(screen.queryByText(/One plan takes up to 15 must-sees/)).not.toBeInTheDocument();
    await user.paste(`\n${list[15]}`);
    expect(screen.getByText(/One plan takes up to 15 must-sees/)).toBeInTheDocument();
  });

  it('keeps what was typed through a reload', async () => {
    const first = open();
    await first.user.type(destination(), 'Kyoto');
    await first.user.click(screen.getByRole('button', { name: 'Increase days' }));
    await first.user.type(screen.getByRole('textbox', { name: 'Budget for everyone' }), '1,200');
    first.unmount();

    const sent = planning();
    const { user } = open();
    expect(destination()).toHaveValue('Kyoto');
    expect(screen.getByRole('textbox', { name: 'Budget for everyone' })).toHaveValue('1,200');
    await ready();
    await user.click(submit());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.input).toMatchObject({ durationDays: 4, budgetAmount: 1200, currency: 'EUR' });
  });

  it('refuses a budget it cannot read instead of guessing', async () => {
    const sent = planning();
    const { user } = open();
    await user.type(screen.getByRole('textbox', { name: 'Budget for everyone' }), 'about 500');
    await ask(user);
    expect(screen.getByRole('textbox', { name: 'Budget for everyone' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(sent).toEqual([]);
  });

  it('does not wipe the address when the hotel name is typed after it', async () => {
    const sent = planning();
    const { user } = open();
    await user.click(screen.getByRole('button', { name: /Where you are staying/ }));
    await user.type(screen.getByRole('textbox', { name: /Address/ }), 'Via Roma 1');
    await user.type(screen.getByRole('combobox', { name: 'Hotel or place you are staying' }), 'Casa Bella');
    await ask(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.input.logistics.accommodation).toMatchObject({
      name: 'Casa Bella',
      address: 'Via Roma 1',
    });
  });

  async function readBooking(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /Getting there and away/ }));
    await user.click(screen.getByRole('button', { name: 'Import a booking' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a booking' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Confirmation text' }), 'Flight AZ 100');
    await user.click(within(dialog).getByRole('button', { name: 'Read booking' }));
    return screen.findByRole('dialog', { name: 'Check what was found' });
  }

  it('fills the arrival from a reviewed booking, with the traveler’s correction', async () => {
    const sent = planning();
    const { user } = open();
    const review = await readBooking(user);
    const time = within(review).getByLabelText('Time');
    expect(time).toHaveValue('10:40');
    await user.clear(time);
    await user.type(time, '11:15');
    await user.click(within(review).getByRole('button', { name: 'Use these details' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import a booking' })).toHaveFocus();
    expect(screen.getByLabelText('Arrival time')).toHaveValue('11:15');
    await ask(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.input.logistics.arrival).toMatchObject({ location: 'FLR', time: '11:15' });
  });

  it('takes over a booking that was read before there was a trip, once', async () => {
    leaveForSetup({
      logistics: { arrival: { type: 'flight', location: 'FLR', time: '10:40' } },
      startDate: '2026-06-03',
      kind: 'flight',
      found: ['Arrival flight'],
    });
    open();
    expect(await screen.findByLabelText('Arrival time')).toHaveValue('10:40');
    expect(screen.getByLabelText('Start date')).toHaveValue('2026-06-03');
    expect(takeForSetup()).toBeUndefined();
  });

  it('never writes a booking into a trip that already exists', async () => {
    const id = useTripsStore.getState().createTrip(sampleItinerary());
    const before = useTripsStore.getState().trips[id];
    const { user } = open();
    const review = await readBooking(user);
    expect(within(review).queryByRole('combobox', { name: 'Add to trip' })).not.toBeInTheDocument();
    await user.click(within(review).getByRole('button', { name: 'Use these details' }));

    expect(screen.getByLabelText('Arrival time')).toHaveValue('10:40');
    expect(useTripsStore.getState().trips[id]).toBe(before);
    expect(useTripsStore.getState().canUndo(id)).toBe(false);
  });

  it('keeps the chosen dates and says so when the booking is for another day', async () => {
    server.use(
      http.post(url(API_PATHS.importBooking), () =>
        HttpResponse.json({
          logistics: { arrival: { type: 'flight', location: 'FLR', time: '10:40' } },
          startDate: '2026-06-03',
          kind: 'flight',
          found: ['Arrival flight'],
        }),
      ),
    );
    const { user } = open();
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-06-10' } });
    const review = await readBooking(user);
    await user.click(within(review).getByRole('button', { name: 'Use these details' }));

    expect(screen.getByLabelText('Start date')).toHaveValue('2026-06-10');
    expect(screen.getByText(/The booking is for .*Jun 3.*Your start date stays/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-06-03' } });
    expect(screen.queryByText(/The booking is for/)).not.toBeInTheDocument();
  });
});

describe('saved places', () => {
  const keep = (item: Partial<WishlistItem> & { id: string }) =>
    useInboxStore.getState().keep({
      type: 'url',
      content: 'https://example.com/guide',
      createdAt: '2026-04-30T10:00:00Z',
      ...item,
    });
  const openPlaces = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: /Must-sees and saved places/ }));

  it('offers what was saved for later, and plans only what is ticked', async () => {
    keep({
      id: 'later-1',
      analysis: { possibleName: 'Rome guide', summary: '', tags: [] },
      places: [
        {
          name: 'Bar Luce',
          city: 'Rome',
          place: { provider: 'google', id: 'g1', name: 'Luce from Google', address: 'Google Street 1' },
        },
        { name: 'Forte Sconosciuto', city: 'Rome' },
      ],
    });
    // nothing in it that the planner could use
    keep({ id: 'later-2', type: 'text', content: 'buy sunscreen' });
    const sent = planning();
    const { user } = open();
    await openPlaces(user);
    expect(screen.queryByRole('checkbox', { name: /sunscreen/ })).not.toBeInTheDocument();
    const bar = screen.getByRole('checkbox', { name: 'Bar Luce' });
    expect(bar).toHaveAccessibleDescription('Rome · saved for later');
    expect(screen.queryByText(/from Google/)).not.toBeInTheDocument();
    await user.click(bar);
    await waitFor(() => expect(localStorage.getItem('cicerone.planner.v1')).toContain('bar luce|rome'));

    await ask(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.input.wishlist).toMatchObject([{ id: 'later-1', places: [{ name: 'Bar Luce' }] }]);
    expect(sent[0]!.input.wishlist?.[0]?.places).toHaveLength(1);
    expect(JSON.stringify(sent[0])).not.toMatch(/from Google|Google Street/);
    // planning copies; the list waiting for later is left as it was
    expect(useInboxStore.getState().items[1]?.places).toHaveLength(2);
  });

  it('says how many saved places one plan can work with', async () => {
    keep({
      id: 'later-1',
      places: Array.from({ length: 21 }, (_, i) => ({ name: `Place ${i + 1}` })),
    });
    const { user } = open();
    await openPlaces(user);
    const boxes = screen.getAllByRole('checkbox', { name: /^Place / });
    for (const box of boxes.slice(0, 20)) await user.click(box);
    expect(screen.queryByText(/up to 20 saved places/)).not.toBeInTheDocument();
    await user.click(boxes[20]!);
    expect(screen.getByText(/up to 20 saved places/)).toBeInTheDocument();
  });
});

describe('planning', () => {
  const steps = () => within(screen.getByRole('list', { name: 'Planning steps' })).getAllByRole('listitem');
  const current = () => steps().find((step) => step.getAttribute('aria-current') === 'step');

  function driven() {
    const stream = controlledStream();
    const sent = planning(() => stream.response());
    return { stream, sent };
  }
  const requested = (stream: ReturnType<typeof controlledStream>) =>
    waitFor(() => expect(stream.requested()).toBe(true));

  it('shows each real step, then opens the new trip', async () => {
    const { stream } = driven();
    const { user } = open();
    await ask(user);
    expect(screen.getByRole('heading', { level: 1, name: 'Planning Rome' })).toHaveFocus();
    await requested(stream);
    expect(current()).toBeUndefined();

    stream.send({ type: 'stage', stage: 'research', status: 'start', message: 'Reading up on Rome' });
    await waitFor(() => expect(current()).toHaveTextContent('Looking into Rome, in progress'));
    expect(current()).toHaveTextContent('Reading up on Rome');

    stream.send(
      { type: 'stage', stage: 'research', status: 'done' },
      { type: 'stage', stage: 'candidates', status: 'skipped' },
      { type: 'stage', stage: 'draft', status: 'start' },
      { type: 'outline', title: 'Two days in Rome', days: [{ dayNumber: 1, date: '2026-05-15' }] },
    );
    await screen.findByRole('heading', { name: 'Two days in Rome' });
    expect(steps()[0]).toHaveTextContent('done');
    expect(steps()[1]).toHaveTextContent('skipped');
    expect(current()).toHaveTextContent('Drafting your days');
    expect(useTripsStore.getState().order).toEqual([]);

    stream.send({ type: 'result', itinerary: sampleItinerary() });
    stream.end();
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/trip\//));
    expect(useTripsStore.getState().order).toHaveLength(1);
    expect(useGenerationStore.getState().generation).toBeNull();
    // the request is done with: the next visit starts a new one
    expect(window.localStorage.getItem('cicerone.planner.v1')).toBeNull();
  });

  it('reports what was done on the new trip, until dismissed', async () => {
    planning(() => sseResponse(planStream(sampleItinerary(), { changeSummary: 'Planned 5 stops.' })));
    const { user, unmount } = open();
    await ask(user);
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/trip\//));
    unmount();
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <PlanSummary tripId={useTripsStore.getState().order[0]!} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('region', { name: 'What Cicerone did' })).toHaveTextContent('Planned 5 stops.');
    expect(screen.getByText(/stops? matched to/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dismiss plan summary' }));
    expect(screen.queryByRole('region', { name: 'What Cicerone did' })).not.toBeInTheDocument();
  });

  it('starts once however often the button is pressed', async () => {
    const { stream, sent } = driven();
    const { user } = open();
    await user.type(destination(), 'Rome');
    await ready();
    await user.dblClick(submit());
    await requested(stream);
    expect(sent).toHaveLength(1);
  });

  it('does not plan a trip of one day that is left before it is reached', async () => {
    const sent = planning();
    const { user } = open();
    const days = screen.getByRole('spinbutton', { name: 'Days' });
    await user.clear(days);
    await user.type(days, '1');
    await user.click(screen.getByRole('button', { name: /Getting there and away/ }));
    fireEvent.change(screen.getByLabelText(/^Arrival time/), { target: { value: '18:00' } });
    fireEvent.change(screen.getByLabelText(/^Departure time/), { target: { value: '10:00' } });
    // an answer that is refused is on screen, whatever was folded away
    await user.click(screen.getByRole('button', { name: /Getting there and away/ }));
    await ask(user);
    const departure = await screen.findByLabelText(/^Departure time/);
    expect(departure).toHaveFocus();
    expect(departure).toHaveAccessibleDescription(/before you arrive/);
    expect(sent).toEqual([]);

    fireEvent.change(departure, { target: { value: '22:00' } });
    await user.click(submit());
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it('can be cancelled, keeping the details and saving nothing', async () => {
    const { stream } = driven();
    const { user } = open();
    await ask(user);
    await requested(stream);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText(/Planning cancelled/)).toBeInTheDocument();
    expect(destination()).toHaveValue('Rome');
    expect(useTripsStore.getState().order).toEqual([]);
  });

  it('carries on when the traveler leaves, and tells them when it is done', async () => {
    const { stream } = driven();
    const { user, unmount } = open();
    await ask(user);
    await requested(stream);
    unmount();
    window.history.pushState(null, '', '/trips');
    render(<Toaster />);
    stream.send({ type: 'result', itinerary: sampleItinerary() });
    stream.end();
    expect(await screen.findByText('Your trip is ready')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(window.location.pathname).toBe(`/trip/${useTripsStore.getState().order[0]}`);
  });

  it('keeps an idea picked while a plan is being written, and can go back', async () => {
    const { stream } = driven();
    const { user, unmount } = open();
    await ask(user);
    await requested(stream);
    unmount();

    startFromIdea(
      { destination: 'Porto', tagline: '', why: '', bestFor: [] },
      { days: 2, month: '', budget: '', currency: 'EUR', wanted: '' },
    );
    const again = open();
    expect(screen.getByText(/One plan at a time/)).toBeInTheDocument();
    again.unmount();

    useGenerationStore.getState().cancel();
    useGenerationStore.getState().dismiss();
    open();
    expect(destination()).toHaveValue('Porto');
    await user.click(screen.getByRole('button', { name: 'Restore my earlier details' }));
    expect(destination()).toHaveValue('Rome');
    expect(destination()).toHaveFocus();
  });

  it('explains a failure, keeps the input and tries again', async () => {
    let attempts = 0;
    const sent = planning(() =>
      attempts++ === 0
        ? sseResponse([
            { type: 'error', code: 'upstream_error', message: 'The model did not answer.', retryable: true },
          ])
        : sseResponse(planStream()),
    );
    const { user } = open();
    await ask(user);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The model did not answer.');
    expect(alert).toHaveTextContent('Everything you entered is still there.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/trip\//));
    expect(sent).toHaveLength(2);
    expect(sent[1]!.input).toEqual(sent[0]!.input);
    // the retried request is done with too
    expect(window.localStorage.getItem('cicerone.planner.v1')).toBeNull();
  });

  it('opens the next plan by itself, even with an earlier one still waiting', async () => {
    const { stream } = driven();
    const first = open();
    await ask(first.user);
    await requested(stream);
    first.unmount();
    stream.send({ type: 'result', itinerary: sampleItinerary() });
    stream.end();
    await waitFor(() => expect(useGenerationStore.getState().generation?.status).toBe('succeeded'));

    planning();
    const { user } = open();
    expect(screen.getByText('Your last plan is ready')).toBeInTheDocument();
    await ask(user, 'Porto');
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/trip\//));
    expect(window.location.pathname).toBe(`/trip/${useTripsStore.getState().order[0]}`);
    expect(useTripsStore.getState().order).toHaveLength(2);
  });

  const failing = () =>
    planning(() => sseResponse([{ type: 'error', code: 'internal', message: 'Oh.', retryable: true }]));

  it('goes back to the details after a failure', async () => {
    failing();
    const { user } = open();
    await ask(user);
    await user.click(await screen.findByRole('button', { name: 'Change the details' }));
    expect(destination()).toHaveValue('Rome');
    // it did finish, and the traveler has just read how
    expect(screen.queryByText('Your last plan did not finish')).not.toBeInTheDocument();
  });

  it('says so when a plan was cut off, also when it was a second try', async () => {
    failing();
    const first = open();
    await ask(first.user);
    const again = await screen.findByRole('button', { name: 'Try again' });
    const { stream } = driven();
    await first.user.click(again);
    await requested(stream);
    first.unmount();

    // a reload: the run is gone with the page, the draft is not
    useGenerationStore.setState({ generation: null });
    open();
    expect(await screen.findByText('Your last plan did not finish')).toBeInTheDocument();
    expect(destination()).toHaveValue('Rome');
  });

  describe('with a second tab', () => {
    /** The locks that the tabs of a browser share. jsdom has none. */
    const held: Array<{ name: string }> = [];
    let granted: Promise<void>;
    beforeEach(() => {
      held.length = 0;
      granted = Promise.resolve();
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: {
          request: async (name: string, _: LockOptions, task: () => Promise<void>) => {
            await granted;
            const lock = { name };
            held.push(lock);
            await task();
            held.splice(held.indexOf(lock), 1);
          },
          query: () => Promise.resolve({ held: [...held], pending: [] }),
        },
      });
      return () => Reflect.deleteProperty(navigator, 'locks');
    });
    /** What a tab that has sent off this trip leaves in storage. */
    const sentElsewhere = () =>
      saveDraft({ ...emptyDraft(), destination: { name: 'Rome' }, revision: 5, submitted: 5 });

    it('does not say that a plan was cut off while the other tab is writing it', async () => {
      const { stream } = driven();
      const first = open();
      await ask(first.user);
      await requested(stream);
      await waitFor(() => expect(held).toHaveLength(1));
      const [lock] = held;
      first.unmount();
      useGenerationStore.getState().cancel();
      await waitFor(() => expect(held).toEqual([]));
      useGenerationStore.getState().dismiss();

      sentElsewhere();
      held.push(lock!);
      const second = open();
      expect(await screen.findByText('Another tab is planning this trip')).toBeInTheDocument();
      expect(screen.queryByText('Your last plan did not finish')).not.toBeInTheDocument();
      second.unmount();

      held.length = 0;
      open();
      expect(await screen.findByText('Your last plan did not finish')).toBeInTheDocument();
    });

    it('does not keep the lock of a plan that was over before it was granted', async () => {
      let grant = () => {};
      granted = new Promise((resolve) => (grant = resolve));
      failing();
      const { user } = open();
      await ask(user);
      await screen.findByRole('button', { name: 'Try again' });
      grant();
      await act(async () => {});
      expect(held).toEqual([]);
    });

    it('keeps what is typed here when the plan of the other tab is done', async () => {
      const { stream } = driven();
      const first = open();
      await ask(first.user);
      await requested(stream);
      first.unmount();
      // a draft of another tab that happens to have seen as many edits
      const { revision } = loadDraft();
      saveDraft({ ...emptyDraft(), destination: { name: 'Oslo' }, revision });

      stream.send({ type: 'result', itinerary: sampleItinerary() });
      stream.end();
      await waitFor(() => expect(useGenerationStore.getState().generation?.status).toBe('succeeded'));
      expect(loadDraft().destination.name).toBe('Oslo');
    });

    it('does not take a changed form for the one that was sent', async () => {
      sentElsewhere();
      const { user, unmount } = open();
      await user.type(destination(), '!');
      unmount();
      open();
      expect(destination()).toHaveValue('Rome!');
      await act(async () => {});
      expect(screen.queryByText('Your last plan did not finish')).not.toBeInTheDocument();
    });
  });

  it('opens an idea picked after a failure, not the failure', async () => {
    failing();
    const first = open();
    await ask(first.user);
    await screen.findByRole('alert');
    first.unmount();

    startFromIdea(
      { destination: 'Porto', tagline: '', why: '', bestFor: [] },
      { days: 2, month: '', budget: '', currency: 'EUR', wanted: '' },
    );
    const { user } = open();
    expect(destination()).toHaveValue('Porto');
    await user.click(screen.getByRole('button', { name: 'Restore my earlier details' }));
    expect(destination()).toHaveValue('Rome');
  });

  it('forgets a finished plan whose trip was deleted before it was opened', async () => {
    const { stream } = driven();
    const first = open();
    await ask(first.user);
    await requested(stream);
    first.unmount();
    stream.send({ type: 'result', itinerary: sampleItinerary() });
    stream.end();
    await waitFor(() => expect(useGenerationStore.getState().generation?.status).toBe('succeeded'));
    const [id] = useTripsStore.getState().order;
    const removed = useTripsStore.getState().deleteTrip(id!);
    open();
    expect(screen.queryByText('Your last plan is ready')).not.toBeInTheDocument();
    act(() => removed.restore());
    expect(screen.getByText('Your last plan is ready')).toBeInTheDocument();
  });

  const refusal =
    (status: number, code: string, headers?: Record<string, string>, message = 'Refused.') =>
    () =>
      HttpResponse.json(
        { error: { code, message, retryable: status === 429 } },
        { status, ...(headers ? { headers } : {}) },
      );

  const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

  it('says once how long to wait when there were too many plans, and when the wait is over', async () => {
    planning(
      refusal(429, 'rate_limited', { 'retry-after': '30' }, 'Too many requests. Try again in 30 seconds.'),
    );
    const { user } = open();
    await ask(user);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many plans just now');
    expect(alert.textContent?.match(/try again in/gi)).toHaveLength(1);
    // counted down in silence: an alert is read out again whenever it changes
    expect(within(alert).getByRole('timer')).toHaveTextContent('You can try again in 30 seconds.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();

    later(30);
    await waitFor(() => expect(alert).toHaveTextContent('You can try again now.'), { timeout: 3000 });
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('counts a wait from when the plan failed, not from when it was started', async () => {
    const { stream } = driven();
    const { user } = open();
    await ask(user);
    await requested(stream);
    later(100);
    stream.send({
      type: 'error',
      code: 'rate_limited',
      message: 'The AI service is busy.',
      retryable: true,
      retryAfterSeconds: 45,
    });
    expect(await screen.findByRole('timer')).toHaveTextContent('You can try again in 45 seconds.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
  });

  it('gives a long wait in minutes', async () => {
    planning(refusal(429, 'rate_limited', { 'retry-after': '540' }));
    const { user } = open();
    await ask(user);
    expect(await screen.findByRole('timer')).toHaveTextContent('You can try again in 9 minutes.');
  });

  it('explains a lost connection and waits for it to come back', async () => {
    planning(() => HttpResponse.error());
    const { user } = open();
    await ask(user);
    await screen.findByRole('button', { name: 'Try again' });

    const connection = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(screen.getByRole('alert')).toHaveTextContent('You are offline');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();

    connection.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event('online')));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    connection.mockRestore();
  });

  it('does not offer to retry without a language model', async () => {
    planning(refusal(503, 'llm_not_configured'));
    const { user } = open();
    await ask(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('GEMINI_API_KEY');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('offers to sign in when the server wants that, then to go on', async () => {
    planning(refusal(401, 'unauthorized'));
    const { user } = open();
    await ask(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in to plan this trip');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    // nothing to try before that
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();

    const sent = planning();
    account.session = { status: 'signed-in', user: { id: 'me' } };
    await user.click(await screen.findByRole('button', { name: 'Try again' }, { timeout: 3000 }));
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/trip\//));
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['rate_limited', 'The daily AI quota of this server is used up.'],
    ['bad_request', 'The AI model declined this request. Try rewording it.'],
    ['upstream_error', 'The AI service rejected the server credentials or billing setup.'],
  ])('does not offer to repeat what cannot work (%s)', async (code, message) => {
    planning(() => sseResponse([{ type: 'error', code, message, retryable: false }]));
    const { user } = open();
    await ask(user);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The plan could not be made');
    expect(alert).toHaveTextContent(message);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change the details' }));
    expect(destination()).toHaveValue('Rome');
  });

  it('offers another try after a failure nobody can explain', async () => {
    planning(() =>
      sseResponse([
        { type: 'error', code: 'internal', message: 'Something went wrong on our side.', retryable: false },
      ]),
    );
    const { user } = open();
    await ask(user);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('keeps what only a developer can read out of the explanation', async () => {
    const issue = '✖ Too big: expected string to have <=200 characters\n  → at input.destination';
    planning(refusal(400, 'bad_request', undefined, issue));
    const { user } = open();
    await ask(user);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/Something in your details could not be used/)).toBeVisible();
    expect(
      within(alert)
        .getByText(/expected string/)
        .closest('details'),
    ).not.toHaveAttribute('open');
  });

  it('says beforehand that this server cannot plan', async () => {
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json(
          publicConfig('openData', {
            features: { ...publicConfig('openData').features, llm: false },
          }),
        ),
      ),
    );
    open();
    expect(await screen.findByText(/GEMINI_API_KEY/)).toBeInTheDocument();
    expect(submit()).toBeDisabled();
  });
});
