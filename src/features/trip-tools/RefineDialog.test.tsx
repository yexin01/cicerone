import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, RefineRequestSchema, type RefineRequest } from '../../../shared/api.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  controlledStream,
  createQueryWrapper,
  planStream,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  sseResponse,
  url,
} from '../../test/msw/server.ts';
import { RefineDialog } from './index.ts';
import { useOutcomeStore } from './refine/run.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  useOutcomeStore.setState({}, true);
  const base = sampleItinerary();
  base.days[1]!.activities[0]!.isLocked = true;
  useTripsStore.getState().createTrip(base);
});

const trip = () => useTripsStore.getState().trips['trip-florence']!;
const titles = () => trip().days.flatMap((d) => d.activities.map((a) => a.title));

const sent: RefineRequest[] = [];
/** A planner that answers with `change` applied to what it was sent. */
function planner(change: (itinerary: Itinerary) => Itinerary, changeSummary = 'Made the day lighter.') {
  sent.length = 0;
  server.use(
    http.post(url(API_PATHS.tripsRefine), async ({ request }) => {
      const body = RefineRequestSchema.parse(await request.json());
      sent.push(body);
      return sseResponse(planStream(change(body.itinerary), { changeSummary }));
    }),
  );
}
const without = (id: string) => (itinerary: Itinerary) => ({
  ...itinerary,
  days: itinerary.days.map((d) => ({ ...d, activities: d.activities.filter((a) => a.id !== id) })),
});

function Harness({ dayNumber }: { dayNumber?: number }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open
      </button>
      <RefineDialog
        tripId="trip-florence"
        {...(dayNumber === undefined ? {} : { dayNumber })}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
const show = (dayNumber?: number) =>
  render(<Harness {...(dayNumber === undefined ? {} : { dayNumber })} />, { wrapper: createQueryWrapper() });
const field = () => screen.findByRole('textbox', { name: 'What should change?' });
const submit = () => userEvent.click(screen.getByRole('button', { name: 'Re-plan' }));

describe('RefineDialog', () => {
  it('re-plans the day, lists what changed and undoes it in one step', async () => {
    planner(without('uffizi'));
    show(1);
    expect(screen.getByRole('dialog', { name: 'Re-plan day 1' })).toBeVisible();
    await userEvent.type(await field(), 'Slower please');
    await submit();

    expect(await screen.findByText('Plan updated')).toBeVisible();
    expect(screen.getByText('Made the day lighter.')).toBeVisible();
    expect(sent[0]).toMatchObject({ instruction: 'Slower please', dayNumber: 1, mode: 'refine' });
    expect(screen.getByText(/Removed/)).toBeVisible();
    expect(titles()).not.toContain('Uffizi');

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(titles()).toContain('Uffizi');
    expect(useTripsStore.getState().canUndo('trip-florence')).toBe(false);
    expect(await screen.findByText('Undone. Your plan is as it was before.')).toBeVisible();
    expect(await field()).toHaveValue('Slower please');
  });

  it('builds the instruction from presets and can take in the whole trip', async () => {
    planner(without('uffizi'));
    show(1);
    await userEvent.click(await screen.findByRole('button', { name: 'Slower pace' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cheaper' }));
    await userEvent.click(screen.getByRole('button', { name: 'Slower pace' }));
    expect(await field()).toHaveValue('Make it cheaper.');
    await userEvent.click(screen.getByRole('radio', { name: 'Whole trip' }));
    expect(screen.getByRole('dialog', { name: 'Re-plan the trip' })).toBeVisible();
    expect(screen.getByText(/1 locked stop stays as it is: Boboli Gardens\./)).toBeVisible();
    await submit();
    await screen.findByText('Plan updated');
    expect(sent[0]?.dayNumber).toBeUndefined();
  });

  it('does not claim an update when nothing changed', async () => {
    planner((itinerary) => itinerary, 'No changes were made.');
    show();
    await userEvent.type(await field(), 'Nothing really');
    await submit();
    expect(await screen.findByText('Nothing needed to change')).toBeVisible();
    expect(screen.queryByText('Plan updated')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('raises the alarm if a locked stop did not survive', async () => {
    planner(without('boboli'));
    show();
    await userEvent.type(await field(), 'Skip the gardens');
    await submit();
    expect(await screen.findByText('A locked stop was changed')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(titles()).toContain('Boboli Gardens');
  });

  it('keeps the wording and the plan after a failure', async () => {
    server.use(
      http.post(url(API_PATHS.tripsRefine), () =>
        HttpResponse.json(
          { error: { code: 'provider_error', message: 'The model is busy.' } },
          { status: 502 },
        ),
      ),
    );
    show(1);
    await userEvent.type(await field(), 'More food');
    await submit();
    expect(await screen.findByText(/The model is busy\. Your plan is as it was\./)).toBeVisible();
    expect(await field()).toHaveValue('More food');
    expect(screen.getByRole('button', { name: 'Re-plan' })).toBeEnabled();
    expect(useTripsStore.getState().canUndo('trip-florence')).toBe(false);
  });

  it('shows the steps and can be cancelled', async () => {
    const stream = controlledStream();
    let signal: AbortSignal | undefined;
    server.use(
      http.post(url(API_PATHS.tripsRefine), ({ request }) => {
        signal = request.signal;
        return stream.response();
      }),
    );
    show(1);
    await userEvent.type(await field(), 'More art');
    await submit();
    await waitFor(() => expect(stream.requested()).toBe(true));
    stream.send({ type: 'stage', stage: 'draft', status: 'start', message: 'Looking at day 1' });
    const steps = await screen.findByRole('list', { name: 'Re-planning steps' });
    expect(await within(steps).findByText('Looking at day 1')).toBeVisible();
    expect(screen.getByRole('progressbar', { name: 'Re-planning' })).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Stopped. Your plan is as it was.')).toBeVisible();
    expect(await field()).toHaveValue('More art');
    await waitFor(() => expect(signal?.aborted).toBe(true));
  });

  it('carries on when closed, then says it is done with a way back', async () => {
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    const info = vi.spyOn(toast, 'info').mockReturnValue('id');
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.tripsRefine), stream.response));
    show(1);
    await userEvent.type(await field(), 'Lighter');
    await submit();
    await waitFor(() => expect(stream.requested()).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(info).toHaveBeenCalledWith('Still re-planning', expect.anything());

    stream.send(...planStream(without('uffizi')(sampleItinerary()), { changeSummary: 'Lighter.' }));
    stream.end();
    await waitFor(() => expect(success).toHaveBeenCalledOnce());
    const [title, options] = success.mock.calls[0]!;
    expect(title).toBe('Plan updated');
    expect(options).toMatchObject({ description: 'Lighter.', action: { label: 'Undo' } });
    // the next time the dialog opens it asks afresh
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(await field()).toHaveValue('');
  });

  it('reports the result in the dialog only, when it is open', async () => {
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    planner(without('uffizi'));
    show(1);
    await userEvent.type(await field(), 'Lighter');
    await submit();
    await screen.findByText('Plan updated');
    expect(success).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(await field()).toHaveValue('');
  });

  it('says that re-planning needs a language model instead of offering a dead button', async () => {
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json(publicConfig('openData', { features: { ...publicConfig().features, llm: false } })),
      ),
    );
    show(1);
    expect(await screen.findByText('Re-planning is not available')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Re-plan' })).not.toBeInTheDocument();
  });
});
