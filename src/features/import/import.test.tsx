import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { StrictMode, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import type { ExtractedPlace, WishlistItem } from '../../../shared/schemas.ts';
import { WorkspaceContext } from '../../app/trip/workspaceContext.ts';
import { Toaster } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { INBOX_STORAGE_KEY, useInboxStore } from './inbox.ts';
import { takeForSetup } from './handoff.ts';
import { BookingImportDialog, ImportInbox, ImportPage } from './index.ts';
import { useImportJobs } from './jobs.ts';
import { useGenerationStore } from '../../lib/stores/generation.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  useImportJobs.getState().reset();
  useInboxStore.getState().reload();
  window.history.replaceState(null, '', '/');
});

const addTrip = () => useTripsStore.getState().createTrip(sampleItinerary());
const trip = () => useTripsStore.getState().trips['trip-florence'];
const user = () => userEvent.setup();

function show(children: ReactNode) {
  const Wrapper = createQueryWrapper();
  return render(
    <Wrapper>
      {children}
      <Toaster />
    </Wrapper>,
  );
}

const box = () => screen.getByRole('textbox', { name: 'Paste a link or some notes' });
const review = (name?: string) =>
  screen.findByRole('region', { name: new RegExp(`^What was found${name ? `: ${name}` : ''}`) });

const PLACES: ExtractedPlace[] = [
  {
    name: 'Da Enzo',
    note: 'Carbonara',
    category: 'food',
    place: {
      provider: 'google',
      id: 'ChIJenzo',
      name: 'Trattoria Da Enzo al 29',
      address: 'Via dei Vascellari 29',
      location: { lat: 43.7762, lng: 11.2548 },
    },
  },
  { name: 'Boboli terrace', location: { lat: 43.7626, lng: 11.2486 } },
];

const answer = (item: Partial<WishlistItem> = {}, notices: string[] = []) =>
  HttpResponse.json({
    item: { id: 'imp-1', content: 'x', type: 'text', places: PLACES, ...item },
    notices,
  });

async function readNotes(text = 'Dinner at Da Enzo') {
  await user().type(box(), text);
  await user().click(screen.getByRole('button', { name: 'Read it' }));
}

