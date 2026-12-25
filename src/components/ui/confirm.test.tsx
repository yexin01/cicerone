import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { confirm } from './confirm.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { ConfirmHost } from './ConfirmHost.tsx';

const ask = (danger = false) => {
  let answer!: Promise<boolean>;
  act(() => {
    answer = confirm({ title: 'Delete trip?', body: 'It cannot be undone.', confirmLabel: 'Delete', danger });
  });
  return answer;
};

describe('confirm()', () => {
  it('rejects when nothing can show the question', async () => {
    await expect(confirm({ title: 'Anyone?' })).rejects.toThrow('ConfirmHost');
  });

  it('resolves true when confirmed', async () => {
    render(<ConfirmHost />);
    const answer = ask();
    expect(screen.getByRole('dialog', { name: 'Delete trip?' })).toHaveTextContent('It cannot be undone.');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await expect(answer).resolves.toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('resolves false on Cancel, Escape and leaving the page', async () => {
    render(<ConfirmHost />);
    const cancelled = ask();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(cancelled).resolves.toBe(false);

    const escaped = ask();
    await userEvent.keyboard('{Escape}');
    await expect(escaped).resolves.toBe(false);

    const left = ask();
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(left).resolves.toBe(false);
  });

  it('starts on Cancel when the action is destructive', () => {
    render(<ConfirmHost />);
    void ask(true);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('asks queued questions one at a time', async () => {
    render(<ConfirmHost />);
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = confirm({ title: 'First?' });
      second = confirm({ title: 'Second?' });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await expect(first).resolves.toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(second).resolves.toBe(false);
  });
});

describe('ConfirmDialog', () => {
  it('waits for an async action, and stays open to retry if it fails', async () => {
    let fail!: (error: Error) => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const onOpenChange = vi.fn();
    render(<ConfirmDialog open onOpenChange={onOpenChange} title="Publish?" onConfirm={onConfirm} />);
    const button = screen.getByRole('button', { name: 'Confirm' });
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalled();

    await act(async () => {
      fail(new Error('offline'));
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('That did not work');
    expect(button).not.toHaveAttribute('aria-busy');

    onConfirm.mockResolvedValueOnce();
    await userEvent.click(button);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
