import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay } from 'msw';
import { http, HttpResponse } from 'msw/http';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, type AutocompleteSuggestion } from '../../../shared/api.ts';
import {
  createQueryWrapper,
  placeDetails,
  publicConfig,
  resetDataLayer,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { PlaceAutocomplete, type PlaceAutocompleteProps, type PlaceSelection } from './index.ts';
import { RECENTS_STORAGE_KEY, readRecents, rememberRecent } from './recents.ts';

const server = setupMswServer();
beforeEach(resetDataLayer);

const suggestion = (overrides: Partial<AutocompleteSuggestion> = {}): AutocompleteSuggestion => ({
  provider: 'osm',
  placeId: 'osm:node/1',
  primaryText: 'Lisbon',
  secondaryText: 'Portugal',
  countryCode: 'PT',
  location: { lat: 38.72, lng: -9.14 },
  ...overrides,
});

interface Asked {
  q: string;
  session: string;
  signal: AbortSignal;
}

/** Answers autocomplete with `answer(q)` and keeps what was asked. */
function autocomplete(
  answer: (q: string) => AutocompleteSuggestion[] = () => [suggestion()],
  provider = 'osm',
) {
  const asked: Asked[] = [];
  server.use(
    http.get(url(API_PATHS.placesAutocomplete), ({ request }) => {
      const params = new URL(request.url).searchParams;
      const q = params.get('q') ?? '';
      asked.push({ q, session: params.get('session') ?? '', signal: request.signal });
      return HttpResponse.json({ suggestions: answer(q), provider });
    }),
  );
  return asked;
}

function setup(props: Partial<PlaceAutocompleteProps> = {}) {
  const onSelect = vi.fn<(selection: PlaceSelection) => void>();
  function Harness() {
    const [value, setValue] = useState(props.value ?? '');
    return (
      <PlaceAutocomplete
        kind="destination"
        label="Destination"
        {...props}
        value={value}
        onSelect={(selection) => {
          setValue(selection.name);
          onSelect(selection);
        }}
      />
    );
  }
  render(<Harness />, { wrapper: createQueryWrapper() });
  return { onSelect, box: screen.getByRole('combobox', { name: props.label ?? 'Destination' }) };
}

const option = (name: string | RegExp) => screen.findByRole('option', { name });

describe('looking up what is typed', () => {
  it('waits for a pause in typing and then asks once, for the whole text', async () => {
    const asked = autocomplete();
    const { box } = setup();
    await userEvent.type(box, 'Lisb');
    await option(/^Lisbon/);
    expect(asked.map((a) => a.q)).toEqual(['Lisb']);
  });

  it('asks nothing for a single character, or for a value filled in by the app', async () => {
    const asked = autocomplete();
    const { box } = setup({ value: 'Porto' });
    await userEvent.click(box);
    await userEvent.clear(box);
    await userEvent.type(box, 'P');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(asked).toEqual([]);
  });

  it('cancels a slow request and never lets its answer replace a newer one', async () => {
    let slowSignal: AbortSignal | undefined;
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), async ({ request }) => {
        const q = new URL(request.url).searchParams.get('q') ?? '';
        if (q === 'Par') {
          slowSignal = request.signal;
          await delay(600);
          return HttpResponse.json({
            suggestions: [suggestion({ primaryText: 'Parma' })],
            provider: 'osm',
          });
        }
        return HttpResponse.json({ suggestions: [suggestion({ primaryText: 'Paris' })], provider: 'osm' });
      }),
    );
    const { box } = setup();
    await userEvent.type(box, 'Par');
    await waitFor(() => expect(slowSignal).toBeDefined());
    await userEvent.type(box, 'is');
    await option(/^Paris/);
    expect(slowSignal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(screen.queryByRole('option', { name: /^Parma/ })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: /^Paris/ })).toBeInTheDocument();
  });

  it('does not show what was found for an earlier, erased text', async () => {
    autocomplete((q) => [suggestion({ primaryText: q === 'Rome' ? 'Rome' : 'Oslo' })]);
    const { box } = setup();
    await userEvent.type(box, 'Rome');
    await option(/^Rome/);
    await userEvent.clear(box);
    await userEvent.type(box, 'Os');
    expect(screen.queryByRole('option', { name: /^Rome/ })).not.toBeInTheDocument();
    await option(/^Oslo/);
  });
});