describe('reviewing before saving', () => {
  beforeEach(() => {
    addTrip();
    server.use(http.post(url(API_PATHS.importText), () => answer()));
  });

  it('saves only the ticked places to the trip, as a step that can be undone', async () => {
    show(<ImportInbox tripId="trip-florence" />);
    await readNotes();
    const card = await review();
    expect(within(card).getByRole('checkbox', { name: 'Da Enzo' })).toBeChecked();
    expect(trip()?.wishlist).toEqual([]);

    await user().click(within(card).getByRole('checkbox', { name: 'Boboli terrace' }));
    await user().click(within(card).getByRole('button', { name: 'Save to wishlist' }));

    expect(trip()?.wishlist[0]?.places?.map((p) => p.name)).toEqual(['Da Enzo']);
    expect(screen.queryByRole('region', { name: /What was found/ })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Saved for this trip' })).toHaveTextContent('Da Enzo');

    await user().click(screen.getByRole('button', { name: 'Undo' }));
    expect(trip()?.wishlist).toEqual([]);
    expect(await review()).toBeVisible();
  });

  it('never lets an older confirmation take back a newer save that reads the same', async () => {
    let n = 0;
    server.use(
      http.post(url(API_PATHS.importText), () =>
        answer({ id: `imp-${++n}`, places: PLACES.map((place) => ({ name: `${place.name} ${n}` })) }),
      ),
    );
    show(<ImportInbox tripId="trip-florence" />);
    await readNotes();
    await user().click(within(await review()).getByRole('button', { name: 'Save to wishlist' }));
    await readNotes('And lunch somewhere else');
    await user().click(within(await review()).getByRole('button', { name: 'Save to wishlist' }));
    expect(trip()?.wishlist).toHaveLength(2);

    // one confirmation, and it is about the second save
    await user().click(screen.getByRole('button', { name: 'Undo' }));
    expect(trip()?.wishlist.map((item) => item.id)).toEqual(['imp-1']);
    // it leaves with the next frame; one of the first save would stay for seconds
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument(), {
      timeout: 1000,
    });
  });

  it('puts the places into the plan on the days that suit them, in one undo step', async () => {
    show(<ImportInbox tripId="trip-florence" />);
    await readNotes();
    await user().click(within(await review()).getByRole('button', { name: 'Add to itinerary' }));
    await user().click(screen.getByRole('menuitem', { name: 'Best day for each place' }));

    const [one, two] = trip()!.days;
    // Da Enzo is beside the first day's lunch, the terrace in the gardens of the second
    expect(one?.activities.map((a) => a.title)).toContain('Da Enzo');
    expect(two?.activities.map((a) => a.title)).toContain('Boboli terrace');
    const added = one?.activities.find((a) => a.title === 'Da Enzo');
    expect(added?.place).toEqual({ provider: 'google', id: 'ChIJenzo' });
    expect(added?.location).toBe('');
    expect(JSON.stringify(trip())).not.toContain('Vascellari');

    act(() => void useTripsStore.getState().undo('trip-florence'));
    expect(trip()?.days.flatMap((day) => day.activities)).toHaveLength(5);
  });

  it('shows a long list in part, with what is far from the trip unticked and last', async () => {
    const places = [
      { name: 'Ramen counter', location: { lat: 35.68, lng: 139.76 } },
      ...Array.from({ length: 45 }, (_, i) => ({ name: `Stop ${i}`, location: { lat: 43.77, lng: 11.25 } })),
    ];
    server.use(http.post(url(API_PATHS.importText), () => answer({ places })));
    show(<ImportInbox tripId="trip-florence" />);
    await readNotes();
    const card = await review();
    const rows = () => within(card).getAllByRole('checkbox', { name: /^(Stop|Ramen)/ });
    expect(rows()).toHaveLength(40);
    expect(rows()[0]).toHaveAccessibleName('Stop 0');
    expect(within(card).getByRole('checkbox', { name: 'All (45 of 46 chosen)' })).toBeVisible();

    await user().click(within(card).getByRole('button', { name: 'Show all 46' }));
    expect(rows()).toHaveLength(46);
    expect(rows().at(-1)).toHaveAccessibleName('Ramen counter');
    expect(rows().at(-1)).not.toBeChecked();
    expect(card).toHaveTextContent('Far from this trip');
  });

  it('shows every ticked place that has a position on the map, matched or not', async () => {
    act(() => useUiStore.getState().openPanel('inbox'));
    const workspace = { mode: 'phone', mapVisible: false, activePanel: 'inbox' } as const;
    const noop = () => undefined;
    const doing = { openPanel: noop, closePanel: noop, showMap: noop, showPlan: noop };
    show(
      <WorkspaceContext value={{ ...workspace, ...doing }}>
        <ImportInbox tripId="trip-florence" />
      </WorkspaceContext>,
    );
    await readNotes();
    const card = await review();
    expect(card).toHaveTextContent('Pinned where your source puts it');
    expect(screen.getByRole('button', { name: 'Show 2 places on the map' })).toBeVisible();
    const preview = () => useUiStore.getState().previewPlaces;
    expect(preview()).toMatchObject({
      source: 'import',
      places: [{ name: 'Da Enzo' }],
      unmatched: [{ name: 'Boboli terrace' }],
    });

    await user().click(within(card).getByRole('checkbox', { name: 'Boboli terrace' }));
    expect(screen.getByRole('button', { name: 'Show 1 place on the map' })).toBeVisible();
    expect(preview()?.unmatched).toEqual([]);
  });

  it('lets an unmatched place be matched by hand', async () => {
    server.use(
      http.post(url(API_PATHS.importText), () => answer({ places: [{ name: 'Forte di Belvedere' }] })),
    );
    show(<ImportInbox tripId="trip-florence" />);
    await readNotes();
    const card = await review();
    expect(card).toHaveTextContent('Not found on the map yet');

    await user().click(within(card).getByRole('button', { name: /Find on the map/ }));
    await user().click(await screen.findByRole('option', { name: /Forte di Belvedere/ }));
    await waitFor(() => expect(card).not.toHaveTextContent('Not found on the map yet'));
    await user().click(within(card).getByRole('button', { name: 'Save to wishlist' }));

    expect(trip()?.wishlist[0]?.places?.[0]?.place).toMatchObject({ provider: 'osm', id: 'osm:node/1' });
  });

  it('shows only the source’s own words where Google’s must come from Google’s widget', async () => {
    server.use(
      http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('googleStrict'))),
      http.post(url(API_PATHS.importText), () => answer()),
    );
    show(<ImportInbox />);
    await readNotes();
    const card = await review();
    expect(await within(card).findByRole('button', { name: 'Show Google details' })).toBeVisible();
    expect(card).not.toHaveTextContent('Trattoria Da Enzo al 29');
    expect(card).not.toHaveTextContent('Via dei Vascellari');
    expect(within(card).getByRole('link', { name: /Open in Google Maps/ })).toBeVisible();
  });

  it('does not make a link out of an unsafe address', async () => {
    server.use(
      http.post(url(API_PATHS.importText), () =>
        answer({ type: 'url', content: 'javascript:alert(1)', source: { url: 'javascript:alert(2)' } }),
      ),
    );
    show(<ImportInbox tripId="trip-florence" />);
    await readNotes();
    await review();
    for (const link of screen.queryAllByRole('link')) {
      expect(link.getAttribute('href')).toMatch(/^https?:/);
    }
    expect(screen.queryByText('Open the source')).not.toBeInTheDocument();
  });
});

