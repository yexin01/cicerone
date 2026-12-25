import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { BriefPanel } from './index.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
});

describe('BriefPanel', () => {
  it('shows the live answer verbatim with its sources, apart from the stored brief', async () => {
    server.use(
      http.post(url(API_PATHS.destinationBrief), () =>
        HttpResponse.json({
          brief: { destination: 'Florence', summary: 'A walkable city.', entryNote: 'No visa.', sources: [] },
          live: {
            text: 'The **tram** is not running.',
            grounding: { sources: [{ title: 'City notice', url: 'https://city.example/n' }] },
            generatedAt: '2026-05-01T10:00:00Z',
          },
        }),
      ),
    );
    render(<BriefPanel tripId="trip-florence" />, { wrapper: createQueryWrapper() });
    expect(await screen.findByText('A walkable city.')).toBeVisible();
    // Not rendered as Markdown: the answer stays exactly as returned.
    expect(screen.getByRole('region', { name: 'Live updates' })).toHaveTextContent(
      'The **tram** is not running.',
    );
    expect(screen.getByRole('link', { name: /City notice/ })).toHaveAttribute(
      'href',
      'https://city.example/n',
    );
    expect(screen.getByText(/Check official sources/)).toBeVisible();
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
    render(<BriefPanel tripId="trip-florence" />, { wrapper: createQueryWrapper() });
    expect(await screen.findByText('Only the facts for now')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Only the facts for now')).not.toBeInTheDocument());
  });
});