describe('choosing', () => {
  it('reports the suggestion with its address, ids, position and country', async () => {
    autocomplete();
    const { box, onSelect } = setup();
    await userEvent.type(box, 'Lis');
    await userEvent.click(await option(/^Lisbon/));
    expect(onSelect).toHaveBeenLastCalledWith({
      name: 'Lisbon',
      address: 'Portugal',
      placeId: 'osm:node/1',
      ref: { provider: 'osm', id: 'osm:node/1' },
      location: { lat: 38.72, lng: -9.14 },
      countryCode: 'PT',
    });
    expect(box).toHaveValue('Lisbon');
    expect(box).toHaveAttribute('aria-expanded', 'false');
  });

  it('looks up a missing position with the same billing session, then starts a new one', async () => {
    const asked = autocomplete(() => [suggestion({ provider: 'google', location: undefined })], 'google');
    const sessions: string[] = [];
    server.use(
      http.get(url(API_PATHS.placesDetails), ({ request }) => {
        sessions.push(new URL(request.url).searchParams.get('session') ?? '');
        return HttpResponse.json({ place: placeDetails({ location: { lat: 1, lng: 2 } }) });
      }),
    );
    const { box, onSelect } = setup();
    await userEvent.type(box, 'Lis');
    await userEvent.click(await option(/^Lisbon/));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ name: 'Lisbon', resolving: true }));
    await waitFor(() =>
      expect(onSelect).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: 'Lisbon', location: { lat: 1, lng: 2 } }),
      ),
    );
    expect(onSelect.mock.lastCall?.[0]).not.toHaveProperty('resolving');
    expect(sessions).toEqual([asked[0]?.session]);

    await userEvent.clear(box);
    await userEvent.type(box, 'Por');
    await waitFor(() => expect(asked.at(-1)?.q).toBe('Por'));
    expect(asked.at(-1)?.session).not.toBe(asked[0]?.session);
  });

  it('leaves the box alone when the position arrives after the traveler typed on', async () => {
    autocomplete(() => [suggestion({ provider: 'google', location: undefined })], 'google');
    server.use(
      http.get(url(API_PATHS.placesDetails), async () => {
        await delay(150);
        return HttpResponse.json({ place: placeDetails() });
      }),
    );
    const { box, onSelect } = setup();
    await userEvent.type(box, 'Lis');
    await userEvent.click(await option(/^Lisbon/));
    await userEvent.type(box, ' old town');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(onSelect).toHaveBeenLastCalledWith({ name: 'Lisbon old town' });
  });

  it('always takes the traveler’s own words, by keyboard too', async () => {
    autocomplete(() => []);
    const { box, onSelect } = setup();
    await userEvent.type(box, 'the old mill');
    const typed = await option(/^Use “the old mill” as typed/);
    expect(typed).toHaveTextContent('No matches found');
    await userEvent.keyboard('{ArrowDown}');
    expect(box).toHaveAttribute('aria-activedescendant', typed.id);
    await userEvent.keyboard('{Enter}');
    expect(onSelect).toHaveBeenLastCalledWith({ name: 'the old mill' });
    expect(box).toHaveAttribute('aria-expanded', 'false');
  });

  it('can be worked entirely from the keyboard', async () => {
    autocomplete(() => [
      suggestion(),
      suggestion({ placeId: 'osm:node/2', primaryText: 'Lismore', countryCode: 'IE' }),
    ]);
    const { box, onSelect } = setup();
    box.focus();
    await userEvent.keyboard('Lis');
    await option(/^Lismore/);
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Lismore' }));
    expect(box).toHaveFocus();
  });

  it('empties the box with its clear button', async () => {
    autocomplete();
    const { box, onSelect } = setup();
    await userEvent.type(box, 'Lis');
    await option(/^Lisbon/);
    await userEvent.click(screen.getByRole('button', { name: 'Clear text' }));
    expect(box).toHaveValue('');
    expect(box).toHaveFocus();
    expect(onSelect).toHaveBeenLastCalledWith({ name: '' });
  });

  it('offers only real places when only a real place will do', async () => {
    autocomplete(() => []);
    const { box } = setup({ matchOnly: true, kind: 'place' });
    await userEvent.type(box, 'nowhere');
    // said once to screen readers and once on screen
    expect(await screen.findAllByText('No places found. Try other words.')).toHaveLength(2);
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });
});

