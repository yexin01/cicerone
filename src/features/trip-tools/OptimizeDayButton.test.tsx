import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, MatrixRequestSchema } from '../../../shared/api.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { Activity } from '../../../shared/schemas.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleActivity,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { OptimizeDayButton } from './index.ts';

const server = setupMswServer();
beforeEach(() => resetDataLayer());
afterEach(() => vi.useRealTimers());

const stop = (id: string, time: string, lng: number, extra: Partial<Activity> = {}) =>
  sampleActivity({
    id,
    time,
    title: id.toUpperCase(),
    type: 'culture',
    coordinates: { lat: 43.77, lng },
    ...extra,
  });

/** A day that zigzags: east, west, east again, west again. */
const zigzag = (extra: Record<string, Partial<Activity>> = {}) => [
  stop('a', '09:00', 11.25, extra.a),
  stop('b', '11:00', 11.27, extra.b),
  stop('c', '13:00', 11.252, extra.c),
  stop('d', '15:00', 11.272, extra.d),
];

function createDay(activities: Activity[]) {
  const base = sampleItinerary();
  useTripsStore.getState().createTrip({
    ...base,
    days: [{ ...base.days[0]!, activities }, base.days[1]!],
  });
}
const ids = () => useTripsStore.getState().trips['trip-florence']!.days[0]!.activities.map((a) => a.id);

const modes: string[] = [];
function measuring() {
  modes.length = 0;
  server.use(
    http.post(url(API_PATHS.routesMatrix), async ({ request }) => {
      const { points, mode } = MatrixRequestSchema.parse(await request.json());
      modes.push(mode);
      const at = points.map((p) => p.location ?? { lat: 0, lng: 0 });
      return HttpResponse.json({
        durationsMinutes: at.map((from) => at.map((to) => Math.round(haversineMeters(from, to) / 80))),
        provider: 'osrm',
      });
    }),
  );
}

const button = () => screen.getByRole('button', { name: 'Optimize day 1' });
const show = () =>
  render(<OptimizeDayButton tripId="trip-florence" dayNumber={1} />, { wrapper: createQueryWrapper() });
const titlesIn = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) =>
      item.textContent?.replace(/^\d\d:\d\d/, '').replace(/, new position|, stays in place/, ''),
    );

describe('OptimizeDayButton', () => {
  it('shows the measured saving and both orders, then applies them as one undo step', async () => {
    measuring();
    createDay(zigzag());
    show();
    await userEvent.click(button());
    const dialog = await screen.findByRole('dialog', { name: 'Optimize day 1' });
    expect(await within(dialog).findByText(/This order saves about .+ of walking\./)).toBeVisible();
    expect(titlesIn('Now')).toEqual(['A', 'B', 'C', 'D']);
    expect(titlesIn('Suggested')).toEqual(['A', 'C', 'B', 'D']);
    expect(dialog).toHaveTextContent('Travel times from OpenStreetMap routing.');
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
    expect(modes).toEqual(['walk']);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply new order' }));
    expect(ids()).toEqual(['a', 'c', 'b', 'd']);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(useTripsStore.getState().lastUndoLabel('trip-florence')).toBe('Optimize day 1');
    useTripsStore.getState().undo('trip-florence');
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('leaves what has begun where it is on the day itself', async () => {
    measuring();
    createDay([...zigzag(), stop('e', '17:00', 11.253), stop('f', '18:30', 11.271)]);
    // 11:30 in Florence: A is over and B has begun.
    vi.setSystemTime(new Date('2026-05-04T09:30:00Z'));
    show();
    await userEvent.click(button());
    const dialog = await screen.findByRole('dialog', { name: 'Optimize day 1' });
    await within(dialog).findByText(/This order saves/);
    expect(titlesIn('Suggested').slice(0, 2)).toEqual(['A', 'B']);
    expect(dialog).toHaveTextContent('What has begun stays where it is');
  });

  it('has nothing to reorder once the last stops have begun', () => {
    createDay(zigzag());
    vi.setSystemTime(new Date('2026-05-04T14:00:00Z'));
    show();
    expect(button()).toHaveAttribute('aria-disabled', 'true');
  });

  it('times the new journeys before judging the new order', async () => {
    measuring();
    createDay([stop('a', '09:00', 11.25), stop('b', '10:20', 11.278), stop('c', '12:00', 11.264)]);
    show();
    await userEvent.click(button());
    const dialog = await screen.findByRole('dialog', { name: 'Optimize day 1' });
    await within(dialog).findByText(/This order saves/);
    expect(titlesIn('Suggested')).toEqual(['A', 'C', 'B']);
    // The walk to C is longer than the quarter hour assumed for an unknown journey.
    const [, second] = within(screen.getByRole('list', { name: 'Suggested' })).getAllByRole('listitem');
    expect((second?.textContent ?? '').slice(0, 5) > '10:15').toBe(true);
    expect(within(dialog).queryByText('It would also cause problems')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Apply new order' })).toBeVisible();
  });

  it('never moves a locked stop', async () => {
    measuring();
    createDay(zigzag({ b: { isLocked: true } }));
    show();
    await userEvent.click(button());
    const dialog = await screen.findByRole('dialog', { name: 'Optimize day 1' });
    const apply = within(dialog).queryByRole('button', { name: /^Apply/ });
    await within(dialog).findByText(/already in a good order|This order saves/);
    if (apply) await userEvent.click(apply);
    expect(ids()[1]).toBe('b');
    expect(useTripsStore.getState().trips['trip-florence']!.days[0]!.activities[1]?.time).toBe('11:00');
  });

  it('says when there is nothing to gain', async () => {
    measuring();
    createDay([stop('a', '09:00', 11.25), stop('b', '11:00', 11.252), stop('c', '13:00', 11.254)]);
    show();
    await userEvent.click(button());
    const dialog = await screen.findByRole('dialog', { name: 'Optimize day 1' });
    expect(await within(dialog).findByText(/already in a good order/)).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: /^Apply/ })).not.toBeInTheDocument();
  });

  it('explains why a day cannot be reordered', async () => {
    createDay([stop('a', '09:00', 11.25, { isLocked: true }), stop('b', '11:00', 11.27)]);
    show();
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button());
    expect(screen.getByRole('dialog', { name: 'Why day 1 cannot be optimized' })).toHaveTextContent(
      /two stops next to each other that are free to move/,
    );
  });

  it('names a time of the traveler as a reason', async () => {
    createDay([stop('a', '09:00', 11.25), stop('b', '15:30', 11.27, { timeChosen: true })]);
    show();
    await userEvent.click(button());
    expect(screen.getByRole('dialog', { name: 'Why day 1 cannot be optimized' })).toHaveTextContent(
      'stops you gave a time',
    );
  });

  it('uses straight-line times, and says so, when routing fails', async () => {
    server.use(
      http.post(url(API_PATHS.routesMatrix), () =>
        HttpResponse.json({ error: { code: 'provider_error', message: 'Down.' } }, { status: 502 }),
      ),
    );
    createDay(zigzag());
    show();
    await userEvent.click(button());
    const dialog = await screen.findByRole('dialog', { name: 'Optimize day 1' });
    expect(await within(dialog).findByText(/straight-line estimates/)).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Try routed times again' })).toBeVisible();
    expect(titlesIn('Suggested')).toEqual(['A', 'C', 'B', 'D']);
  });

  it('is not offered on a shared trip', () => {
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary({ id: 'shared' }));
    render(<OptimizeDayButton tripId={id} dayNumber={1} />, { wrapper: createQueryWrapper() });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
