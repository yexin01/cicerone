import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Avatar } from './Avatar.tsx';
import { Callout } from './Callout.tsx';
import { Collapsible } from './Collapsible.tsx';
import { EmptyState } from './EmptyState.tsx';
import { ErrorState } from './ErrorState.tsx';
import { LoadingBlock } from './LoadingBlock.tsx';
import { Progress } from './Progress.tsx';
import { Spinner } from './Spinner.tsx';

describe('Progress', () => {
  it('reports a value, clamped to its range', () => {
    render(<Progress label="Checking hours" value={20} max={14} showValue />);
    const bar = screen.getByRole('progressbar', { name: 'Checking hours' });
    expect(bar).toHaveAttribute('aria-valuenow', '14');
    expect(bar).toHaveAttribute('aria-valuemax', '14');
    expect(screen.getByText('100%')).toBeInTheDocument();
  });

  it('is indeterminate without a value', () => {
    render(<Progress label="Drafting" />);
    expect(screen.getByRole('progressbar', { name: 'Drafting' })).not.toHaveAttribute('aria-valuenow');
  });
});

describe('Collapsible', () => {
  it('shows and hides its content from a button', async () => {
    const onOpenChange = vi.fn();
    render(
      <Collapsible title="Opening hours" headingLevel={3} onOpenChange={onOpenChange}>
        Tue to Sun
      </Collapsible>,
    );
    const button = screen.getByRole('button', { name: 'Opening hours' });
    expect(screen.getByRole('heading', { level: 3 })).toContainElement(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Tue to Sun')).not.toBeInTheDocument();
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Tue to Sun')).toBeVisible();
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('can keep hidden content mounted', () => {
    render(
      <Collapsible title="Notes" keepMounted>
        <input aria-label="Note" />
      </Collapsible>,
    );
    expect(screen.getByLabelText('Note')).not.toBeVisible();
  });
});

describe('states', () => {
  it('ErrorState alerts, folds away details and offers retry', async () => {
    const onRetry = vi.fn();
    render(<ErrorState message="The server did not answer." details="504" onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('The server did not answer.');
    expect(screen.getByText('504')).not.toBeVisible();
    await userEvent.click(screen.getByText('Technical details'));
    expect(screen.getByText('504')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('EmptyState has a heading at the requested level', () => {
    render(<EmptyState title="No trips yet" headingLevel={3} action={<button>Plan</button>} />);
    expect(screen.getByRole('heading', { level: 3, name: 'No trips yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Plan' })).toBeInTheDocument();
  });

  it('LoadingBlock and a labelled Spinner are statuses', () => {
    render(
      <>
        <LoadingBlock label="Loading your trips" />
        <Spinner label="Checking" />
      </>,
    );
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toEqual([
      'Loading your trips',
      'Checking',
    ]);
  });

  it('Callout announces only when live, and can be dismissed', async () => {
    const onDismiss = vi.fn();
    const { rerender } = render(<Callout title="Heads up">Standing advice</Callout>);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    rerender(
      <Callout tone="danger" live onDismiss={onDismiss}>
        Save failed
      </Callout>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe('Avatar', () => {
  it('is named, and falls back to initials when the image fails', () => {
    render(<Avatar name="Maya Okafor" src="https://example.com/m.jpg" />);
    const avatar = screen.getByRole('img', { name: 'Maya Okafor' });
    const image = avatar.querySelector('img');
    expect(image).not.toBeNull();
    if (image) fireEvent.error(image);
    expect(avatar).toHaveTextContent('MO');
  });
});