describe('when suggestions cannot be had', () => {
  it('says so and still takes the text', async () => {
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), () =>
        HttpResponse.json({ error: { code: 'upstream_error', message: 'Down' } }, { status: 502 }),
      ),
    );
    const { box, onSelect } = setup();
    await userEvent.type(box, 'Kyoto');
    const typed = await option(/^Use “Kyoto” as typed/);
    expect(typed).toHaveTextContent('Suggestions are unavailable. Your text is used as typed.');
    await userEvent.click(typed);
    expect(onSelect).toHaveBeenLastCalledWith({ name: 'Kyoto' });
  });

  it('says that the traveler is offline and asks nothing', async () => {
    const asked = autocomplete();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { box } = setup();
    await userEvent.type(box, 'Kyoto');
    expect(await option(/^Use “Kyoto” as typed/)).toHaveTextContent('You are offline.');
    expect(asked).toEqual([]);
  });
});

describe('a name that will be saved', () => {
  it('is asked for as one, so that it comes from a source that allows keeping it', async () => {
    const asked: Array<string | null> = [];
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), ({ request }) => {
        asked.push(new URL(request.url).searchParams.get('keepName'));
        return HttpResponse.json({ suggestions: [suggestion()], provider: 'osm' });
      }),
    );
    const { box } = setup({ kind: 'place', label: 'Stay', keepsName: true });
    await userEvent.type(box, 'Lis');
    await option(/^Lisbon/);
    expect(asked).toEqual(['true']);
  });
});

describe('credits under the list', () => {
  const show = async (
    provider: string,
    attributions: string[] = [],
    config: 'openData' | 'googleStrict' = 'openData',
  ) => {
    server.use(
      http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig(config, { attributions }))),
    );
    autocomplete(() => [suggestion({ provider: provider as AutocompleteSuggestion['provider'] })], provider);
    const { box } = setup();
    await userEvent.type(box, 'Lis');
    await option(/^Lisbon/);
  };

  it('names Google, untranslated', async () => {
    await show('google');
    expect(screen.getByText('Google Maps')).toHaveAttribute('translate', 'no');
  });

  it('names OpenStreetMap for open data', async () => {
    await show('osm');
    expect(screen.getByText('© OpenStreetMap contributors')).toBeVisible();
  });

  // under Google, the server's list names GeoNames but says nothing of the other suggestion service
  it('names OpenStreetMap for its suggestions whatever else the server lists', async () => {
    await show(
      'osm',
      ['Google Maps', 'Place names from GeoNames (CC BY 4.0) via Open-Meteo'],
      'googleStrict',
    );
    const credit = await screen.findByText(/GeoNames/);
    expect(credit).toHaveTextContent('© OpenStreetMap contributors');
    expect(credit).not.toHaveTextContent('Google');
  });

  it('adds the credits the server asks for', async () => {
    await show('osm', ['Places from GeoNames (CC BY 4.0)']);
    expect(await screen.findByText(/Places from GeoNames/)).toBeVisible();
  });

  it('says that demo data is demo data', async () => {
    await show('mock');
    expect(screen.getByText('Demo data')).toBeVisible();
  });
});

