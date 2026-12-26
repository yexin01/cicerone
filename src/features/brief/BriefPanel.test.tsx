import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { API_PATHS, type BriefRequest, type BriefResponse } from '../../../shared/api.ts';
import { BriefPanel } from './index.ts';
import { BRIEF_STORAGE_KEY, resetBriefStore } from './store.ts';

const server = setupMswServer();
beforeEach(() => {
  // two weeks before the sample trip
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-20T10:00:00Z') });
  resetDataLayer();
  resetBriefStore();
  useTripsStore.getState().createTrip(sampleItinerary());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const TRIP = 'trip-florence';

const FULL: BriefResponse = {
  advice: 'written',
  brief: {
    destination: 'Florence',
    summary: 'A walkable city of stone and art.',
    countryCode: 'IT',
    countryName: 'Italy',
    currency: {
      code: 'EUR',
      name: 'Euro',
      symbol: '€',
      rate: 0.9,
      homeCurrency: 'USD',
      rateDate: '2026-04-20',
    },
    languages: ['Italian'],
    timeZone: 'Europe/Rome',
    plugTypes: ['C', 'F', 'L'],
    voltage: '230 V',
    drivingSide: 'right',
    emergencyNumber: '112',
    tipping: 'Round up.',
    transportTips: ['Walk; the centre is small.'],
    safetyTips: ['Watch your bag at the station.'],
    etiquette: ['Cover shoulders in churches.'],
    bestAreas: [{ name: 'Oltrarno', why: 'Workshops and calm evenings.' }],
    phrases: [{ phrase: 'Buongiorno', translation: 'Good morning', pronunciation: 'bwon-JOR-noh' }],
    phrasesLanguage: 'it',
    holidays: [{ date: '2026-05-05', name: 'Test Day', localName: 'Festa di prova' }],
    events: [
      {
        name: 'Jazz in the courtyard',
        date: '2026-05-04',
        venue: 'Palazzo courtyard',
        category: 'music',
        url: 'https://tickets.example/jazz',
      },
    ],
    packing: ['Comfortable shoes', 'Adapter'],
    entryNote: 'Many visitors need no visa for short stays.',
    sources: [{ title: 'Wikivoyage: Florence', url: 'https://en.wikivoyage.org/wiki/Florence' }],
  },
  live: {
    text: 'The **tram** is not running.\n\n- Uffizi: longer queues.',
    grounding: {
      sources: [{ title: 'City notice', url: 'https://city.example/n' }],
      searchEntryPointHtml: '<div>search chips</div>',
    },
    generatedAt: '2026-05-01T10:00:00Z',
  },
};

const answer = (response: unknown) =>
  server.use(http.post(url(API_PATHS.destinationBrief), () => HttpResponse.json(response as object)));

function open(tripId = TRIP) {
  return render(
    <>
      <BriefPanel tripId={tripId} />
      <Toaster />
    </>,
    { wrapper: createQueryWrapper() },
  );
}

const section = (name: string) => within(screen.getByRole('region', { name }));
const stored = () => localStorage.getItem(BRIEF_STORAGE_KEY) ?? '';

describe('BriefPanel', () => {
  it('lays out the facts, the dates and the local advice', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    answer(FULL);
    open();
    expect(await screen.findByText('A walkable city of stone and art.')).toBeVisible();
    const facts = section('At a glance');
    expect(facts.getByText('Italy')).toBeVisible();
    expect(facts.getByText('Type C, F, L · 230 V')).toBeVisible();
    expect(facts.getByText('On the right')).toBeVisible();
    expect(facts.getByRole('link', { name: '112' })).toHaveAttribute('href', 'tel:112');

    const dates = section('For your dates');
    expect(dates.getByText(/Many visitors need no visa/)).toBeVisible();
    expect(dates.getByText(/Check official sources before you travel/)).toBeVisible();
    expect(dates.getByText(/Test Day/)).toBeVisible();
    expect(dates.getByText('Day 2: check that Boboli Gardens, Gelateria will be open.')).toBeVisible();

    const ground = section('On the ground');
    expect(ground.getByText('Oltrarno.')).toBeVisible();
    expect(ground.getByText('Cover shoulders in churches.')).toBeVisible();
    expect(section('Sources and credits').getByRole('link', { name: /Wikivoyage/ })).toBeVisible();
  });

  it('makes every emergency number one that can be dialed whole', async () => {
    answer({
      brief: { ...FULL.brief, emergencyNumber: '911 or 101 (police), 2251-4242 (ambulance), 100 (fire)' },
    });
    open();
    expect(await screen.findByText('A walkable city of stone and art.')).toBeVisible();
    const links = section('At a glance').getAllByRole('link', { name: /^\d/ });
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'tel:911',
      'tel:101',
      'tel:22514242',
      'tel:100',
    ]);
  });

  it('says so when the emergency number of a country is not known', async () => {
    const libya = { countryCode: 'LY', countryName: 'Libya' };
    answer({ brief: { ...FULL.brief, emergencyNumber: undefined, otherCountries: [libya] } });
    open();
    expect((await screen.findByText('Emergency')).parentElement).toHaveTextContent(
      'We could not confirm a number. Ask your hotel or host when you arrive.',
    );
    expect(screen.getByText('In Libya').parentElement).toHaveTextContent('Emergency number not confirmed');
  });

  const eventsSource = (events: boolean) => {
    const config = publicConfig('openData');
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json({ ...config, features: { ...config.features, events } }),
      ),
    );
  };

  it('tells "none" from "nobody could check" for holidays and events', async () => {
    eventsSource(true);
    answer({ brief: { ...FULL.brief, holidays: [], events: [] } });
    const { unmount } = open();
    expect(await screen.findByText('No public holidays on your dates.')).toBeVisible();
    expect(await screen.findByText('No events found for your dates.')).toBeVisible();
    unmount();

    resetDataLayer();
    resetBriefStore();
    useTripsStore.getState().createTrip(sampleItinerary());
    answer({ brief: { ...FULL.brief, holidays: undefined, events: undefined } });
    open();
    expect(await screen.findByText(/^Public holidays could not be checked\. Look them up/)).toBeVisible();
    expect(await screen.findByText('Events could not be checked this time.')).toBeVisible();
  });

  it('does not report on a search for events that no service was there to do', async () => {
    eventsSource(false);
    answer({ brief: { ...FULL.brief, events: undefined } });
    open();
    expect(await screen.findByText('A walkable city of stone and art.')).toBeVisible();
    expect(screen.queryByText('What is on')).not.toBeInTheDocument();
  });

  it('does not repeat the official-source advice a note already gives', async () => {
    answer({
      brief: { ...FULL.brief, entryNote: 'Check official government sources before you book.' },
    });
    open();
    expect(await screen.findByText('Check official government sources before you book.')).toBeVisible();
    expect(screen.queryByText(/Rules depend on your passport/)).not.toBeInTheDocument();
  });

  it('adds an event to the day it is on, once', async () => {
    const user = userEvent.setup();
    answer(FULL);
    open();
    const button = await screen.findByRole('button', { name: 'Add to itinerary: Jazz in the courtyard' });
    await user.click(button);
    const added = useTripsStore
      .getState()
      .trips[TRIP]!.days[0]!.activities.find((a) => a.title === 'Jazz in the courtyard');
    expect(added).toMatchObject({
      type: 'nightlife',
      location: 'Palazzo courtyard',
      links: [{ kind: 'info', url: 'https://tickets.example/jazz' }],
    });
    expect(section('For your dates').getByText('On your plan, day 1')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Add to itinerary/ })).not.toBeInTheDocument();
  });

  it('shows what changes at the border on a trip through several countries', async () => {
    const switzerland = {
      countryCode: 'CH',
      countryName: 'Switzerland',
      currency: { code: 'CHF', name: 'Swiss franc' },
      plugTypes: ['C', 'J'],
      drivingSide: 'right' as const,
      emergencyNumber: '117 (police), 144 (ambulance)',
    };
    answer({ ...FULL, brief: { ...FULL.brief, holidays: [], otherCountries: [switzerland] } });
    open();
    const entry = (await screen.findByText('In Switzerland')).parentElement!;
    expect(entry).toHaveTextContent('Swiss franc (CHF) · Power type C, J · Driving on the right');
    expect(within(entry).getByRole('link', { name: '144' })).toHaveAttribute('href', 'tel:144');
    expect(section('For your dates').getByText('No public holidays in Italy on your dates.')).toBeVisible();
  });

  it('converts both ways and always says from when the rate is', async () => {
    const user = userEvent.setup();
    useProfileStore.getState().updateProfile({ homeCurrency: 'USD' });
    answer(FULL);
    open();
    const converter = within(await screen.findByRole('group', { name: 'Currency converter' }));
    // 1 USD = 1.1 EUR (the test rate): 10 EUR is 9.09 USD.
    expect(await converter.findByText(/Rate of 1 May 2026|Rate of May 1, 2026/)).toBeVisible();
    expect(converter.getByRole('status')).toHaveTextContent('$9.09');
    await user.click(converter.getByRole('button', { name: 'Convert from USD instead' }));
    const field = converter.getByRole('textbox', { name: 'Amount in USD' });
    await user.clear(field);
    await user.type(field, '20');
    expect(converter.getByRole('status')).toHaveTextContent('€22');
  });

  it.each([
    ['IDR', 'EUR', 18_500, '100000', '€5.41'],
    ['VND', 'USD', 26_000, '100000', '$3.85'],
    ['JPY', 'USD', 155, '1000', '$6.45'],
    ['KWD', 'USD', 0.31, '10', '$32.26'],
    ['EUR', 'IDR', 1 / 18_500, '10', 'IDR 185,000'],
  ])('starts with an amount in %s that is worth something in %s', async (code, home, rate, amount, worth) => {
    useProfileStore.getState().updateProfile({ homeCurrency: home });
    server.use(
      http.get(url(API_PATHS.fx), () =>
        HttpResponse.json({ base: home, quote: code, rate, date: '2026-05-01', provider: 'Frankfurter' }),
      ),
    );
    answer({ ...FULL, brief: { ...FULL.brief, currency: { code } } });
    open();
    const converter = within(await screen.findByRole('group', { name: 'Currency converter' }));
    expect(converter.getByRole('textbox', { name: `Amount in ${code}` })).toHaveValue(amount);
    expect(converter.getByRole('status').textContent?.replace(/\s/g, ' ')).toBe(worth);
  });

  it('falls back to the rate in the briefing, with its date, when the live rate fails', async () => {
    useProfileStore.getState().updateProfile({ homeCurrency: 'USD' });
    server.use(http.get(url(API_PATHS.fx), () => new HttpResponse(null, { status: 502 })));
    answer(FULL);
    open();
    const converter = within(await screen.findByRole('group', { name: 'Currency converter' }));
    expect(await converter.findByText(/saved with the briefing/)).toHaveTextContent(
      /1 USD = 0\.9 EUR\. Rate of (20 Apr 2026|Apr 20, 2026), saved with the briefing/,
    );
  });

  it('shows the live answer as returned, with its sources, and never keeps it', async () => {
    answer(FULL);
    open();
    const live = section('Live updates');
    // Markdown is set as type: every word as returned, no symbols.
    expect((await live.findByText('tram')).tagName).toBe('STRONG');
    for (const line of FULL.live!.text.replaceAll('**', '').split('\n')) {
      const words = line.replace(/^- /, '');
      if (words) expect(live.getByText((_, node) => node?.textContent === words)).toBeVisible();
    }
    expect(live.getByRole('link', { name: /City notice/ })).toHaveAttribute('href', 'https://city.example/n');
    expect(live.getByTitle('Google Search Suggestions')).toHaveAttribute('sandbox');
    await waitFor(() => expect(stored()).toContain('A walkable city'));
    expect(stored()).not.toContain('tram');
    expect(stored()).not.toContain('city.example');
    expect(stored()).not.toContain('search chips');
  });

  it('does not call the demo’s scripted update a web search', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    answer(FULL);
    open();
    const live = section('Live updates');
    expect(await live.findByText(/Demo answer: nothing was searched/)).toBeVisible();
    expect(live.queryByText(/From a web search/)).not.toBeInTheDocument();
  });

  it('does not say the demo’s canned text was written from the pages it links', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    answer(FULL);
    open();
    const sources = within(await screen.findByRole('region', { name: 'Sources and credits' }));
    expect(await sources.findByText(/sample text written by the app/)).toBeVisible();
    expect(sources.queryByText(/AI-written from these sources/)).not.toBeInTheDocument();
  });

  it('offers no retry for advice that no language model is there to write', async () => {
    const config = publicConfig('openData');
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json({ ...config, features: { ...config.features, llm: false } }),
      ),
      http.post(url(API_PATHS.destinationBrief), () =>
        HttpResponse.json({
          brief: { destination: 'Florence', summary: 'A walkable city.', sources: [] },
          advice: 'unavailable',
        }),
      ),
    );
    open();
    expect(await screen.findByText(/No AI model is set up on this server/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('says so quietly when there are no live web checks', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('openData'))));
    answer({ brief: FULL.brief });
    open();
    expect(
      await section('Live updates').findByText(
        'Web search is not set up on this server, so there are no live updates.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
  });

  it('has no live updates for a trip that is over', async () => {
    vi.setSystemTime(new Date('2026-05-20T10:00:00Z'));
    answer({ brief: FULL.brief });
    open();
    expect(await screen.findByText('A walkable city of stone and art.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Live updates' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Live' })).not.toBeInTheDocument();
  });

  describe('what a visit costs', () => {
    /** Answers like the server and counts how often it was asked. */
    const counted = (response: unknown = FULL) => {
      const asked: BriefRequest[] = [];
      server.use(
        http.post(url(API_PATHS.destinationBrief), async ({ request }) => {
          asked.push((await request.json()) as BriefRequest);
          return HttpResponse.json(response as object);
        }),
      );
      return asked;
    };
    /** The page is loaded again: memory is gone, storage is not. */
    async function visit() {
      resetBriefStore();
      const view = open();
      expect(await screen.findByText('A walkable city of stone and art.')).toBeVisible();
      return view;
    }

    it('asks once a day, however often the page is loaded', async () => {
      const asked = counted();
      (await visit()).unmount();
      expect(asked).toHaveLength(1);

      vi.setSystemTime(new Date('2026-04-20T20:00:00Z'));
      for (let i = 0; i < 3; i++) (await visit()).unmount();
      expect(asked).toHaveLength(1);

      vi.setSystemTime(new Date('2026-04-21T10:30:00Z'));
      await visit();
      await waitFor(() => expect(asked).toHaveLength(2));
      await waitFor(() => expect(screen.queryByText(/Saved copy from/)).not.toBeInTheDocument());
    });

    it('looks for live updates when asked to, since they are not kept', async () => {
      const config = publicConfig('openData');
      server.use(
        http.get(url(API_PATHS.config), () =>
          HttpResponse.json({ ...config, features: { ...config.features, webSearch: true } }),
        ),
      );
      const asked = counted();
      (await visit()).unmount();
      await visit();
      expect(screen.getByText(/Saved copy from/)).toBeVisible();
      const live = section('Live updates');
      expect(live.getByText(/not kept on this device/)).toBeVisible();
      await userEvent.click(live.getByRole('button', { name: 'Check now' }));
      expect(await live.findByText('tram')).toBeVisible();
      expect(live.getByRole('button', { name: 'Refresh' })).toBeVisible();
      expect(asked).toHaveLength(2);
      expect(stored()).not.toContain('tram');
    });

    it('asks again for the advice that a kept copy lacks', async () => {
      const asked = counted({ brief: FULL.brief, advice: 'unavailable' });
      (await visit()).unmount();
      await visit();
      await waitFor(() => expect(asked).toHaveLength(2));
    });

    it('asks anew when the money or the language to answer in is another one', async () => {
      const asked = counted();
      (await visit()).unmount();
      useProfileStore.getState().updateProfile({ homeCurrency: 'JPY' });
      (await visit()).unmount();
      await waitFor(() => expect(asked).toHaveLength(2));
      useProfileStore.getState().updateProfile({ preferences: { language: 'it' } });
      await visit();
      await waitFor(() => expect(asked).toHaveLength(3));
      expect(asked.map((request) => [request.homeCurrency, request.language])).toEqual([
        [undefined, undefined],
        ['JPY', undefined],
        ['JPY', 'it'],
      ]);
    });
  });

  it('says when only the facts could be gathered, and asks again on request', async () => {
    const answers = ['unavailable', 'written'];
    server.use(
      http.post(url(API_PATHS.destinationBrief), () =>
        HttpResponse.json({
          brief: { destination: 'Florence', summary: 'A walkable city.', sources: [] },
          advice: answers.shift(),
        }),
      ),
    );
    open();
    expect(await screen.findByText('Only the facts for now')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Only the facts for now')).not.toBeInTheDocument());
  });

  it('keeps the trip’s own parts working when the briefing fails, and recovers on retry', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post(url(API_PATHS.destinationBrief), () =>
        ++calls === 1
          ? HttpResponse.json({ error: { code: 'internal', message: 'Server error' } }, { status: 500 })
          : HttpResponse.json(FULL),
      ),
    );
    open();
    expect(await screen.findByText('No briefing right now')).toBeVisible();
    expect(section('For your dates').getByRole('heading', { name: 'Weather' })).toBeVisible();
    expect(section('At a glance').getByText('there now', { exact: false })).toBeVisible();
    await user.type(screen.getByRole('textbox', { name: 'Add to the packing list' }), 'Passport{Enter}');
    expect(screen.getByRole('checkbox', { name: 'Passport' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: /Try again|Retry/ }));
    expect(await screen.findByText('A walkable city of stone and art.')).toBeVisible();
  });

  it('reads the saved copy without a connection', async () => {
    answer(FULL);
    const first = open();
    await screen.findByText('A walkable city of stone and art.');
    await waitFor(() => expect(stored()).toContain('A walkable city'));
    first.unmount();

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    server.use(http.post(url(API_PATHS.destinationBrief), () => HttpResponse.error()));
    resetBriefStore();
    open();
    expect(await screen.findByText(/Saved copy from/)).toBeVisible();
    expect(screen.getByText('A walkable city of stone and art.')).toBeVisible();
    expect(screen.getByText('Cover shoulders in churches.')).toBeVisible();
    expect(screen.queryByText(/tram/)).not.toBeInTheDocument();
  });

  it('keeps the packing list, ticks and removals across reloads', async () => {
    const user = userEvent.setup();
    answer(FULL);
    const first = open();
    await user.click(await screen.findByRole('checkbox', { name: 'Comfortable shoes' }));
    await user.click(screen.getByRole('button', { name: 'Remove Adapter' }));
    await user.type(screen.getByRole('textbox', { name: 'Add to the packing list' }), 'Sun hat{Enter}');
    await user.click(screen.getByRole('button', { name: 'Rename Sun hat' }));
    const rename = screen.getByRole('textbox', { name: 'Rename Sun hat' });
    await user.clear(rename);
    await user.type(rename, 'Straw hat{Enter}');
    expect(screen.getByRole('button', { name: 'Rename Straw hat' })).toHaveFocus();
    first.unmount();

    resetBriefStore();
    open();
    expect(await screen.findByRole('checkbox', { name: 'Comfortable shoes' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Straw hat' })).not.toBeChecked();
    // A suggestion that was removed does not come back with the next briefing.
    expect(screen.queryByRole('checkbox', { name: 'Adapter' })).not.toBeInTheDocument();
    expect(screen.getByText('1 of 2 packed')).toBeVisible();
  });

  it('brings a removed item back where it was', async () => {
    const user = userEvent.setup();
    answer(FULL);
    open();
    await user.click(await screen.findByRole('button', { name: 'Remove Comfortable shoes' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    const items = within(screen.getByRole('list', { name: 'Packing list' })).getAllByRole('checkbox');
    expect(items[0]).toHaveAccessibleName('Comfortable shoes');
  });

  /** A browser with voices for these languages. */
  function withVoices(...languages: string[]) {
    const speak = vi.fn<(said: { text: string; voice: { lang: string } }) => void>();
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => languages.map((lang) => ({ lang, name: lang })),
      speak,
      cancel: vi.fn(),
    });
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        lang = '';
        rate = 1;
        voice: unknown = null;
        text: string;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    return speak;
  }

  it.each<[string, string | undefined, string, string[], string | null]>([
    ['French in Montreal', 'fr', 'CA', ['en-CA', 'fr-FR', 'fr-CA'], 'fr-CA'],
    ['French in Geneva', 'fr-CH', 'CH', ['de-CH', 'fr-FR'], 'fr-FR'],
    ['Brazilian Portuguese', 'pt-BR', 'BR', ['pt-PT', 'pt_BR'], 'pt_BR'],
    ['Norwegian under its other code', 'no', 'NO', ['nb-NO'], 'nb-NO'],
    ['Cantonese', 'yue', 'HK', ['zh-CN', 'zh-HK'], 'zh-HK'],
    ['Cantonese written as Chinese', 'zh-Hant', 'HK', ['zh_CN_#Hans', 'zh-HK'], 'zh-HK'],
    ['no Cantonese with a Mandarin voice', 'yue-HK', 'HK', ['zh-CN'], null],
    ['Mandarin, not with a Cantonese voice', 'zh-SG', 'SG', ['zh-HK', 'zh-TW'], 'zh-TW'],
    ['nothing in a language nobody named', undefined, 'CA', ['en-CA'], null],
  ])('speaks %s', async (_, phrasesLanguage, countryCode, voices, expected) => {
    const user = userEvent.setup();
    const speak = withVoices(...voices);
    answer({ ...FULL, brief: { ...FULL.brief, phrasesLanguage, countryCode } });
    open();
    await screen.findByText('Buongiorno');
    const button = screen.queryByRole('button', { name: 'Say “Buongiorno” aloud' });
    if (button) await user.click(button);
    expect(speak.mock.calls[0]?.[0].voice.lang ?? null).toBe(expected);
    expect(screen.getByText('Buongiorno').getAttribute('lang')).toBe(phrasesLanguage ?? null);
  });

  it('copies and speaks phrases only where the browser can', async () => {
    const user = userEvent.setup();
    const speak = withVoices('it-IT');
    answer(FULL);
    const view = open();
    await user.click(await screen.findByRole('button', { name: 'Say “Buongiorno” aloud' }));
    expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'Buongiorno', lang: 'it-IT' }));
    await user.click(screen.getByRole('button', { name: 'Copy “Buongiorno”' }));
    expect(await navigator.clipboard.readText()).toBe('Buongiorno');
    view.unmount();

    vi.unstubAllGlobals();
    open();
    await screen.findByText('Good morning', { exact: false });
    expect(screen.queryByRole('button', { name: /aloud/ })).not.toBeInTheDocument();
  });
});