describe('before there is a trip', () => {
  beforeEach(() => {
    server.use(http.post(url(API_PATHS.importText), () => answer()));
  });

  it('keeps places on the device, without Google’s words, and moves them into a trip later', async () => {
    const view = show(<ImportInbox />);
    await readNotes();
    await user().click(within(await review()).getByRole('button', { name: 'Keep for later' }));

    const stored = localStorage.getItem(INBOX_STORAGE_KEY) ?? '';
    expect(stored).toContain('Da Enzo');
    expect(stored).not.toMatch(/al 29|Vascellari/);
    expect(screen.getByRole('region', { name: 'Saved for later' })).toBeVisible();
    view.unmount();

    addTrip();
    show(<ImportInbox tripId="trip-florence" />);
    await user().click(screen.getByRole('button', { name: /Move to this trip/ }));
    expect(trip()?.wishlist[0]?.places?.map((p) => p.name)).toEqual(['Da Enzo', 'Boboli terrace']);
    expect(useInboxStore.getState().items).toEqual([]);
  });

  it('saves into a chosen trip', async () => {
    addTrip();
    show(<ImportInbox />);
    await readNotes();
    const card = await review();
    await user().selectOptions(within(card).getByRole('combobox', { name: 'Save to' }), 'trip-florence');
    await user().click(within(card).getByRole('button', { name: 'Save to wishlist' }));
    expect(trip()?.wishlist).toHaveLength(1);
    expect(useInboxStore.getState().items).toEqual([]);
  });
});