describe('a pasted Google Maps link', () => {
  const link = 'https://maps.app.goo.gl/abc123';
  const found = (name: string, extra: object = {}) => ({
    name,
    category: 'culture' as const,
    city: 'Rome',
    place: { provider: 'osm', id: `osm:${name}`, name, location: { lat: 41.89, lng: 12.49 } },
    ...extra,
  });
  const importing = (places: ReturnType<typeof found>[], notices: string[] = []) => {
    const sent: unknown[] = [];
    server.use(
      http.post(url(API_PATHS.importUrl), async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ item: { id: 'w', content: link, type: 'url', places }, notices });
      }),
    );
    return sent;
  };

  it('is read by the import endpoint and picks the place in it', async () => {
    const asked = autocomplete();
    const sent = importing([found('Colosseum')]);
    const { box, onSelect } = setup();
    await userEvent.click(box);
    await userEvent.paste(link);
    await waitFor(() =>
      expect(onSelect).toHaveBeenLastCalledWith({
        name: 'Colosseum',
        placeId: 'osm:Colosseum',
        ref: { provider: 'osm', id: 'osm:Colosseum' },
        location: { lat: 41.89, lng: 12.49 },
      }),
    );
    expect(sent).toEqual([{ url: link }]);
    expect(asked).toEqual([]);
    expect(box).toHaveAccessibleDescription('Picked from your Google Maps link.');
  });

  it('lets the traveler choose when the link lists several places', async () => {
    importing([found('Colosseum'), found('Trevi Fountain')]);
    const { box, onSelect } = setup();
    await userEvent.click(box);
    await userEvent.paste(link);
    await userEvent.click(await option(/^Trevi Fountain/));
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Trevi Fountain' }));
  });

  it('says what to do when the link cannot be read', async () => {
    server.use(
      http.post(url(API_PATHS.importUrl), () =>
        HttpResponse.json({ error: { code: 'upstream_error', message: 'Page gone.' } }, { status: 502 }),
      ),
    );
    const { box } = setup();
    await userEvent.click(box);
    await userEvent.paste(link);
    expect(await screen.findByText(/Could not read that link\. Page gone\./)).toBeVisible();
    expect(box).toHaveAttribute('aria-invalid', 'true');
  });

  it('says what to do when the link holds no place', async () => {
    importing([]);
    const { box } = setup();
    await userEvent.click(box);
    await userEvent.paste(link);
    expect(await screen.findByText(/No place was found in that link/)).toBeVisible();
  });
});

describe('recent picks', () => {
  it('offers them in an empty box, and can forget them', async () => {
    autocomplete();
    const first = setup();
    await userEvent.type(first.box, 'Lis');
    await userEvent.click(await option(/^Lisbon/));
    await userEvent.clear(first.box);
    await userEvent.tab();
    await userEvent.click(first.box);
    await userEvent.click(await option(/^Lisbon/));
    expect(first.onSelect).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'Lisbon', placeId: 'osm:node/1', countryCode: 'PT' }),
    );

    await userEvent.clear(first.box);
    await userEvent.click(await option('Clear recent searches'));
    expect(screen.queryByRole('option', { name: /^Lisbon/ })).not.toBeInTheDocument();
    expect(readRecents('destination')).toEqual([]);
  });

  it('keeps nothing of Google’s: only the words typed to find a place', async () => {
    autocomplete(
      () => [
        suggestion({
          provider: 'google',
          placeId: 'ChIJsecret',
          primaryText: 'Torre de Belém',
          secondaryText: 'Avenida Brasília, Lisboa',
        }),
      ],
      'google',
    );
    const { box } = setup();
    await userEvent.type(box, 'belem tow');
    await userEvent.click(await option(/^Torre de Belém/));
    const stored = localStorage.getItem(RECENTS_STORAGE_KEY) ?? '';
    expect(stored).toContain('belem tow');
    for (const theirs of ['Torre', 'Avenida', 'ChIJsecret', '38.72']) expect(stored).not.toContain(theirs);
  });

  it('are kept apart by kind, and places far from the search are left out', () => {
    rememberRecent('place', { name: 'Near', location: { lat: 41.9, lng: 12.5 } });
    rememberRecent('place', { name: 'Far', location: { lat: 38.7, lng: -9.1 } });
    rememberRecent('destination', { name: 'Rome' });
    expect(readRecents('place', { lat: 41.89, lng: 12.49 }).map((r) => r.name)).toEqual(['Near']);
    expect(readRecents('destination').map((r) => r.name)).toEqual(['Rome']);
  });

  it('survive whatever else is in storage', () => {
    localStorage.setItem(RECENTS_STORAGE_KEY, '{"destination":[{"name":""},{"name":"Oslo"},7],"place":3}');
    expect(readRecents('destination').map((r) => r.name)).toEqual(['Oslo']);
    localStorage.setItem(RECENTS_STORAGE_KEY, 'not json');
    expect(readRecents('destination')).toEqual([]);
  });
});
