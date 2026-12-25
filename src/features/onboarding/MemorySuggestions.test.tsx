import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { MemoryItem } from '../../../shared/profile.ts';
import { Toaster } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { resetDataLayer } from '../../test/msw/state.ts';
import { MemorySuggestions } from './MemorySuggestions.tsx';
import { patchState, readState, reloadOnboardingState } from './state.ts';

beforeEach(() => {
  resetDataLayer();
  reloadOnboardingState();
});

const suggestion = (id: string, text: string, more: Partial<MemoryItem> = {}): MemoryItem => ({
  id,
  text,
  kind: 'like',
  source: 'feedback',
  confidence: 0.6,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...more,
});

const state = () => useProfileStore.getState();
const texts = () => state().profile.memories.map((m) => m.text);
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));

function open(tripId?: string) {
  return render(
    <>
      <MemorySuggestions {...(tripId ? { tripId } : {})} />
      <Toaster />
    </>,
  );
}

describe('suggestions on the profile page', () => {
  it('renders nothing with nothing to ask', () => {
    const { container } = render(<MemorySuggestions />);
    expect(container).toBeEmptyDOMElement();
  });

  it('saves only what is accepted, as it was worded or edited', async () => {
    state().setSuggestions([
      suggestion('a', 'Vegetarian', { kind: 'constraint', evidence: 'Liked 3 vegetable places' }),
      suggestion('b', 'Early riser'),
      suggestion('c', 'Loves markets'),
    ]);
    open();
    expect(texts()).toEqual([]);
    expect(screen.getByText(/Liked 3 vegetable places/)).toBeInTheDocument();

    await press('Remember: Vegetarian');
    await press('Edit before saving: Loves markets');
    const box = screen.getByRole('textbox', { name: 'What to remember' });
    await userEvent.clear(box);
    await userEvent.type(box, 'Loves flower markets{Enter}');
    await press('Dismiss: Early riser');

    expect(texts()).toEqual(['Vegetarian', 'Loves flower markets']);
    expect(state().suggestions).toEqual([]);
    expect(screen.getByRole('heading', { name: 'All caught up' })).toBeInTheDocument();
  });

  it('keeps the keyboard when an edit is given up', async () => {
    state().setSuggestions([suggestion('c', 'Loves markets')]);
    open();
    await press('Edit before saving: Loves markets');
    await userEvent.type(screen.getByRole('textbox', { name: 'What to remember' }), ' a lot{Escape}');
    expect(screen.getByRole('button', { name: 'Edit before saving: Loves markets' })).toHaveFocus();
    expect(state().suggestions.map((s) => s.text)).toEqual(['Loves markets']);
    expect(texts()).toEqual([]);
  });

  it('can take back a dismissal, after which it may be suggested again', async () => {
    state().setSuggestions([suggestion('b', 'Early riser')]);
    open();
    await press('Dismiss: Early riser');
    expect(state().rejected).toHaveLength(1);

    await press('Undo');
    expect(state().rejected).toEqual([]);
    expect(state().suggestions.map((s) => s.text)).toEqual(['Early riser']);
    expect(screen.getByRole('button', { name: 'Remember: Early riser' })).toBeInTheDocument();
  });

  it('shows what an update replaces', async () => {
    const memory = state().addMemory({ text: 'Likes wine', kind: 'like' });
    state().setSuggestions([suggestion(memory?.id ?? '', 'Likes natural wine bars')]);
    open();
    expect(screen.getByText('Replaces: “Likes wine”')).toBeInTheDocument();
    await press('Update: Likes natural wine bars');
    expect(texts()).toEqual(['Likes natural wine bars']);
  });

  it('offers to remove a memory that recent choices argue against, or to keep it', async () => {
    const first = state().addMemory({ text: 'Loves museums', kind: 'like' });
    const second = state().addMemory({ text: 'Avoids bars', kind: 'dislike' });
    state().setSuggestions([], [first?.id ?? '', second?.id ?? '']);
    open();

    await press('Keep memory: Avoids bars');
    await press('Remove memory: Loves museums');
    expect(texts()).toEqual(['Avoids bars']);
    expect(state().contradicted).toEqual([]);

    await press('Undo');
    expect(texts()).toEqual(['Loves museums', 'Avoids bars']);
    expect(state().contradicted).toEqual([first?.id]);
  });
});

describe('the note on a trip page', () => {
  const noticed = () => {
    state().setSuggestions([suggestion('a', 'Enjoys street food'), suggestion('b', 'Enjoys markets')]);
    patchState({ noticed: ['a', 'b'] });
  };

  it('counts what was noticed, opens in place and never as a modal', async () => {
    noticed();
    open('trip-1');
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent(
      'Cicerone noticed 2 things about how you travel',
    );
    expect(screen.queryByRole('button', { name: /^Remember:/ })).not.toBeInTheDocument();

    await press('Review');
    const panel = screen.getByRole('region', { name: 'Waiting for your OK' });
    expect(panel).toHaveFocus();
    expect(within(panel).getAllByRole('button', { name: /^Remember:/ })).toHaveLength(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('stays closed once dismissed, until something new turns up', async () => {
    noticed();
    const view = open('trip-1');
    await press('Dismiss this note');
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
    expect(readState().nudgeDismissed).toEqual(['a', 'b']);
    // the suggestions still wait on the profile page
    expect(state().suggestions).toHaveLength(2);

    view.unmount();
    open('trip-2');
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
  });

  it('leaves what was said in the chat to the chat', () => {
    state().setSuggestions([suggestion('chat-1', 'Is vegetarian', { source: 'chat' })]);
    open('trip-1');
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
  });
});
