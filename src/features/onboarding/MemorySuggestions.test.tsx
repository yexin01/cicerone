import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { resetDataLayer } from '../../test/msw/server.ts';
import { MemorySuggestions, OnboardingGate } from './index.ts';

beforeEach(resetDataLayer);

describe('MemorySuggestions', () => {
  it('saves a preference only on a yes', async () => {
    useProfileStore.getState().addSuggestions([
      {
        id: 'm1',
        kind: 'constraint',
        text: 'Vegetarian',
        source: 'chat',
        createdAt: '2026-05-01T10:00:00Z',
        confidence: 0.8,
      },
      {
        id: 'm2',
        kind: 'like',
        text: 'Early riser',
        source: 'chat',
        createdAt: '2026-05-01T10:00:00Z',
        confidence: 0.8,
      },
    ]);
    render(<MemorySuggestions />);
    await userEvent.click(screen.getByRole('button', { name: 'Remember: Vegetarian' }));
    await userEvent.click(screen.getByRole('button', { name: 'Not now: Early riser' }));
    expect(useProfileStore.getState().profile.memories.map((m) => m.text)).toEqual(['Vegetarian']);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('stays out of the way with nothing to ask', () => {
    const { container } = render(
      <>
        <MemorySuggestions />
        <OnboardingGate />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