describe('being honest about what was read', () => {
  it('says before sending what a post behind a login wall gives away', async () => {
    show(<ImportInbox />);
    await user().type(box(), 'https://www.instagram.com/p/abc');
    expect(screen.getByText(/only a preview of a post/)).toBeVisible();
    await user().click(screen.getByRole('button', { name: 'Paste the caption' }));
    expect(box()).toHaveFocus();
  });

  it('marks a result that only saw the preview', async () => {
    server.use(
      http.post(url(API_PATHS.importUrl), () =>
        answer({ type: 'url', places: [] }, [
          'Instagram only shows a preview of this link. For every place in it, paste the caption or upload a screenshot.',
        ]),
      ),
    );
    show(<ImportInbox />);
    await readNotes('https://www.instagram.com/p/abc');
    const card = await review();
    expect(card).toHaveTextContent('Only the link preview was read');
    expect(within(card).getByRole('button', { name: 'Add a screenshot' })).toBeVisible();
  });

  it('repeats on the result that a TikTok video itself was not read', async () => {
    server.use(http.post(url(API_PATHS.importUrl), () => answer({ type: 'url' })));
    show(<ImportInbox />);
    await readNotes('https://www.tiktok.com/@a/video/1');
    expect(await review()).toHaveTextContent('not the video');
  });

  it('names notes after their first line without the list marker', async () => {
    server.use(
      http.post(url(API_PATHS.importText), () =>
        answer({ analysis: { summary: '', tags: [], possibleName: '- Bar Luce: espresso' } }),
      ),
    );
    show(<ImportInbox />);
    await readNotes();
    expect(await review('Bar Luce: espresso')).toBeVisible();
  });

  it('keeps the link of a pasted caption as its source, without claiming to have opened it', async () => {
    let body: unknown;
    server.use(
      http.post(url(API_PATHS.importText), async ({ request }) => {
        body = await request.json();
        return answer();
      }),
    );
    show(<ImportInbox />);
    await readNotes('Gelato near the Pantheon: Giolitti https://www.instagram.com/p/abc');
    const card = await review();
    expect(card).toHaveTextContent('the link was not opened');
    expect(body).toMatchObject({ text: expect.stringContaining('Giolitti') as unknown });
    expect(within(card).getByRole('link', { name: /Open the source/ })).toHaveAttribute(
      'href',
      'https://www.instagram.com/p/abc',
    );
  });
});

describe('when reading fails', () => {
  it.each([
    ['blocked_url', 400, 'That address cannot be opened'],
    ['bad_request', 400, 'That could not be read'],
    ['too_large', 413, 'That is too much in one go'],
    ['rate_limited', 429, 'The limit is reached for now'],
    ['llm_not_configured', 503, 'Reading this needs the AI model'],
    ['provider_unavailable', 503, 'The service is unavailable right now'],
    ['upstream_error', 502, 'That could not be fetched'],
    ['invalid_model_output', 502, 'The answer came back unreadable'],
    ['timeout', 504, 'That took too long'],
    ['unauthorized', 401, 'Sign in to import'],
    ['internal', 500, 'Something went wrong on the server'],
  ])('says what %s means', async (code, status, title) => {
    server.use(
      http.post(url(API_PATHS.importText), () =>
        HttpResponse.json({ error: { code, message: 'From the server.' } }, { status }),
      ),
    );
    show(<ImportInbox />);
    await readNotes();
    expect(await screen.findByRole('alert')).toHaveTextContent(title);
  });

  it('tells a full minute from an AI quota that is used up', async () => {
    const limits = [
      { error: { code: 'rate_limited', message: 'The AI quota of this site is used up for now.' } },
      { error: { code: 'rate_limited', message: 'Too many requests.', retryAfterSeconds: 40 } },
    ];
    server.use(
      http.post(url(API_PATHS.importText), () => HttpResponse.json(limits.shift(), { status: 429 })),
    );
    show(<ImportInbox />);
    await readNotes();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The AI quota of this site is used up for now.',
    );
    await user().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Too many imports for the moment')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Try again in 40 seconds.');
  });

  it('tries again on request, and keeps the failure to itself', async () => {
    let calls = 0;
    server.use(
      http.post(url(API_PATHS.importText), () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ error: { code: 'upstream_error', message: 'No.' } }, { status: 502 })
          : answer();
      }),
    );
    show(<ImportInbox />);
    await readNotes();
    await user().click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await review()).toBeVisible();
  });

  it('cannot send while offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    show(<ImportInbox />);
    await user().type(box(), 'Dinner');
    expect(screen.getByRole('button', { name: 'Read it' })).toBeDisabled();
    expect(screen.getByText('You are offline')).toBeVisible();
  });
});

