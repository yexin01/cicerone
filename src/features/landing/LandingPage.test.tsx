import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, type InspireRequest, type ParseTripRequest } from '../../../shared/api.ts';
import type { DestinationIdea } from '../../../shared/schemas.ts';
import { useGenerationStore } from '../../lib/stores/generation.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createTestQueryClient,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { resetInspireStore } from './inspireStore.ts';
import { LandingPage } from './index.ts';

const server = setupMswServer();

beforeEach(() => {
  resetDataLayer();
  resetInspireStore();
  window.history.replaceState(null, '', '/');
});

function open() {
  const user = userEvent.setup();
  const view = render(
    <StrictMode>
      <QueryClientProvider client={createTestQueryClient()}>
        <LandingPage />
      </QueryClientProvider>
    </StrictMode>,
  );
  return { user, ...view };
}

const draft = () => JSON.parse(window.localStorage.getItem('cicerone.planner.v1') ?? 'null') as unknown;
const config = (value: ReturnType<typeof publicConfig>) =>
  server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(value)));

it('says where trips are kept', async () => {
  const first = open();
  expect(screen.getByText(/^Trips are saved in this browser, and you can download/)).toBeVisible();
  first.unmount();
  const base = publicConfig('openData');
  config({
    ...base,
    features: { ...base.features, supabase: true },
    supabase: { url: 'https://accounts.test', anonKey: 'anon' },
  });
  open();
  expect(await screen.findByText(/and in your account when you are signed in/)).toBeVisible();
});

