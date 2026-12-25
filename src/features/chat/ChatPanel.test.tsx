import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw/http';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  controlledStream,
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  sseResponse,
  url,
} from '../../test/msw/server.ts';
import { resetChatStore } from './chatStore.ts';
import { ChatPanel } from './index.ts';

const server = setupMswServer();
beforeEach(() => {
  resetChatStore();
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
  useUiStore.getState().resetForTrip('trip-florence');
});

const open = () => render(<ChatPanel tripId="trip-florence" />, { wrapper: createQueryWrapper() });
const titles = () => useTripsStore.getState().trips['trip-florence']?.days[0]?.activities.map((a) => a.title);
const ask = async (text: string) => {
  await userEvent.type(screen.getByRole('textbox', { name: 'Message Cicerone' }), text);
  await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
};

describe('ChatPanel', () => {
  it('changes the plan only when a proposal is applied, and can undo it', async () => {
    open();
    await ask('Add gelato');
    const card = await screen.findByRole('article', { name: /Add a gelato stop/ });
    expect(titles()).not.toContain('Gelato');

    await userEvent.click(within(card).getByRole('button', { name: /^Apply/ }));
    expect(titles()).toContain('Gelato');

    await userEvent.click(within(card).getByRole('button', { name: /^Undo/ }));
    expect(titles()).not.toContain('Gelato');
  });

  it('keeps the conversation in memory only', async () => {
    open();
    await ask('A very private question');
    await screen.findByRole('article', { name: /Add a gelato stop/ });
    expect(JSON.stringify({ ...localStorage })).not.toContain('very private');
    expect(JSON.stringify({ ...localStorage })).not.toContain('Here is a gelato stop');
  });

  it('asks before remembering anything about the traveler', async () => {
    server.use(
      http.post(url(API_PATHS.chat), () =>
        sseResponse([
          {
            type: 'memory',
            items: [
              {
                id: 'm1',
                kind: 'constraint',
                text: 'Vegetarian',
                source: 'chat',
                createdAt: '2026-05-01T10:00:00Z',
              },
            ],
          },
          { type: 'done' },
        ]),
      ),
    );
    open();
    await ask('I am vegetarian');
    await screen.findByRole('button', { name: 'Remember: Vegetarian' });
    expect(useProfileStore.getState().profile.memories).toEqual([]);
  });

  it('can stop a reply, ignoring what arrives afterwards', async () => {
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.chat), () => stream.response()));
    open();
    await ask('Tell me everything');
    await waitFor(() => expect(stream.requested()).toBe(true));
    stream.send({ type: 'text', delta: 'Florence is' });
    await screen.findByText('Florence is');

    await userEvent.click(screen.getByRole('button', { name: 'Stop reply' }));
    expect(await screen.findByText('Stopped.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeVisible();
  });

  it('shows a failure and asks again on request', async () => {
    server.use(
      http.post(
        url(API_PATHS.chat),
        () => sseResponse([{ type: 'error', code: 'upstream_error', message: 'The model is busy.' }]),
        { once: true },
      ),
    );
    open();
    await ask('Add gelato');
    expect(await screen.findByRole('alert')).toHaveTextContent('The model is busy.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('article', { name: /Add a gelato stop/ })).toBeVisible();
    expect(screen.getAllByRole('listitem', { name: 'You' })).toHaveLength(1);
  });

  it('takes a question asked elsewhere in the trip', async () => {
    useUiStore.getState().askAssistant({ text: 'About Duomo: ' });
    open();
    const box = screen.getByRole('textbox', { name: 'Message Cicerone' });
    await waitFor(() => expect(box).toHaveFocus());
    expect(box).toHaveValue('About Duomo: ');
    expect(useUiStore.getState().chatRequest).toBeNull();
  });
});