describe('several at once', () => {
  it('keeps each result with its own input, and a cancelled one never arrives', async () => {
    addTrip();
    const release = new Map<string, () => void>();
    server.use(
      http.post(url(API_PATHS.importUrl), async ({ request }) => {
        const { url: address } = (await request.json()) as { url: string };
        await new Promise<void>((resolve) => release.set(address, resolve));
        return answer({ type: 'url', places: [{ name: address.slice(-3) }], source: { title: address } });
      }),
    );
    show(<ImportInbox tripId="trip-florence" />);
    await readNotes('https://a.example/one{Enter}https://b.example/two{Enter}https://c.example/thr');
    await waitFor(() => expect(release.size).toBe(3));

    await user().click(screen.getByRole('button', { name: 'Cancel https://b.example/two' }));
    for (const address of ['https://c.example/thr', 'https://b.example/two', 'https://a.example/one']) {
      act(() => release.get(address)?.());
    }
    const one = await review('https://a.example/one');
    const three = await review('https://c.example/thr');
    expect(within(one).getByRole('checkbox', { name: 'one' })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'two' })).not.toBeInTheDocument();

    await user().click(within(three).getByRole('button', { name: 'Save to wishlist' }));
    expect(trip()?.wishlist.map((saved) => saved.places?.[0]?.name)).toEqual(['thr']);
    expect(one).toBeVisible();
  });

  it('does not read the same thing twice', async () => {
    let calls = 0;
    server.use(
      http.post(url(API_PATHS.importText), () => {
        calls += 1;
        return answer();
      }),
    );
    show(<ImportInbox />);
    await readNotes();
    await review();
    await readNotes();
    expect(calls).toBe(1);
    expect(screen.getByText('That is already below')).toBeVisible();
  });
});

describe('files', () => {
  const picker = () => screen.getByTestId<HTMLInputElement>('import-files');

  it('reads a map file as text and a picture as an image', async () => {
    const sent: Record<string, unknown> = {};
    server.use(
      http.post(url(API_PATHS.importText), async ({ request }) => {
        sent.text = await request.json();
        return answer({ id: 'imp-kml' });
      }),
      http.post(url(API_PATHS.importImage), async ({ request }) => {
        sent.image = await request.json();
        return answer({ id: 'imp-img', type: 'image' });
      }),
    );
    show(<ImportInbox />);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0, 0, 0, 0]);
    await userEvent.upload(picker(), [
      new File(['<kml><Placemark><name>A</name></Placemark></kml>'], 'map.kml'),
      new File([png], 'rome.png', { type: 'image/png' }),
    ]);
    expect(await review('map.kml')).toHaveTextContent('Read from your file');
    expect(await review('Your picture')).toHaveTextContent('Read from rome.png');
    expect(sent.text).toEqual({ text: '<kml><Placemark><name>A</name></Placemark></kml>' });
    expect(sent.image).toMatchObject({ mimeType: 'image/png', fileName: 'rome.png' });
  });

  it('takes files that are dropped on it or pasted into the box', async () => {
    server.use(http.post(url(API_PATHS.importText), () => answer()));
    show(<ImportInbox />);
    const file = (name: string) => new File([`<kml><Placemark><name>${name}</name></Placemark></kml>`], name);
    fireEvent.drop(box(), { dataTransfer: { types: ['Files'], files: [file('dropped.kml')] } });
    fireEvent.paste(box(), { clipboardData: { files: [file('pasted.kml')], getData: () => '' } });
    expect(await review('dropped.kml')).toBeVisible();
    expect(await review('pasted.kml')).toBeVisible();
  });

  it('explains what cannot be read instead of sending it', async () => {
    show(<ImportInbox />);
    await userEvent
      .setup({ applyAccept: false })
      .upload(picker(), [
        new File(['x'], 'map.kmz'),
        new File(['x'], 'takeout.zip'),
        new File(['x'], 'clip.mp4', { type: 'video/mp4' }),
      ]);
    expect(screen.getByText(/Export as KML/)).toBeVisible();
    expect(screen.getByText(/takeout\.zip: unzip it first/)).toBeVisible();
    expect(screen.getByText(/clip\.mp4: not a picture or a map file/)).toBeVisible();
    expect(useImportJobs.getState().jobs).toEqual([]);
  });
});

