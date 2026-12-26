import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster, toast } from '../../components/ui/index.ts';
import { API_PATHS, RefineRequestSchema } from '../../../shared/api.ts';
import { mergeWarnings, validateItinerary } from '../../../shared/engine/validate.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { getConfigSnapshot } from '../../lib/config.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { syncLegs } from '../../lib/trip/legSync.ts';
import {
  createQueryWrapper,
  placeDetails,
  placeSummary,
  planStream,
  publicConfig,
  resetDataLayer,
  sampleActivity,
  sampleItinerary,
  setupMswServer,
  sseResponse,
  transportOptions,
  url,
} from '../../test/msw/server.ts';
import { createActions } from './actions.ts';
import { ItineraryWorkspace } from './index.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  toast.dismiss();
});

const ID = 'trip-florence';
const trip = (): Itinerary => useTripsStore.getState().trips[ID]!;
const ids = (day = 1) => trip().days[day - 1]?.activities.map((a) => a.id);
const activity = (id: string): Activity =>
  trip()
    .days.flatMap((d) => d.activities)
    .find((a) => a.id === id)!;
const depth = () => useTripsStore.getState().history[ID]?.past.length ?? 0;

const stop = (title: string) => screen.getByRole('listitem', { name: title });
const inStop = (title: string) => within(stop(title));
const titles = (day = 1) =>
  within(screen.getByRole('list', { name: `Day ${day} stops` }))
    .queryAllByRole('heading', { level: 3 })
    .map((h) => h.textContent);
const announced = () => screen.getAllByRole('status').map((s) => s.textContent);

/** The sample trip with some stops changed. */
function variant(changes: Record<string, Partial<Activity>>, overrides: Partial<Itinerary> = {}): Itinerary {
  const base = sampleItinerary(overrides);
  for (const day of base.days) {
    day.activities = day.activities.map((a) => ({ ...a, ...changes[a.id] }));
  }
  return base;
}

async function open(itinerary: Itinerary = sampleItinerary(), props: { readOnly?: boolean } = {}) {
  useTripsStore.getState().createTrip(itinerary);
  useUiStore.getState().resetForTrip(itinerary.id);
  const view = render(
    <>
      <ItineraryWorkspace tripId={itinerary.id} {...props} />
      <Toaster />
    </>,
    { wrapper: createQueryWrapper() },
  );
  // The drag layer is loaded on demand; until then the plan is there but takes no input.
  await waitFor(() => expect(view.container.querySelector('[inert]')).toBeNull());
  return { ...view, user: userEvent.setup() };
}

/** The journeys of the sample trip, with a flight home at this time. */
const leavingAt = (time: string): Itinerary['logistics'] => ({
  ...sampleItinerary().logistics,
  departure: { type: 'flight', location: 'FLR', time },
});
/** The days of a trip, a month before. */
const earlier = ({ days }: Itinerary) => days.map((d) => ({ ...d, date: d.date.replace('-05-', '-04-') }));

