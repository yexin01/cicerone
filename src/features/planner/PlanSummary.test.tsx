import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Activity } from '../../../shared/schemas.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleActivity,
  sampleItinerary,
} from '../../test/msw/server.ts';
import { PlanSummary } from './PlanSummary.tsx';
import { usePlanReports } from './planning.ts';

beforeEach(resetDataLayer);

/** The sample plan with its first `stops` places in this state, and a transfer nobody could look up. */
function placesLine(verification: Activity['verification'], stops = 5) {
  const trip = sampleItinerary();
  trip.days
    .flatMap((day) => day.activities)
    .forEach((stop, i) => Object.assign(stop, i < stops ? { verification } : {}));
  trip.days[0]!.activities.push(
    sampleActivity({ id: 'train', time: '20:00', title: 'Train home', type: 'logistics' }),
  );
  const id = useTripsStore.getState().createTrip(trip);
  usePlanReports.setState({ reports: { [id]: { changeSummary: 'Planned.', grounding: null } } });
  render(<PlanSummary tripId={id} />, { wrapper: createQueryWrapper() });
  const line = screen.getByText(/stops matched to/).closest('li')!;
  const tone = /text-(\w+)/.exec(line.querySelector('svg')?.getAttribute('class') ?? '')?.[1];
  return { text: line.textContent, tone };
}

describe('how many places were found', () => {
  it('has a check mark when all of them were', () => {
    expect(placesLine('verified')).toEqual({
      text: '5 of 5 stops matched to real places.',
      tone: 'success',
    });
  });

  it('has none while some are open', () => {
    expect(placesLine('verified', 3)).toEqual({
      text: '3 of 5 stops matched to real places. Check the others before you rely on them.',
      tone: 'info',
    });
  });

  it('warns when nothing could be checked', () => {
    expect(placesLine('unverified')).toEqual({
      text: '0 of 5 stops matched to real places. Check them before you rely on them.',
      tone: 'warning',
    });
  });

  it('says that places were located where the provider gives no names to compare', () => {
    expect(placesLine('ambiguous')).toEqual({
      text: '0 of 5 stops matched to real places. 5 located, but the name could not be compared. Check them before you rely on them.',
      tone: 'info',
    });
  });
});