describe('handed over from the chat', () => {
  it('puts the link in the box and sends nothing', async () => {
    addTrip();
    show(<ImportInbox tripId="trip-florence" />);
    act(() => useUiStore.getState().setInboxDraft('https://blog.example/ten-places'));
    await waitFor(() => expect(box()).toHaveValue('https://blog.example/ten-places'));
    expect(box()).toHaveFocus();
    expect(useUiStore.getState().inboxDraft).toBeNull();
    expect(useImportJobs.getState().jobs).toEqual([]);
  });
});

describe('/import as the share target', () => {
  const open = (search: string) => {
    window.history.replaceState(null, '', `/import${search}`);
    show(
      <StrictMode>
        <ImportPage />
      </StrictMode>,
    );
  };

  it('shows what was shared, sends it only on request, and saves nothing by itself', async () => {
    addTrip();
    let calls = 0;
    server.use(
      http.post(url(API_PATHS.importText), () => {
        calls += 1;
        return answer();
      }),
    );
    open('?title=Note&text=Dinner%20at%20Da%20Enzo');
    expect(screen.getByText('Shared with Cicerone')).toBeVisible();
    expect(useImportJobs.getState().jobs).toEqual([]);
    expect(calls).toBe(0);

    await user().click(screen.getByRole('button', { name: 'Find the places' }));
    const card = await review();
    expect(calls).toBe(1);
    expect(screen.queryByRole('button', { name: 'Find the places' })).not.toBeInTheDocument();
    expect(trip()?.wishlist).toEqual([]);
    expect(useInboxStore.getState().items).toEqual([]);
    expect(within(card).getByRole('combobox', { name: 'Save to' })).toHaveValue('later');

    await user().click(within(card).getByRole('button', { name: 'Keep for later' }));
    // dealt with: a reload must not read it again
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.queryByText('Shared with Cicerone')).not.toBeInTheDocument();
  });

  it('does not open an address that is not a web page', () => {
    open('?url=javascript%3Aalert(1)');
    expect(screen.getByText(/not a web address that can be opened/)).toBeVisible();
    // quoted once, as refused; not echoed again underneath
    expect(screen.getAllByText(/javascript:alert/)).toHaveLength(1);
    expect(useImportJobs.getState().jobs).toEqual([]);
    expect(screen.queryByRole('link', { name: /javascript/ })).not.toBeInTheDocument();
  });
});