it('offers all three ways to start', () => {
  open();
  expect(screen.getByRole('heading', { level: 1, name: 'Plan a trip you can actually take' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Plan a trip' })).toHaveAttribute('href', '/plan');
  expect(screen.getByRole('region', { name: 'Describe your trip' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'Get inspired' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Import places' })).toHaveAttribute('href', '/import');
});

describe('describing a trip', () => {
  const box = () => screen.getByRole('textbox', { name: 'In your own words' });
  const send = () => screen.getByRole('button', { name: 'Fill in my trip' });

  function parser(answer: () => Response) {
    const sent: ParseTripRequest[] = [];
    server.use(
      http.post(url(API_PATHS.tripsParse), async ({ request }) => {
        sent.push((await request.json()) as ParseTripRequest);
        return answer();
      }),
    );
    return sent;
  }

  it('opens the planner filled in', async () => {
    useProfileStore.getState().updateProfile({ displayName: 'Sam' });
    const sent = parser(() =>
      HttpResponse.json({
        draft: { destination: 'Lisbon', durationDays: 5 },
        missing: ['startDate'],
        questions: ['When are you going?'],
      }),
    );
    const { user } = open();
    await user.type(box(), '5 days in Lisbon');
    await user.click(send());
    await waitFor(() => expect(window.location.pathname).toBe('/plan'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ text: '5 days in Lisbon', profile: { displayName: 'Sam' } });
    expect(sent[0]!.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(draft()).toMatchObject({
      destination: { name: 'Lisbon' },
      days: 5,
      intake: { open: [{ field: 'startDate', question: 'When are you going?' }] },
    });
  });

  it('says so when a pasted text is too long, and cuts nothing off', async () => {
    const sent = parser(() => HttpResponse.json({}));
    const { user } = open();
    await user.click(box());
    await user.paste('Lisbon and '.repeat(400));
    expect(box()).toHaveAccessibleDescription(/Shorten this to 1,900 characters. It has 4,399/);
    await user.click(send());
    expect(box()).toHaveFocus();
    expect(box()).toHaveValue('Lisbon and '.repeat(400));
    expect(sent).toEqual([]);
  });

  it('takes no more words while the ones sent are being read', async () => {
    let answer = (_: Response) => {};
    server.use(http.post(url(API_PATHS.tripsParse), () => new Promise<Response>((done) => (answer = done))));
    const { user } = open();
    await user.type(box(), 'Oslo');
    await user.click(send());
    await user.type(box(), ' with two kids');
    expect(box()).toHaveValue('Oslo');
    // changing one's mind is one tap away
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.type(box(), ' with two kids');
    expect(box()).toHaveValue('Oslo with two kids');
    answer(HttpResponse.json({ draft: { destination: 'Oslo' } }));
    expect(window.location.pathname).toBe('/');
  });

  it('asks for something to read', async () => {
    const sent = parser(() => HttpResponse.json({}));
    const { user } = open();
    await user.click(send());
    expect(box()).toHaveFocus();
    expect(box()).toHaveAccessibleDescription(/Describe your trip in a sentence or two/);
    expect(sent).toEqual([]);
  });

  it('keeps the words when they cannot be read, and takes them to the form', async () => {
    parser(() =>
      HttpResponse.json(
        { error: { code: 'upstream_error', message: 'The model did not answer.' } },
        { status: 502 },
      ),
    );
    const { user } = open();
    await user.type(box(), 'somewhere with mountains');
    await user.click(send());
    expect(await screen.findByRole('alert')).toHaveTextContent('The model did not answer.');
    expect(box()).toHaveValue('somewhere with mountains');
    await user.click(screen.getByRole('button', { name: 'Use the form instead' }));
    expect(window.location.pathname).toBe('/plan');
    expect(draft()).toMatchObject({ notes: 'somewhere with mountains' });
  });

  it('keeps the words through a reload', async () => {
    const first = open();
    await first.user.type(box(), 'Oslo in winter');
    first.unmount();
    open();
    expect(box()).toHaveValue('Oslo in winter');
  });
});

describe('getting inspired', () => {
  const idea = (destination: string, extra: Partial<DestinationIdea> = {}): DestinationIdea => ({
    destination,
    tagline: `Come to ${destination}`,
    why: 'It suits you.',
    bestFor: ['local_life'],
    ...extra,
  });

  function ideas(...answers: DestinationIdea[][]) {
    const sent: InspireRequest[] = [];
    server.use(
      http.post(url(API_PATHS.inspire), async ({ request }) => {
        sent.push((await request.json()) as InspireRequest);
        return HttpResponse.json({ ideas: answers[sent.length - 1] ?? [] });
      }),
    );
    return sent;
  }
  const list = () => screen.findByRole('list', { name: 'Destination ideas' });

  it('asks with what was chosen and leaves out what was seen', async () => {
    const sent = ideas(
      [
        idea('Porto', {
          country: 'Portugal',
          estimatedDailyBudget: 95,
          currency: 'EUR',
          weatherNote: 'Mild in May',
          imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Porto.jpg/800px-Porto.jpg',
        }),
      ],
      [idea('Ghent', { imageUrl: 'http://tracker.example/pixel.gif' })],
      [],
    );
    const { user, container } = open();
    await user.click(screen.getByRole('button', { name: 'Food and wine' }));
    await user.type(screen.getByRole('textbox', { name: /Budget/ }), '1.500');
    await user.click(screen.getByRole('button', { name: 'Show me ideas' }));

    const first = await list();
    expect(screen.getByRole('heading', { name: 'Ideas for you' })).toHaveFocus();
    expect(sent[0]).toMatchObject({
      vibe: 'Food and wine',
      durationDays: 4,
      budgetAmount: 1500,
      currency: 'EUR',
    });
    expect(within(first).getByRole('heading', { name: 'Porto, Portugal' })).toBeVisible();
    expect(first).toHaveTextContent('Mild in May');
    expect(first).toHaveTextContent('€95 per person a day');
    expect(first).toHaveTextContent('Estimate');
    expect(first).toHaveTextContent('Local Life');
    expect(within(first).getByRole('link', { name: /Wikimedia/i })).toBeVisible();
    expect(container.querySelector('img')).toHaveAttribute('referrerpolicy', 'no-referrer');

    await user.click(screen.getByRole('button', { name: 'Show me different ones' }));
    await screen.findByRole('heading', { name: 'Ghent' });
    expect(screen.getByRole('heading', { name: 'Ideas for you' })).toHaveFocus();
    expect(sent[1]!.exclude).toEqual(['Porto']);
    // a plain http picture is not loaded
    expect(container.querySelector('img')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Show me different ones' }));
    await screen.findByText('No more ideas for that');
    expect(sent[2]!.exclude).toEqual(['Porto', 'Ghent']);
  });

  it('opens the planner with the chosen idea', async () => {
    ideas([idea('Porto', { country: 'Portugal' })]);
    const { user } = open();
    await user.click(screen.getByRole('button', { name: 'Show me ideas' }));
    await list();
    await user.click(screen.getByRole('button', { name: 'Plan this trip: Porto' }));
    expect(window.location.pathname).toBe('/plan');
    expect(draft()).toMatchObject({ destination: { name: 'Porto, Portugal' }, days: 4, budget: '' });
    // nothing was chosen, so the profile goes on deciding
    expect(draft()).not.toHaveProperty('currency');
  });

  it('keeps to the currency that was chosen, also without a budget', async () => {
    const sent = ideas([idea('Porto', { country: 'Portugal' })]);
    const { user } = open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Currency' }), 'MXN');
    await user.click(screen.getByRole('button', { name: 'Show me ideas' }));
    await list();
    expect(sent[0]).toMatchObject({ currency: 'MXN' });
    expect(sent[0]).not.toHaveProperty('budgetAmount');
    await user.click(screen.getByRole('button', { name: 'Plan this trip: Porto' }));
    expect(draft()).toMatchObject({ budget: '', currency: 'MXN' });
  });

  it('can be asked again after a failure', async () => {
    let calls = 0;
    server.use(
      http.post(url(API_PATHS.inspire), () =>
        calls++ === 0
          ? HttpResponse.json({ error: { code: 'internal', message: 'No luck.' } }, { status: 500 })
          : HttpResponse.json({ ideas: [idea('Ghent')] }),
      ),
    );
    const { user } = open();
    await user.click(screen.getByRole('button', { name: 'Show me ideas' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No luck.');
    await user.click(screen.getByRole('button', { name: /try again/i }));
    await screen.findByRole('heading', { name: 'Ghent' });
  });
});

describe('what the server can do', () => {
  it('opens one sample trip in demo mode', async () => {
    config(publicConfig('demo'));
    const first = open();
    await first.user.click(await screen.findByRole('button', { name: 'Open a sample trip' }));
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/trip\//));
    const [id] = useTripsStore.getState().order;
    expect(useTripsStore.getState().trips[id!]?.title).toMatch(/^Sample trip: /);
    expect(useTripsStore.getState().meta[id!]?.origin).toBe('demo');
    first.unmount();

    window.history.replaceState(null, '', '/');
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Open a sample trip' }));
    await waitFor(() => expect(window.location.pathname).toBe(`/trip/${id}`));
    expect(useTripsStore.getState().order).toHaveLength(1);
  });

  it('says plainly when no plans can be written', async () => {
    config(publicConfig('openData', { features: { ...publicConfig('openData').features, llm: false } }));
    open();
    expect(await screen.findByText(/GEMINI_API_KEY/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Fill in my trip' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show me ideas' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Open a sample trip' })).not.toBeInTheDocument();
  });
});

it('says that a plan is ready until its trip is opened or gone', async () => {
  const { logistics } = sampleItinerary();
  const input = { destination: 'Rome', startDate: '2026-05-04', durationDays: 2, travelers: 2 };
  const id = await useGenerationStore
    .getState()
    .startGeneration({ input: { ...input, interests: [], logistics } });
  open();
  const notice = () => screen.queryByText('Your trip to Rome is ready');
  expect(notice()).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open trip' })).toHaveAttribute('href', `/trip/${id}`);
  act(() => void useTripsStore.getState().deleteTrip(id));
  expect(notice()).not.toBeInTheDocument();
});

/** A trip of one day, saved at a given moment. */
const create = (title: string, at: string, date: string) => {
  vi.setSystemTime(new Date(at));
  return useTripsStore.getState().createTrip(
    sampleItinerary({
      id: title,
      title,
      startDate: date,
      durationDays: 1,
      days: [{ date, dayNumber: 1, activities: [] }],
    }),
  );
};

it('puts a trip under way and then the latest used first for someone coming back', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const oldest = create('Opened again', '2026-05-01T10:00:00Z', '2026-09-01');
  create('Today', '2026-05-02T10:00:00Z', '2026-05-06');
  create('Middle', '2026-05-03T10:00:00Z', '2026-09-01');
  create('Newest', '2026-05-04T10:00:00Z', '2026-09-01');
  // over: there is nothing left to plan about it
  create('Last week', '2026-05-05T10:00:00Z', '2026-04-29');
  vi.setSystemTime(new Date('2026-05-06T10:00:00Z'));
  useTripsStore.getState().touchOpened(oldest);
  open();
  const recent = screen.getByRole('region', { name: 'Continue planning' });
  expect(
    within(recent)
      .getAllByRole('listitem')
      .map((item) => within(item).getByRole('link').textContent),
  ).toEqual(['Today', 'Opened again', 'Newest']);
  expect(within(recent).getByRole('link', { name: 'Opened again' })).toHaveAttribute(
    'href',
    `/trip/${oldest}`,
  );
  vi.useRealTimers();
});

it('does not ask someone whose trips are all over to continue planning them', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  create('Spring', '2026-03-01T10:00:00Z', '2026-04-10');
  create('Winter', '2025-12-01T10:00:00Z', '2026-01-10');
  vi.setSystemTime(new Date('2026-05-06T10:00:00Z'));
  open();
  expect(screen.queryByRole('region', { name: 'Continue planning' })).not.toBeInTheDocument();
  const last = screen.getByRole('region', { name: 'Your last trips' });
  expect(within(last).getAllByRole('listitem')).toHaveLength(2);
  vi.useRealTimers();
});
