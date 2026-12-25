import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS, GenerateRequestSchema } from '../../../shared/api.ts';
import { createDefaultProfile } from '../../../shared/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  planStream,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  sseResponse,
  url,
} from '../../test/msw/server.ts';
import { PlannerPage } from './index.ts';
import { initialForm, toTripInput, validate } from './tripInput.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  window.history.replaceState({}, '', '/plan');
  server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
});

describe('the planner form', () => {
  const profile = createDefaultProfile();
  const form = {
    ...initialForm(profile, new Date('2026-03-01T12:00:00Z')),
    destination: { name: ' Lisbon ' },
  };

  it('starts two weeks out and becomes a trip request', () => {
    expect(form.startDate).toBe('2026-03-15');
    expect(toTripInput({ ...form, budget: '1200,50' }, profile)).toMatchObject({
      destination: 'Lisbon',
      startDate: '2026-03-15',
      durationDays: 3,
      budgetAmount: 1200.5,
    });
    expect(toTripInput(form, profile)).not.toHaveProperty('budgetAmount');
  });

  it('explains what is missing', () => {
    const errors = validate({ ...form, destination: { name: '' }, startDate: '', budget: 'lots' });
    expect(Object.keys(errors).sort()).toEqual(['budget', 'destination', 'startDate']);
  });
});

describe('PlannerPage', () => {
  it('points at the empty destination instead of planning', async () => {
    render(<PlannerPage />, { wrapper: createQueryWrapper() });
    await userEvent.click(screen.getByRole('button', { name: 'Plan my trip' }));
    expect(screen.getByText('Say where you want to go.')).toBeVisible();
    expect(useTripsStore.getState().order).toEqual([]);
  });

  it('plans and opens the new trip', async () => {
    let asked: string | undefined;
    server.use(
      http.post(url(API_PATHS.tripsGenerate), async ({ request }) => {
        asked = GenerateRequestSchema.parse(await request.json()).input.destination;
        return sseResponse(planStream(sampleItinerary()));
      }),
    );
    render(<PlannerPage />, { wrapper: createQueryWrapper() });
    await userEvent.type(screen.getByRole('combobox', { name: 'Destination' }), 'Florence');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Plan my trip' }));
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/trip\//));
    expect(asked).toBe('Florence');
    expect(useTripsStore.getState().order).toHaveLength(1);
  });

  it('keeps the details when planning fails', async () => {
    server.use(
      http.post(url(API_PATHS.tripsGenerate), () =>
        sseResponse([{ type: 'error', code: 'upstream_error', message: 'The planner is busy.' }]),
      ),
    );
    render(<PlannerPage />, { wrapper: createQueryWrapper() });
    await userEvent.type(screen.getByRole('combobox', { name: 'Destination' }), 'Florence');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Plan my trip' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The planner is busy.');
    await userEvent.click(screen.getByRole('button', { name: 'Change the details' }));
    expect(screen.getByRole('combobox', { name: 'Destination' })).toHaveValue('Florence');
  });
});