describe('BookingImportDialog', () => {
  const booking = (body: object) =>
    server.use(
      http.post(url(API_PATHS.importBooking), () =>
        HttpResponse.json({ kind: 'mixed', found: ['Something'], logistics: {}, ...body }),
      ),
    );

  async function read(text = 'BA 1 lands 10:45') {
    await user().type(screen.getByRole('textbox', { name: 'Confirmation text' }), text);
    await user().click(screen.getByRole('button', { name: 'Read booking' }));
    await screen.findByRole('heading', { name: 'Check what was found' });
  }

  const flight = {
    logistics: { arrival: { type: 'flight', location: 'FLR', time: '10:40' } },
    items: [
      {
        kind: 'transport',
        role: 'arrival',
        mode: 'flight',
        number: 'AZ 1',
        from: { code: 'FCO' },
        to: { code: 'FLR' },
        arriveDate: '2026-05-04',
        arriveTime: '10:40',
      },
    ],
  };

  it('applies the corrected values and the ticked block as one step', async () => {
    addTrip();
    booking(flight);
    const close = vi.fn();
    show(<BookingImportDialog tripId="trip-florence" open onOpenChange={close} />);
    await read();

    const time = screen.getByLabelText('Time');
    await user().clear(time);
    await user().type(time, '11:05');
    expect(screen.getByRole('checkbox', { name: 'Flight AZ 1 arrives at FLR' })).toBeChecked();
    await user().click(screen.getByRole('button', { name: 'Apply to trip' }));

    expect(trip()?.logistics.arrival).toMatchObject({ type: 'flight', location: 'FLR', time: '11:05' });
    const block = trip()?.days[0]?.activities.find((a) => a.type === 'logistics');
    expect(block).toMatchObject({ time: '11:05', isLocked: true });
    expect(trip()?.logistics.accommodation.name).toBe('Hotel Arno');
    expect(close).toHaveBeenCalledWith(false);

    act(() => void useTripsStore.getState().undo('trip-florence'));
    expect(trip()?.logistics.arrival.location).toBe('Firenze SMN');
    expect(trip()?.days[0]?.activities).toHaveLength(3);
  });

  it('keeps a departure dated after the trip off the last day unless asked', async () => {
    addTrip();
    booking({
      logistics: { departure: { type: 'train', location: 'Firenze SMN', time: '09:10' } },
      items: [
        {
          kind: 'transport',
          role: 'departure',
          mode: 'train',
          from: { name: 'Firenze SMN' },
          to: { city: 'Rome' },
          departDate: '2026-05-06',
          departTime: '09:10',
        },
      ],
    });
    show(<BookingImportDialog tripId="trip-florence" open onOpenChange={() => {}} />);
    await read();
    expect(screen.getByText(/The time is not set for your last day/)).toBeVisible();
    const anyway = screen.getByRole('checkbox', { name: 'Use the time for the last day anyway' });
    expect(anyway).not.toBeChecked();
    await user().click(screen.getByRole('button', { name: 'Apply to trip' }));
    expect(trip()?.logistics.departure.time).toBe('18:00');
  });

  it('says what to check, and leaves a journey of another day out unless asked', async () => {
    addTrip();
    const caution = 'This booking looks cancelled. Add it only if it is still on.';
    const [leg] = flight.items;
    booking({
      ...flight,
      cautions: [caution],
      items: [{ ...leg, departDate: '2026-06-20', arriveDate: '2026-06-20' }],
    });
    show(<BookingImportDialog tripId="trip-florence" open onOpenChange={() => {}} />);
    await read();
    expect(screen.getByText(caution)).toBeVisible();
    expect(screen.getByText(/It is not used as your arrival/)).toBeVisible();
    expect(screen.getByText('There is nothing to add to this trip.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Apply to trip' })).toBeDisabled();

    await user().click(screen.getByRole('checkbox', { name: 'Use it as your arrival anyway' }));
    await user().click(screen.getByRole('button', { name: 'Apply to trip' }));
    expect(trip()?.logistics.arrival).toMatchObject({ location: 'FLR', time: '10:40', reference: 'AZ 1' });
  });

  it('lists the other stays of a booking, and lets the traveler take one of them', async () => {
    addTrip();
    booking({
      logistics: { accommodation: { name: 'Hotel Nuovo' } },
      items: [
        { kind: 'stay', name: 'Hotel Nuovo', checkIn: '2026-05-04', checkOut: '2026-05-05' },
        { kind: 'stay', name: 'Villa Rosa', checkIn: '2026-06-01' },
      ],
    });
    show(<BookingImportDialog tripId="trip-florence" open onOpenChange={() => {}} />);
    await read();
    await user().click(screen.getByRole('button', { name: /^Use this stay: Villa Rosa, check-in/ }));
    expect(screen.getByLabelText('Name')).toHaveValue('Villa Rosa');
    expect(screen.getByRole('button', { name: /^Use this stay: Hotel Nuovo/ })).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Use it for this trip anyway' })).toBeChecked();
    await user().click(screen.getByRole('button', { name: 'Apply to trip' }));
    expect(trip()?.logistics.accommodation).toEqual({ name: 'Villa Rosa', address: '' });
  });

  it('leaves alone what the booking does not state', async () => {
    addTrip();
    booking({ logistics: { arrival: { type: 'flight', location: '', time: '10:45' } } });
    show(<BookingImportDialog tripId="trip-florence" open onOpenChange={() => {}} />);
    await read();
    expect(screen.getByLabelText('Airport, station or city')).toHaveValue('');
    await user().click(screen.getByRole('button', { name: 'Apply to trip' }));
    expect(trip()?.logistics.arrival).toMatchObject({ time: '10:45', location: 'Firenze SMN' });
    expect(trip()?.logistics.departure.time).toBe('18:00');
  });

  it('hands the reviewed values to trip setup, where there is no trip yet', async () => {
    booking({ ...flight, destination: 'Florence', startDate: '2027-05-04' });
    const onResult = vi.fn();
    show(<BookingImportDialog open onOpenChange={() => {}} onResult={onResult} />);
    await read();
    await user().click(screen.getByRole('button', { name: 'Use these details' }));
    expect(onResult).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: 'Florence',
        startDate: '2027-05-04',
        logistics: { arrival: { type: 'flight', location: 'FLR', time: '10:40', reference: 'AZ 1' } },
      }),
    );
  });

  it('keeps the reading for trip setup when there is no trip to add it to', async () => {
    booking({ ...flight, startDate: '2027-05-04' });
    show(<BookingImportDialog open onOpenChange={() => {}} />);
    await read();
    expect(screen.getByText(/Tickets and other bookings are not/)).toBeVisible();
    await user().click(screen.getByRole('link', { name: 'Plan a trip with this' }));
    expect(takeForSetup()).toMatchObject({
      startDate: '2027-05-04',
      logistics: { arrival: { location: 'FLR', time: '10:40' } },
    });
  });

  it('does not offer trip setup while a plan is unfinished, as the planner shows that instead', async () => {
    useGenerationStore.setState({ generation: { status: 'running' } as never });
    booking(flight);
    show(<BookingImportDialog open onOpenChange={() => {}} />);
    await read();
    expect(screen.getByText(/Your plan is not finished/)).toBeVisible();
    expect(screen.queryByRole('link', { name: /Plan a trip/ })).not.toBeInTheDocument();
    useGenerationStore.setState({ generation: null });
  });

  it('never writes into an existing trip when it is filling in a new one', async () => {
    addTrip();
    const before = trip();
    booking(flight);
    const onResult = vi.fn();
    show(<BookingImportDialog open onOpenChange={() => {}} onResult={onResult} />);
    await read();
    await user().click(screen.getByRole('button', { name: 'Use these details' }));
    expect(onResult).toHaveBeenCalledOnce();
    expect(trip()).toBe(before);
  });

  it('stays on the text when nothing was found, and when there is too much of it', async () => {
    booking({ found: [], kind: 'unknown' });
    show(<BookingImportDialog open onOpenChange={() => {}} />);
    await user().type(screen.getByRole('textbox', { name: 'Confirmation text' }), 'hello');
    await user().click(screen.getByRole('button', { name: 'Read booking' }));
    expect(await screen.findByText('No travel details found')).toBeVisible();

    await user().click(screen.getByRole('textbox', { name: 'Confirmation text' }));
    await user().paste('x'.repeat(30_001));
    expect(screen.getByRole('button', { name: 'Read booking' })).toBeDisabled();
    expect(screen.getByText(/Only 30,000 characters/)).toBeVisible();
  });

  it('says why a booking cannot be read without the AI model', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('openData'))));
    server.use(
      http.post(url(API_PATHS.importBooking), () =>
        HttpResponse.json({ error: { code: 'llm_not_configured', message: 'No.' } }, { status: 503 }),
      ),
    );
    show(<BookingImportDialog open onOpenChange={() => {}} />);
    await user().type(screen.getByRole('textbox', { name: 'Confirmation text' }), 'hello');
    await user().click(screen.getByRole('button', { name: 'Read booking' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Reading this needs the AI model');
  });
});