async function fromMenu(user: ReturnType<typeof userEvent.setup>, title: string, item: string | RegExp) {
  await user.click(screen.getByRole('button', { name: `More actions for ${title}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

describe('stop cards', () => {
  it('say how sure we are about each place, and when it was looked up', async () => {
    const itinerary = variant(
      {
        duomo: { verification: 'verified' },
        lunch: { verification: 'ambiguous' },
        uffizi: { verification: 'unverified' },
      },
      { verifiedAt: new Date(Date.now() - 3 * 3600_000).toISOString() },
    );
    await open(itinerary);

    expect(inStop('Duomo').getByText(/Verified/)).toHaveTextContent('Verified, checked 3 hours ago');
    expect(inStop('Trattoria Mario').getByText('Located, check the name')).toBeVisible();
    expect(inStop('Uffizi').getByText('Not verified')).toBeVisible();
    expect(inStop('Uffizi').getByRole('button', { name: 'Find this place: Uffizi' })).toBeVisible();
    expect(inStop('Duomo').queryByRole('button', { name: /^Find this place/ })).not.toBeInTheDocument();
    // Never checked: nothing is claimed either way.
    expect(inStop('Boboli Gardens').queryByText('Verified')).not.toBeInTheDocument();
  });

  it('never call one of the demo’s made-up places verified', async () => {
    await open(
      variant(
        {
          duomo: { verification: 'verified', place: { provider: 'mock', id: 'mock:duomo' } },
          lunch: { verification: 'ambiguous', place: { provider: 'mock', id: 'mock:lunch' } },
        },
        { verifiedAt: new Date().toISOString() },
      ),
    );
    for (const stop of ['Duomo', 'Trattoria Mario']) {
      expect(inStop(stop).getByText('Sample place')).toBeVisible();
      expect(inStop(stop).queryByText(/Verified|Located/)).not.toBeInTheDocument();
    }
  });

  it('tell estimates from what was paid, and say nothing where nothing is known', async () => {
    await open(
      variant({
        lunch: { actualCost: 61.5 },
        uffizi: { estimatedCost: 0 },
        duomo: { estimatedCost: 0, priceDetail: { category: 'free' } },
      }),
    );
    expect(inStop('Trattoria Mario').getByRole('button', { name: /^Change cost/ })).toHaveTextContent(
      '€61.50 paid',
    );
    expect(inStop('Boboli Gardens').getByRole('button', { name: /^Change cost/ })).toHaveTextContent(
      '€10 est.',
    );
    expect(inStop('Duomo').getByRole('button', { name: /^Change cost/ })).toHaveTextContent('Free');
    expect(inStop('Uffizi').queryByRole('button', { name: /^Change cost/ })).not.toBeInTheDocument();
  });

  it('link only to safe addresses that the data or our own code provides', async () => {
    const { user } = await open(
      variant({
        uffizi: {
          bookingRequired: true,
          why: 'You like painting.',
          links: [
            { kind: 'tickets', label: 'Tickets', url: 'https://tickets.example/uffizi' },
            { kind: 'official', label: 'Bad link', url: 'javascript:alert(1)' },
          ],
          sources: [{ title: 'Also bad', domain: 'x', url: 'data:text/html,hi' }],
        },
        duomo: { bookingRequired: true },
      }),
    );
    expect(inStop('Uffizi').getByRole('link', { name: /^Tickets/ })).toHaveAttribute(
      'href',
      'https://tickets.example/uffizi',
    );
    // Nothing offered: a search built here, and called a search.
    expect(inStop('Duomo').getByRole('link', { name: /^Search for tickets/ })).toBeVisible();

    await user.click(inStop('Uffizi').getByRole('button', { name: 'Why this: Uffizi' }));
    expect(inStop('Uffizi').getByText('You like painting.')).toBeVisible();
    expect(screen.queryByText('Bad link')).not.toBeInTheDocument();
    expect(screen.queryByText('Also bad')).not.toBeInTheDocument();
    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href')).toMatch(/^https?:/);
    }
  });

  it('keep locked and blocked stops where they are', async () => {
    const { user } = await open(
      variant({ duomo: { isLocked: true }, lunch: { type: 'blocked', title: 'Nap' } }),
    );
    for (const title of ['Duomo', 'Nap']) {
      expect(
        inStop(title).queryByRole('button', { name: `Drag ${title} to reorder` }),
      ).not.toBeInTheDocument();
    }
    expect(inStop('Duomo').getByRole('button', { name: 'Move Duomo down' })).toBeDisabled();
    // Blocked time has an hour, not a turn, and there is nothing to unlock.
    expect(inStop('Nap').queryByRole('button', { name: /^(Move|Lock|Unlock) Nap/ })).not.toBeInTheDocument();
    expect(inStop('Duomo').getByText('Locked')).toBeVisible();
    expect(inStop('Nap').queryByText('Not verified')).not.toBeInTheDocument();

    await user.click(inStop('Duomo').getByRole('button', { name: 'Edit Duomo' }));
    const form = screen.getByRole('form', { name: 'Edit Duomo' });
    expect(within(form).getByLabelText('Starts')).toBeDisabled();
    expect(within(form).getByLabelText('Length')).toBeDisabled();
    expect(within(form).getByLabelText('Name')).toBeEnabled();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'More actions for Duomo' }));
    expect(await screen.findByRole('menuitem', { name: /^Move to/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('menuitem', { name: /^Find alternatives/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('show stops in the stored order, past midnight included', async () => {
    const itinerary = variant({ lunch: { time: '23:30' }, uffizi: { time: '00:45' } });
    await open(itinerary);
    expect(titles()).toEqual(['Duomo', 'Trattoria Mario', 'Uffizi']);
    expect(inStop('Uffizi').getByRole('button', { name: /^Change time of Uffizi/ })).toHaveAccessibleName(
      'Change time of Uffizi: 00:45–01:45 +1, next day',
    );
  });
});

describe('with the map', () => {
  it('follows the pointer, and shows a pressed stop', async () => {
    const { user } = await open();
    await user.hover(screen.getByRole('article', { name: 'Uffizi' }));
    expect(useUiStore.getState().hoveredActivityId).toBe('uffizi');
    await user.click(screen.getByRole('article', { name: 'Uffizi' }));
    expect(useUiStore.getState().focusRequest?.activityId).toBe('uffizi');
  });

  it('selects a stop picked elsewhere, and opens its details from the title', async () => {
    const { user } = await open();
    act(() => useUiStore.getState().select('uffizi'));
    expect(screen.getByRole('article', { name: 'Uffizi' })).toHaveAttribute('data-selected', 'true');
    await user.click(screen.getByRole('button', { name: 'Duomo' }));
    expect(useUiStore.getState().selectedActivityId).toBe('duomo');
    expect(useUiStore.getState().detailsTarget).toMatchObject({ activityId: 'duomo', name: 'Duomo' });
  });
});

describe('editing', () => {
  it('reorders through the store, keeps focus on the moved stop and can undo', async () => {
    const { user } = await open();
    await user.click(inStop('Duomo').getByRole('button', { name: 'Move Duomo down' }));
    expect(ids()).toEqual(['lunch', 'duomo', 'uffizi']);
    expect(inStop('Duomo').getByRole('button', { name: 'Move Duomo down' })).toHaveFocus();
    expect(announced()).toContainEqual(expect.stringContaining('Moved Duomo to position 2 of 3.'));

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(ids()).toEqual(['duomo', 'lunch', 'uffizi']);
  });

  it('moves a stop to another day without dragging', async () => {
    const { user } = await open();
    await fromMenu(user, 'Uffizi', /^Move to/);
    const dialog = await screen.findByRole('dialog', { name: 'Move Uffizi' });
    await user.selectOptions(within(dialog).getByLabelText('Day'), '2');
    await user.selectOptions(within(dialog).getByLabelText('Position'), '1');
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));

    expect(ids(2)).toEqual(['boboli', 'uffizi', 'gelato']);
    expect(ids(1)).toEqual(['duomo', 'lunch']);
    expect(useTripsStore.getState().lastUndoLabel(ID)).toBe('Move Uffizi to day 2');
  });

  it('suggests where a stop fits on another day, not after its last meal', async () => {
    const { user } = await open(
      variant({
        boboli: { time: '10:00', durationMinutes: 60 },
        gelato: { title: 'Dinner', type: 'food', time: '20:00', durationMinutes: 90 },
      }),
    );
    await fromMenu(user, 'Uffizi', /^Move to/);
    const dialog = await screen.findByRole('dialog', { name: 'Move Uffizi' });
    await user.selectOptions(within(dialog).getByLabelText('Day'), '2');
    expect(within(dialog).getByLabelText('Position')).toHaveDisplayValue('After Boboli Gardens');
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    expect(ids(2)).toEqual(['boboli', 'uffizi', 'gelato']);
    expect(activity('gelato').time).toBe('20:00');
  });

  it('says what was paid for a stop that is removed', async () => {
    const { user } = await open(variant({ uffizi: { actualCost: 50, isMandatory: true } }));
    await user.click(screen.getByRole('button', { name: 'Remove Uffizi' }));
    expect(
      await screen.findByText('It was a must-do. €50 you recorded as paid is no longer counted.'),
    ).toBeVisible();
  });

  it('closes a dialog about a stop that is gone, for good', async () => {
    const { user } = await open();
    await fromMenu(user, 'Uffizi', /^Move to/);
    expect(await screen.findByRole('dialog', { name: 'Move Uffizi' })).toBeVisible();
    // Say, in another tab.
    const { applyOps, undo } = useTripsStore.getState();
    act(() => void applyOps(ID, [{ op: 'remove_activity', activityId: 'uffizi' }], { source: 'user' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => void undo(ID));
    expect(titles()).toContain('Uffizi');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('moves blocked time to another day at its own hour', async () => {
    const call = { type: 'blocked' as const, title: 'Work call', time: '12:00', durationMinutes: 45 };
    const { user } = await open(variant({ uffizi: { ...call, coordinates: undefined } }));
    await user.click(screen.getByRole('button', { name: 'More actions for Work call' }));
    const move = await screen.findByRole('menuitem', { name: /^Move to/ });
    // It is nowhere on the map.
    expect(screen.queryByRole('menuitem', { name: 'Show on map' })).not.toBeInTheDocument();
    await user.click(move);
    const dialog = await screen.findByRole('dialog', { name: 'Move Work call' });
    // Its time says where it goes.
    expect(within(dialog).queryByLabelText('Position')).not.toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Day'), '2');
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    expect(ids(2)).toEqual(['boboli', 'uffizi', 'gelato']);
    expect(activity('uffizi').time).toBe('12:00');
  });

  it('saves what changed in the form as one step', async () => {
    const { user } = await open();
    await user.click(inStop('Uffizi').getByRole('button', { name: 'Edit Uffizi' }));
    const form = within(screen.getByRole('form', { name: 'Edit Uffizi' }));
    expect(form.getByLabelText('Name')).toHaveFocus();

    await user.clear(form.getByLabelText('Name'));
    await user.type(form.getByLabelText('Name'), 'Uffizi Gallery');
    await user.selectOptions(form.getByLabelText('Length'), '120');
    await user.type(form.getByLabelText('Paid (EUR)'), '50,00');
    await user.type(form.getByLabelText('Your notes'), 'Booked online');
    await user.click(form.getByRole('button', { name: 'Save' }));

    expect(activity('uffizi')).toMatchObject({
      title: 'Uffizi Gallery',
      durationMinutes: 120,
      actualCost: 50,
      estimatedCost: 10,
      userNotes: 'Booked online',
    });
    expect(depth()).toBe(1);
    expect(inStop('Uffizi Gallery').getByRole('button', { name: 'Edit Uffizi Gallery' })).toHaveFocus();
  });

  it('refuses amounts and names that are not', async () => {
    const { user } = await open(variant({ duomo: { actualCost: 8 } }));
    await user.click(inStop('Duomo').getByRole('button', { name: 'Edit Duomo' }));
    const form = within(screen.getByRole('form', { name: 'Edit Duomo' }));

    await user.clear(form.getByLabelText('Estimate (EUR)'));
    await user.type(form.getByLabelText('Estimate (EUR)'), 'ten');
    await user.type(form.getByLabelText('Paid (EUR)'), 'x');
    await user.clear(form.getByLabelText('Name'));
    await user.click(form.getByRole('button', { name: 'Save' }));

    expect(form.getAllByText('Enter a number such as 12 or 12.50.')).toHaveLength(2);
    expect(form.getByText('Give the stop a name.')).toBeVisible();
    expect(depth()).toBe(0);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('takes a recorded amount away when its field is emptied', async () => {
    const { user } = await open(variant({ duomo: { actualCost: 8 } }));
    await user.click(inStop('Duomo').getByRole('button', { name: 'Edit Duomo' }));
    const form = within(screen.getByRole('form', { name: 'Edit Duomo' }));
    await user.clear(form.getByLabelText('Paid (EUR)'));
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(activity('duomo')).not.toHaveProperty('actualCost');
  });

  it('takes a 0 for free and an empty field for "no idea"', async () => {
    const { user } = await open(variant({ duomo: { estimatedCost: 0 } }));
    const costOf = async (title: string, typed: string) => {
      await user.click(inStop(title).getByRole('button', { name: `Edit ${title}` }));
      const form = within(screen.getByRole('form', { name: `Edit ${title}` }));
      const field = form.getByLabelText('Estimate (EUR)');
      const shown = (field as HTMLInputElement).value;
      await user.clear(field);
      if (typed) await user.type(field, typed);
      await user.click(form.getByRole('button', { name: 'Save' }));
      return shown;
    };
    expect(await costOf('Duomo', '0')).toBe('');
    expect(inStop('Duomo').getByRole('button', { name: /^Change cost/ })).toHaveTextContent('Free');
    // A new price ends what was said about the old one.
    expect(await costOf('Duomo', '12')).toBe('0');
    expect(activity('duomo')).toMatchObject({ estimatedCost: 12 });
    expect(activity('duomo')).not.toHaveProperty('priceDetail');
    expect(await costOf('Duomo', '')).toBe('12');
    expect(inStop('Duomo').queryByRole('button', { name: /^Change cost/ })).not.toBeInTheDocument();
  });

  it('says so when a stop cannot start at the time asked for', async () => {
    const { user } = await open();
    await user.click(inStop('Trattoria Mario').getByRole('button', { name: /^Change time/ }));
    const starts = screen.getByLabelText('Starts');
    expect(starts).toHaveFocus();
    await user.clear(starts);
    await user.type(starts, '09:30');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const actual = activity('lunch').time;
    expect(ids()).toEqual(['duomo', 'lunch', 'uffizi']);
    expect(actual).not.toBe('09:30');
    expect(await screen.findByText(`Trattoria Mario starts at ${actual}, not 09:30`)).toBeVisible();
  });

  it('keeps a time that was typed when another stop goes', async () => {
    const { user } = await open();
    await user.click(inStop('Uffizi').getByRole('button', { name: /^Change time/ }));
    const starts = screen.getByLabelText('Starts');
    await user.clear(starts);
    await user.type(starts, '17:15');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(activity('uffizi')).toMatchObject({ time: '17:15', timeChosen: true });

    await user.click(screen.getByRole('button', { name: 'Remove Trattoria Mario' }));
    expect(ids()).toEqual(['duomo', 'uffizi']);
    expect(activity('uffizi').time).toBe('17:15');
    // The stop says why it stays there. A locked one has said so already.
    expect(inStop('Uffizi').getByText('Time set')).toBeVisible();
    expect(inStop('Duomo').queryByText('Time set')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Lock Uffizi' }));
    expect(inStop('Uffizi').queryByText('Time set')).not.toBeInTheDocument();
  });

  it('records locks, must-dos and reactions, and learns from the reaction', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Lock Duomo' }));
    await user.click(screen.getByRole('button', { name: 'Like Duomo' }));
    await fromMenu(user, 'Uffizi', 'Mark as must-do');
    expect(activity('duomo')).toMatchObject({ isLocked: true, feedback: 'like' });
    expect(activity('uffizi').isMandatory).toBe(true);
    expect(screen.getByRole('button', { name: 'Unlock Duomo' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Like Duomo' })).toHaveAttribute('aria-pressed', 'true');
    expect(useProfileStore.getState().pendingSignals.map((s) => s.kind)).toContain('like');

    await user.click(screen.getByRole('button', { name: 'Like Duomo' }));
    expect(activity('duomo').feedback).toBe('neutral');
  });

  it('duplicates a stop right after it', async () => {
    const { user } = await open();
    await fromMenu(user, 'Duomo', 'Duplicate');
    expect(titles()).toEqual(['Duomo', 'Duomo', 'Trattoria Mario', 'Uffizi']);
    expect(depth()).toBe(1);
  });

  it('saves only what was changed in the form, not what moved meanwhile', async () => {
    const { user } = await open();
    await user.click(inStop('Uffizi').getByRole('button', { name: 'Edit Uffizi' }));
    act(() => {
      useTripsStore
        .getState()
        .applyOps(ID, [{ op: 'update_activity', activityId: 'uffizi', patch: { time: '16:00' } }], {
          label: 'Elsewhere',
          source: 'user',
        });
    });
    const form = within(screen.getByRole('form', { name: 'Edit Uffizi' }));
    await user.type(form.getByLabelText('Your notes'), 'Bring the pass');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(activity('uffizi')).toMatchObject({ time: '16:00', userNotes: 'Bring the pass' });
  });

  it('forgets the open form with the stop, so that undo brings back only the stop', async () => {
    const { user } = await open();
    await user.click(inStop('Uffizi').getByRole('button', { name: 'Edit Uffizi' }));
    await fromMenu(user, 'Uffizi', 'Remove from plan');
    expect(ids()).toEqual(['duomo', 'lunch']);
    await user.keyboard('{Control>}z{/Control}');
    expect(ids()).toEqual(['duomo', 'lunch', 'uffizi']);
    expect(screen.queryByRole('form', { name: 'Edit Uffizi' })).not.toBeInTheDocument();
  });

  it('keeps focus on the menu after moving a stop from it', async () => {
    const { user } = await open();
    await fromMenu(user, 'Duomo', 'Move down');
    expect(ids()).toEqual(['lunch', 'duomo', 'uffizi']);
    expect(screen.getByRole('button', { name: 'More actions for Duomo' })).toHaveFocus();
  });

  it('does not offer to swap the venue of a locked stop', async () => {
    const { user } = await open(
      variant({ duomo: { isLocked: true, place: placeSummary({ name: 'Duomo' }) } }),
    );
    await user.click(screen.getByRole('button', { name: 'More actions for Duomo' }));
    expect(await screen.findByRole('menuitem', { name: 'Change the place' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('removes a stop, offers to undo it and moves focus to the next one', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Remove Trattoria Mario' }));
    expect(ids()).toEqual(['duomo', 'uffizi']);
    expect(screen.getByRole('button', { name: 'Uffizi' })).toHaveFocus();

    const note = await screen.findByText('Removed Trattoria Mario');
    expect(note).toBeVisible();
    await user.click(screen.getAllByRole('button', { name: 'Undo' }).at(-1)!);
    expect(ids()).toEqual(['duomo', 'lunch', 'uffizi']);
  });

  it('removes one stop for a double click, although the next button slides under the pointer', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Remove Trattoria Mario' }));
    // The second click of a double click: same spot, now the next stop's button.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Uffizi' }), { detail: 2 });
    expect(ids()).toEqual(['duomo', 'uffizi']);
  });

  it('does not take back something else when the toast is out of date', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Remove Trattoria Mario' }));
    const offer = () => screen.getAllByRole('button', { name: 'Undo' }).at(-1)!;
    await user.click(screen.getByRole('button', { name: 'Lock Duomo' }));
    await user.click(offer());
    expect(ids()).toEqual(['duomo', 'uffizi']);
    expect(activity('duomo').isLocked).toBe(true);
    expect(await screen.findByText(/The plan has changed since/)).toBeVisible();
  });

  it('offers no Undo, which would take back the change before, when nothing changed', async () => {
    const { user } = await open(
      variant({ uffizi: { place: { provider: 'osm', id: 'osm:node/1', name: 'Uffizi Gallery' } } }),
    );
    await user.click(screen.getByRole('button', { name: 'Remove Trattoria Mario' }));
    expect(depth()).toBe(1);
    const place = { provider: 'osm' as const, id: 'osm:node/1', name: 'Uffizi Gallery' };
    const { result } = renderHook(() =>
      createActions(ID, { focus: () => undefined, announce: () => undefined }),
    );
    act(() => {
      toast.dismiss();
      result.current.fix('uffizi', {
        kind: 'apply',
        text: 'Set the place',
        label: 'Set the place',
        ops: [{ op: 'update_activity', activityId: 'uffizi', patch: { place } }],
        alsoMoves: [],
      });
      expect(result.current.moveTo('uffizi', 1, 1)).toBe(false);
    });
    expect(depth()).toBe(1);
    expect(screen.queryByText('Set the place')).not.toBeInTheDocument();
    expect(ids()).toEqual(['duomo', 'uffizi']);
  });

  it('clears a day but keeps what was pinned down', async () => {
    const { user } = await open(variant({ uffizi: { isLocked: true }, duomo: { tags: ['church'] } }));
    await user.click(screen.getByRole('button', { name: 'Day 1 actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Clear day' }));
    expect(ids()).toEqual(['uffizi']);
    expect(await screen.findByText('1 locked or must-do stop stayed.')).toBeVisible();
    // starting a day over is no verdict on what was in it
    expect(useProfileStore.getState().pendingSignals).toEqual([]);
  });

  it('renames a day', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Day 1 actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit title and summary' }));
    const form = within(screen.getByRole('form', { name: 'Edit day 1' }));
    await user.clear(form.getByLabelText('Day title'));
    await user.type(form.getByLabelText('Day title'), 'Cathedral and art');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(trip().days[0]?.title).toBe('Cathedral and art');
    expect(screen.getByText('Cathedral and art')).toBeVisible();
  });
});

describe('undo and redo keys', () => {
  it('step back and forth, but not while typing', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Lock Duomo' }));

    await user.keyboard('{Control>}z{/Control}');
    expect(activity('duomo').isLocked).toBe(false);
    expect(await screen.findByText('Undone: Lock Duomo')).toBeVisible();
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(activity('duomo').isLocked).toBe(true);
    await user.keyboard('{Control>}z{/Control}');
    expect(activity('duomo').isLocked).toBe(false);
    await user.keyboard('{Control>}y{/Control}');
    expect(activity('duomo').isLocked).toBe(true);

    await user.click(inStop('Uffizi').getByRole('button', { name: 'Edit Uffizi' }));
    await user.keyboard('{Control>}z{/Control}');
    expect(activity('duomo').isLocked).toBe(true);
  });
});

describe('warnings', () => {
  beforeEach(() => void vi.setSystemTime(new Date('2026-05-01T12:00:00Z')));
  afterEach(() => void vi.useRealTimers());

  it('are not brought up for a day that is over', async () => {
    vi.setSystemTime(new Date('2026-05-05T06:00:00Z'));
    const warnings = [{ code: 'closed' as const, severity: 'error' as const, message: 'It is closed then.' }];
    await open(variant({ duomo: { warnings }, boboli: { warnings } }));
    expect(inStop('Duomo').queryByText('It is closed then.')).not.toBeInTheDocument();
    expect(inStop('Boboli Gardens').getByText('It is closed then.')).toBeVisible();
    expect(screen.getAllByText('1 to check')).toHaveLength(1);
    expect(screen.getAllByText(', 1 to check')).toHaveLength(1);
  });

  it('offer the way out next to the message', async () => {
    const { user } = await open(
      variant({
        duomo: {
          warnings: [
            {
              code: 'closed',
              severity: 'error',
              message: '"Duomo" is closed at 09:00 on Monday; it opens at 10:00.',
            },
          ],
        },
      }),
    );
    expect(inStop('Duomo').getByText(/is closed at 09:00/)).toBeVisible();
    expect(screen.getByText('1 to check')).toBeVisible();
    await user.click(inStop('Duomo').getByRole('button', { name: 'Move to 10:00, when it is open' }));
    expect(activity('duomo').time).toBe('10:00');
    expect(depth()).toBe(1);
  });

  const checked = (itinerary: Itinerary) => mergeWarnings(itinerary, validateItinerary(itinerary));

  /** A morning with no room left for the Duomo, which overlaps the tour before it. */
  const crowded = () => {
    const base = variant({ duomo: { time: '11:00', durationMinutes: 60 } });
    const pinned = { type: 'culture', isLocked: true } as const;
    base.days[0]!.activities = [
      sampleActivity({ id: 'tour', time: '09:00', title: 'Tour', durationMinutes: 180, ...pinned }),
      base.days[0]!.activities[0]!,
      sampleActivity({ id: 'course', time: '12:00', title: 'Course', durationMinutes: 715, ...pinned }),
    ];
    return checked(base);
  };

  it('stop offering another day once that day is full', async () => {
    await open(crowded());
    await act(() => syncLegs(ID));
    const offer = () => inStop('Duomo').queryByRole('button', { name: 'Move to day 2' });
    expect(offer()).toBeVisible();
    const [monday] = trip().days;
    act(() => {
      const allDay = { type: 'blocked' as const, title: 'Wedding', time: '09:00', durationMinutes: 890 };
      useTripsStore.getState().applyOps(
        ID,
        [
          { op: 'remove_activity', activityId: 'boboli' },
          { op: 'remove_activity', activityId: 'gelato' },
          { op: 'add_activity', dayNumber: 2, activity: allDay },
        ],
        { source: 'user', label: 'Wedding' },
      );
    });
    expect(trip().days[0]).toBe(monday);
    await waitFor(() => expect(offer()).not.toBeInTheDocument());
  });

  it('stop offering an hour that has passed while the plan was open', async () => {
    vi.setSystemTime(new Date('2026-05-04T06:00:00Z'));
    await open(checked(variant({ uffizi: { time: '13:00' } })));
    const offer = () => inStop('Uffizi').queryByRole('button', { name: /^Move to 13:\d\d, after/ });
    expect(offer()).toBeVisible();
    // Picked up again in the afternoon.
    vi.setSystemTime(new Date('2026-05-04T14:00:00Z'));
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(offer()).not.toBeInTheDocument());
    expect(inStop('Uffizi').getByRole('button', { name: 'Move to day 2' })).toBeVisible();
  });

  it('keep the keyboard on the day when the fix sends the stop to one that is not on screen', async () => {
    const { user } = await open(crowded());
    act(() => useUiStore.getState().selectDay(1));
    await user.click(inStop('Duomo').getByRole('button', { name: 'Move to day 2' }));
    expect(ids(2)).toContain('duomo');
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(screen.getByRole('region', { name: /Day 1/ })).toContainElement(
      document.activeElement as HTMLElement,
    );
  });

  it('show trip-wide notes once', async () => {
    await open();
    act(() =>
      useTripsStore
        .getState()
        .setServerWarnings(ID, [{ code: 'weather', severity: 'warn', message: 'A storm is on its way.' }]),
    );
    await userEvent.click(screen.getByRole('button', { name: /notes? about this trip/ }));
    expect(screen.getAllByText('A storm is on its way.')).toHaveLength(1);
  });
});

describe('travel between stops', () => {
  const withLeg = (source: 'osrm' | 'estimate') => {
    const options = transportOptions().map((o) => ({ ...o, source, distanceMeters: 900 }));
    return variant({
      duomo: { leg: { options, selectedOptionId: 'walk' } },
    });
  };

  it('shows the chosen way and lets the traveler pick another', async () => {
    const { user } = await open(withLeg('osrm'));
    const chip = screen.getByRole('button', { name: /^Travel from Duomo to Trattoria Mario/ });
    expect(chip).toHaveTextContent('12 min · 900 m');
    expect(chip).not.toHaveTextContent('estimate');
    const directions = screen.getByRole('link', { name: /^Directions from Duomo to Trattoria Mario/ });
    expect(directions.getAttribute('href')).toContain('google.com/maps/dir');

    await user.click(chip);
    await user.click(await screen.findByRole('menuitemradio', { name: /Bus/ }));
    expect(activity('duomo').leg?.selectedOptionId).toBe('transit');
    expect(chip).toHaveFocus();
  });

  it('labels a guess as one', async () => {
    await open(withLeg('estimate'));
    expect(screen.getByRole('button', { name: /^Travel from Duomo/ })).toHaveTextContent(
      'about 12 min · 900 mestimate',
    );
  });

  it('announces new travel times without moving focus', async () => {
    await open();
    const lock = screen.getByRole('button', { name: 'Lock Duomo' });
    lock.focus();
    await act(() => syncLegs(ID));
    await waitFor(() => expect(announced()).toContain('Travel times updated.'));
    expect(lock).toHaveFocus();
    expect(screen.getByRole('button', { name: /^Travel from Duomo to Trattoria Mario/ })).toBeVisible();
  });

  it('says when travel times could not be fetched, and retries', async () => {
    server.use(http.post(url(API_PATHS.routesLegs), () => new HttpResponse(null, { status: 500 })));
    const { user } = await open();
    await act(() => syncLegs(ID));
    expect(await screen.findByText('Travel times could not be updated')).toBeVisible();
    server.resetHandlers();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.queryByText('Travel times could not be updated')).not.toBeInTheDocument(),
    );
  });
});

describe('the weather beside the days', () => {
  it('is credited to whoever it came from', async () => {
    const attributions = ['Weather data by Google', 'Weather data by Open-Meteo.com'];
    server.use(
      http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('openData', { attributions }))),
    );
    await open();
    expect(await screen.findByText(/Weather data by Google/)).toBeVisible();
    expect(screen.getByRole('link', { name: /Weather data by Open-Meteo/ })).toHaveAttribute(
      'href',
      'https://open-meteo.com/',
    );
  });
});

describe('a plan made in the demo', () => {
  const madeUp = () => sampleItinerary({ generatedBy: { mode: 'mock' } });

  it('says that it is made up, once it is opened on a server with real data', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('openData'))));
    await open(madeUp());
    expect(await screen.findByText('Made with demo data')).toBeVisible();
  });

  it('leaves that to the demo badge while the app itself is the demo', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    await open(madeUp());
    expect(await screen.findByRole('list', { name: 'Day 1 stops' })).toBeInTheDocument();
    expect(screen.queryByText('Made with demo data')).not.toBeInTheDocument();
  });
});

describe('adding a stop', () => {
  it('adds something typed, after the stop where "+" was pressed', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Add a stop after Duomo' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a stop' }));
    await user.type(dialog.getByRole('combobox', { name: 'Place or activity' }), 'Call home');
    // Escape closes the list; before there is one it would close the dialog
    await screen.findByRole('option', { name: /^Use “Call home” as typed/ });
    await user.keyboard('{Escape}');
    expect(dialog.getByLabelText('Type')).toHaveValue('blocked');
    await user.click(dialog.getByRole('button', { name: 'Add stop' }));

    expect(titles()).toEqual(['Duomo', 'Call home', 'Trattoria Mario', 'Uffizi']);
    const added = trip().days[0]!.activities[1]!;
    expect(added).toMatchObject({ type: 'blocked', durationMinutes: 60 });
    expect(added.verification).not.toBe('verified');
    expect(screen.getByRole('button', { name: 'Call home' })).toHaveFocus();
  });

  it('knows when a dinner is and how long it takes, and lets both be changed', async () => {
    const { user } = await open();
    const type = async (button: string) => {
      await user.click(screen.getByRole('button', { name: button }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Add a stop' }));
      await user.type(dialog.getByRole('combobox', { name: 'Place or activity' }), 'Dinner with Anna');
      await screen.findByRole('option', { name: /^Use “Dinner with Anna” as typed/ });
      await user.keyboard('{Escape}');
      return dialog;
    };
    const dialog = await type('Add a stop to day 1');
    expect(dialog.getByLabelText('Type')).toHaveValue('food');
    expect(dialog.getByLabelText('Length')).toHaveValue('90');
    await user.selectOptions(dialog.getByLabelText('Length'), '120');
    await user.click(dialog.getByRole('button', { name: 'Add stop' }));
    const dinner = trip().days[0]!.activities.at(-1)!;
    expect(dinner).toMatchObject({ title: 'Dinner with Anna', time: '19:30', durationMinutes: 120 });
    // the usual hour is a guess, not a wish
    expect(dinner.timeChosen).toBeUndefined();

    // where "+" was pressed counts for more than the usual hour
    const again = await type('Add a stop after Duomo');
    await user.click(again.getByRole('button', { name: 'Add stop' }));
    expect(titles().slice(0, 2)).toEqual(['Duomo', 'Dinner with Anna']);
  });

  it('takes a start time that is typed for the wish it is', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Add a stop to day 1' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a stop' }));
    await user.type(dialog.getByRole('combobox', { name: 'Place or activity' }), 'Concert');
    await screen.findByRole('option', { name: /^Use “Concert” as typed/ });
    await user.keyboard('{Escape}');
    await user.type(dialog.getByLabelText(/^Starts/), '20:00');
    await user.click(dialog.getByRole('button', { name: 'Add stop' }));
    const concert = trip().days[0]!.activities.at(-1)!;
    expect(concert).toMatchObject({ title: 'Concert', time: '20:00', timeChosen: true });
  });

  it('adds a place picked from the search, checked and located', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Add a stop to day 2' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a stop' }));
    await user.type(dialog.getByRole('combobox', { name: 'Place or activity' }), 'Mercato');
    // Suggestions come first; the traveler's own words may be offered after them.
    const [suggestion] = await screen.findAllByRole('option', { name: /Mercato/ });
    await user.click(suggestion!);
    await user.click(dialog.getByRole('button', { name: 'Add stop' }));

    const added = trip().days[1]!.activities.find((a) => a.title === 'Mercato')!;
    expect(added.place).toEqual({ provider: 'osm', id: 'osm:node/1' });
    expect(added.verification).toBe('verified');
    await waitFor(() => expect(added.coordinates).toBeDefined());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('adds an address as a stop of one’s own, not as a sight', async () => {
    const home = { provider: 'osm' as const, location: { lat: 43.77, lng: 11.26 } };
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), () =>
        HttpResponse.json({
          provider: 'osm',
          suggestions: [{ ...home, placeId: 'osm:way/2', primaryText: 'Via Roma 5' }],
        }),
      ),
      http.get(url(API_PATHS.placesDetails), () =>
        HttpResponse.json({
          place: placeDetails({ ...home, id: 'osm:way/2', name: 'Via Roma 5', primaryTypeLabel: 'House' }),
          provider: 'osm',
        }),
      ),
    );
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Add a stop to day 2' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a stop' }));
    await user.type(dialog.getByRole('combobox', { name: 'Place or activity' }), 'Via Roma 5');
    await user.click(await screen.findByRole('option', { name: 'Via Roma 5' }));
    expect(dialog.getByLabelText('Type')).toHaveValue('custom');
    await user.click(dialog.getByRole('button', { name: 'Add stop' }));

    const added = trip().days[1]!.activities.find((a) => a.title === 'Via Roma 5')!;
    expect(added).toMatchObject({ type: 'custom', durationMinutes: 60, place: { id: 'osm:way/2' } });
  });

  it('asks for a name before adding', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Add a stop to day 1' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a stop' }));
    await user.click(dialog.getByRole('button', { name: 'Add stop' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Say what you want to add.');
    expect(depth()).toBe(0);
  });
});

describe('matching a stop to a place', () => {
  it('looks its name up and applies the chosen place', async () => {
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), () =>
        HttpResponse.json({
          provider: 'osm',
          suggestions: [
            {
              provider: 'osm',
              placeId: 'osm:node/1',
              primaryText: 'Uffizi Gallery',
              secondaryText: 'Piazzale degli Uffizi 6, Florence, Italy',
              location: { lat: 43.7678, lng: 11.2553 },
            },
          ],
        }),
      ),
    );
    const { user } = await open(variant({ uffizi: { verification: 'unverified' } }));
    await user.click(screen.getByRole('button', { name: 'Find this place: Uffizi' }));
    await user.click(await screen.findByRole('option', { name: /^Uffizi Gallery/ }));

    expect(activity('uffizi')).toMatchObject({
      title: 'Uffizi',
      place: { provider: 'osm', id: 'osm:node/1' },
      verification: 'verified',
      location: 'Piazzale degli Uffizi 6, Florence, Italy',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The button that opened it is gone, so the stop itself gets the focus.
    expect(screen.getByRole('button', { name: 'Uffizi' })).toHaveFocus();
  });

  it('says when the search fails, and changes nothing', async () => {
    server.use(http.get(url(API_PATHS.placesAutocomplete), () => new HttpResponse(null, { status: 500 })));
    const { user } = await open(variant({ uffizi: { verification: 'unverified' } }));
    await user.click(screen.getByRole('button', { name: 'Find this place: Uffizi' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Find “Uffizi” on the map' }));
    expect((await dialog.findAllByText('Suggestions are unavailable.'))[0]).toBeVisible();
    expect(depth()).toBe(0);
  });
});

describe('saved ideas', () => {
  const withIdeas = () =>
    sampleItinerary({
      wishlist: [
        {
          id: 'w1',
          content: 'https://blog.example/florence',
          type: 'url',
          source: { title: 'Eating in Florence', url: 'https://blog.example/florence' },
          places: [
            { name: 'Mercato Centrale', category: 'food', location: { lat: 43.7765, lng: 11.2531 } },
            { name: 'Uffizi' },
          ],
        },
      ],
    });

  it('adds one to the nearest day, credits the source and remembers the taste', async () => {
    const { user } = await open(withIdeas());
    await user.click(screen.getByRole('button', { name: /^Saved ideas \(2\)/ }));
    const tray = within(screen.getByRole('region', { name: 'Saved ideas' }));
    expect(tray.getAllByRole('link', { name: /Eating in Florence/ })[0]).toHaveAttribute(
      'href',
      'https://blog.example/florence',
    );
    expect(tray.getByText('In your plan, day 1')).toBeVisible();

    await user.click(tray.getByRole('button', { name: 'Add to best day: Mercato Centrale' }));
    expect(trip().days[0]?.activities.map((a) => a.title)).toContain('Mercato Centrale');
    expect(useProfileStore.getState().pendingSignals.map((s) => s.kind)).toEqual(['added']);
    expect(await screen.findByText('Added Mercato Centrale to day 1')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Mercato Centrale' })).toHaveFocus();
  });

  it('adds one to the day chosen', async () => {
    const { user } = await open(withIdeas());
    await user.click(screen.getByRole('button', { name: /^Saved ideas/ }));
    await user.click(screen.getByRole('button', { name: 'Choose day for Mercato Centrale' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Day 2/ }));
    expect(trip().days[1]?.activities.map((a) => a.title)).toContain('Mercato Centrale');
  });
});

describe('suggested changes', () => {
  const propose = () =>
    act(() => {
      useTripsStore.getState().addProposal(ID, {
        id: 'change-1',
        summary: 'Swap lunch for gelato',
        ops: [
          { op: 'remove_activity', activityId: 'lunch' },
          {
            op: 'add_activity',
            dayNumber: 1,
            activity: { title: 'Gelato', type: 'food', durationMinutes: 30 },
          },
        ],
      });
    });

  it('can be previewed without changing anything, then applied', async () => {
    const { user } = await open();
    propose();
    const bar = within(screen.getByRole('region', { name: 'Suggested change' }));
    expect(bar.getByText('Swap lunch for gelato')).toBeInTheDocument();

    await user.click(bar.getByRole('button', { name: 'Preview' }));
    expect(screen.getByRole('listitem', { name: 'Removed: Trattoria Mario' })).toBeInTheDocument();
    expect(inStop('Gelato').getByText('Added')).toBeVisible();
    // While comparing, nothing can be edited.
    for (const name of [/^Move /, /^Remove /, /^Lock /, /^Add a stop/]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(ids()).toEqual(['duomo', 'lunch', 'uffizi']);
    expect(bar.getByRole('button', { name: 'Close preview' })).toHaveFocus();

    await user.click(bar.getByRole('button', { name: 'Apply the suggestion' }));
    expect(titles()).toContain('Gelato');
    expect(titles()).not.toContain('Trattoria Mario');
    expect(screen.queryByRole('region', { name: 'Suggested change' })).not.toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Undo' }).at(-1)!);
    expect(ids()).toEqual(['duomo', 'lunch', 'uffizi']);
  });

  it('offers no Undo for one that the plan already has', async () => {
    const { user } = await open();
    act(() => {
      useTripsStore.getState().addProposal(ID, {
        id: 'change-2',
        summary: 'Lock the cathedral',
        ops: [{ op: 'update_activity', activityId: 'duomo', patch: { isLocked: true } }],
      });
    });
    await user.click(screen.getByRole('button', { name: 'Lock Duomo' }));
    await user.click(screen.getByRole('button', { name: 'Apply the suggestion' }));
    expect(await screen.findByText('Your plan already has this change')).toBeVisible();
    expect(screen.queryByText('Applied the suggestion')).not.toBeInTheDocument();
    expect(activity('duomo').isLocked).toBe(true);
    expect(depth()).toBe(1);
  });

  it('can be dismissed', async () => {
    const { user } = await open();
    propose();
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggestion' }));
    expect(screen.queryByRole('region', { name: 'Suggested change' })).not.toBeInTheDocument();
    expect(ids()).toEqual(['duomo', 'lunch', 'uffizi']);
    expect(useTripsStore.getState().proposalsFor(ID)[0]?.status).toBe('rejected');
  });
});

describe('days', () => {
  it('shows one day at a time when asked', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Day 2' }));
    expect(screen.queryByRole('listitem', { name: 'Duomo' })).not.toBeInTheDocument();
    expect(stop('Boboli Gardens')).toBeVisible();
    expect(useUiStore.getState().selectedDayNumber).toBe(2);
    await user.click(screen.getByRole('button', { name: 'All days' }));
    expect(stop('Duomo')).toBeVisible();
  });

  it('says when a day is empty and when there are no days at all', async () => {
    const empty = sampleItinerary();
    empty.days[1]!.activities = [];
    await open(empty);
    expect(screen.getByText('Nothing was planned for this day.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add a stop to day 2' })).toBeVisible();

    act(() => {
      useTripsStore.getState().replaceTrip(ID, { ...trip(), days: [] });
    });
    expect(screen.getByText('No days in this trip yet')).toBeVisible();
  });

  describe('with nothing on them', () => {
    beforeEach(() => void vi.setSystemTime(new Date('2026-05-01T12:00:00Z')));
    afterEach(() => void vi.useRealTimers());

    const withDay2Empty = (): Itinerary => {
      const itinerary = sampleItinerary();
      itinerary.days[1]!.activities = [];
      return itinerary;
    };
    const planButton = () => screen.findByRole('button', { name: 'Plan day 2' });
    /** Waits for the server's configuration, so that a missing button means something. */
    const settled = () => waitFor(() => expect(getConfigSnapshot()).toBeDefined());

    it('offer to be planned, and take the focus once they are', async () => {
      server.use(
        http.post(url(API_PATHS.tripsRefine), async ({ request }) => {
          const { itinerary } = RefineRequestSchema.parse(await request.json());
          const bargello = sampleActivity({
            id: 'bargello',
            time: '10:00',
            title: 'Bargello',
            type: 'culture',
          });
          const days = itinerary.days.map((d) => (d.dayNumber === 2 ? { ...d, activities: [bargello] } : d));
          return sseResponse(planStream({ ...itinerary, days }));
        }),
      );
      const { user } = await open(withDay2Empty());
      // There is nothing to plan again or to put in order.
      expect(screen.queryByRole('button', { name: 'Re-plan day 2' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Re-plan day 1' })).toBeVisible();

      await user.click(await planButton());
      await user.click(await screen.findByRole('button', { name: 'Plan the day' }));
      await user.click(await screen.findByRole('button', { name: 'Done' }));
      expect(ids(2)).toEqual(['bargello']);
      expect(screen.getByRole('heading', { name: /^Day 2,/ })).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Re-plan day 2' })).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Undo' }));
      expect(ids(2)).toEqual([]);
      expect(await planButton()).toBeVisible();
    });

    it('hand the focus back when nothing came of it', async () => {
      const { user } = await open(withDay2Empty());
      await user.click(await planButton());
      await user.click(await screen.findByRole('button', { name: 'Close' }));
      expect(await planButton()).toHaveFocus();
    });

    it.each<[string, () => Itinerary, { readOnly?: boolean }]>([
      ['is only being looked at', withDay2Empty, { readOnly: true }],
      ['ends too early for it', () => ({ ...withDay2Empty(), logistics: leavingAt('08:00') }), {}],
      ['is over', () => ({ ...withDay2Empty(), days: earlier(withDay2Empty()) }), {}],
    ])('are not offered to be planned in a trip that %s', async (_, itinerary, props) => {
      await open(itinerary(), props);
      await settled();
      expect(screen.getByText(/^Nothing (?:was )?planned/)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Plan day 2' })).not.toBeInTheDocument();
    });

    it('do not promise what a server without a model cannot do', async () => {
      server.use(
        http.get(url(API_PATHS.config), () =>
          HttpResponse.json(
            publicConfig('openData', { features: { ...publicConfig().features, llm: false } }),
          ),
        ),
      );
      await open(withDay2Empty());
      await settled();
      expect(screen.getByText('Nothing planned yet. Add a stop or drag one here.')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Plan day 2' })).not.toBeInTheDocument();
    });
  });

  it('do not offer to plan or to reorder what is over', async () => {
    vi.setSystemTime(new Date('2026-05-05T06:00:00Z'));
    try {
      const { user } = await open();
      expect(screen.getByRole('button', { name: 'Re-plan day 2' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Re-plan day 1' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Optimize day 1' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Day 1 actions' }));
      expect(await screen.findByRole('menuitem', { name: 'Add a stop' })).toBeVisible();
      expect(screen.queryByRole('menuitem', { name: 'Re-plan this day' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('copes with a long trip and a crowded day', async () => {
    const long = sampleItinerary();
    long.days = Array.from({ length: 14 }, (_, d) => ({
      dayNumber: d + 1,
      date: `2026-05-${String(d + 4).padStart(2, '0')}`,
      activities: Array.from({ length: 15 }, (_, i) => ({
        ...long.days[0]!.activities[0]!,
        id: `s${d}-${i}`,
        title: `Stop ${d + 1}.${i + 1}`,
        time: `${String(8 + i).padStart(2, '0')}:00`,
      })),
    }));
    await open(long);
    expect(screen.getByRole('list', { name: 'Day 14 stops' }).children).toHaveLength(15);
  }, 30_000);
});

describe('read-only', () => {
  it.each(['asked to be read-only', 'showing someone else’s shared trip'])(
    'offers no edits when %s',
    async (why) => {
      if (why === 'asked to be read-only') await open(sampleItinerary(), { readOnly: true });
      else {
        const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary());
        render(<ItineraryWorkspace tripId={id} />, { wrapper: createQueryWrapper() });
      }
      expect(stop('Duomo')).toBeVisible();
      for (const name of [
        /^Move /,
        /^Remove /,
        /^Lock /,
        /^Like /,
        /^Edit /,
        /^Change /,
        /^Drag /,
        /^More actions/,
        /^Add a stop/,
        /^Optimize /,
        /^Re-plan/,
        'Undo',
      ]) {
        expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      }
      await userEvent.keyboard('{Control>}z{/Control}');
      expect(screen.getByRole('button', { name: 'Duomo' })).toBeVisible();
    },
  );
});
