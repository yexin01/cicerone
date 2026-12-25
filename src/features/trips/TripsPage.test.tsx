import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { Toaster } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { resetDataLayer, sampleItinerary } from '../../test/msw/server.ts';
import { TripsPage } from './index.ts';

beforeEach(resetDataLayer);

describe('TripsPage', () => {
  it('invites planning when there is nothing', () => {
    render(<TripsPage />);
    expect(screen.getByText('No trips yet')).toBeVisible();
  });

  it('deletes a trip and brings it back on request', async () => {
    useTripsStore.getState().createTrip(sampleItinerary());
    render(
      <>
        <TripsPage />
        <Toaster />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete Two days in Florence' }));
    expect(useTripsStore.getState().order).toEqual([]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('link', { name: 'Two days in Florence' })).toBeVisible();
  });
});
