import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog.tsx';
import { toast } from './toast.ts';
import { Toaster } from './Toaster.tsx';

const region = () => screen.getByRole('region', { name: 'Notifications' });
const list = (live: 'polite' | 'assertive') => {
  const found = region().querySelector(`[aria-live="${live}"]`);
  if (!(found instanceof HTMLElement)) throw new Error(`no ${live} list`);
  return found;
};
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Removal waits for the exit animation. */
const gone = (text: string) => waitFor(() => expect(screen.queryByText(text)).not.toBeInTheDocument());
const run = <T,>(action: () => T): T => {
  let result!: T;
  act(() => {
    result = action();
  });
  return result;
};

afterEach(async () => {
  // a frame left pending on the fake clock would stall the animation library for later tests
  if (vi.isFakeTimers()) await act(() => vi.runOnlyPendingTimersAsync());
  vi.useRealTimers();
});

describe('toasts', () => {
  it('has both live regions before anything is announced', () => {
    render(<Toaster />);
    expect(list('polite')).toBeEmptyDOMElement();
    expect(list('assertive')).toBeEmptyDOMElement();
  });

  it('announces errors assertively and the rest politely', () => {
    render(<Toaster />);
    run(() => {
      toast.success('Trip saved', { description: 'On this device.' });
      toast.error('Could not reach the server');
      toast.info('Heads up');
    });
    expect(list('polite')).toHaveTextContent('Trip saved');
    expect(list('polite')).toHaveTextContent('On this device.');
    expect(list('polite')).toHaveTextContent('Heads up');
    expect(list('assertive')).toHaveTextContent('Could not reach the server');
  });

  it('dismisses itself after its duration', async () => {
    vi.useFakeTimers();
    render(<Toaster />);
    run(() => {
      toast.success('Saved');
      toast.error('Failed');
    });
    await tick(4_900);
    expect(screen.getByText('Saved')).toBeInTheDocument();
    await tick(200);
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    await tick(3_000);
    expect(screen.queryByText('Failed')).not.toBeInTheDocument();
  });

  it('waits while hovered or focused', async () => {
    vi.useFakeTimers();
    render(<Toaster />);
    run(() => toast.info('Read me'));
    fireEvent.pointerEnter(region());
    await tick(60_000);
    expect(screen.getByText('Read me')).toBeInTheDocument();
    fireEvent.pointerLeave(region());

    act(() => screen.getByRole('button', { name: 'Dismiss notification' }).focus());
    await tick(60_000);
    expect(screen.getByText('Read me')).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: 'Dismiss notification' }).blur());
    await tick(6_000);
    await tick(100);
    expect(screen.queryByText('Read me')).not.toBeInTheDocument();
  });

  it('hands focus back after a keyboard dismissal, and lets the others run out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    render(
      <>
        <button>Before</button>
        <Toaster />
      </>,
    );
    run(() => {
      toast.info('First', { action: { label: 'Undo', onClick: () => undefined } });
      toast.info('Second');
    });
    act(() => screen.getByRole('button', { name: 'Before' }).focus());
    await user.tab();
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Before' })).toHaveFocus();
    await tick(6_000);
    await tick(100);
    expect(screen.queryByText('Second')).not.toBeInTheDocument();
  });

  it('runs an action such as Undo and closes', async () => {
    const undo = vi.fn();
    render(<Toaster />);
    run(() => toast.info('Stop removed', { action: { label: 'Undo', onClick: undo } }));
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledOnce();
    await gone('Stop removed');
  });

  it('can be dismissed by button or by id, and replaced by id', async () => {
    render(<Toaster />);
    run(() => toast.info('One', { id: 'a' }));
    run(() => toast.success('Two', { id: 'a' }));
    expect(screen.queryByText('One')).not.toBeInTheDocument(); // replaced in place
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    await gone('Two');
    run(() => toast.info('Three', { id: 'b' }));
    run(() => toast.dismiss('b'));
    await gone('Three');
  });

  it('keeps at most four', () => {
    render(<Toaster />);
    run(() => ['1', '2', '3', '4', '5'].forEach((n) => toast.info(`Note ${n}`)));
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.queryByText('Note 1')).not.toBeInTheDocument();
  });

  it('follows a promise from loading to its outcome', async () => {
    render(<Toaster />);
    let resolve!: (value: number) => void;
    const promise = run(() =>
      toast.promise(
        new Promise<number>((done) => {
          resolve = done;
        }),
        { loading: 'Checking hours', success: (n) => `${n} stops open`, error: 'Failed' },
      ),
    );
    expect(screen.getByText('Checking hours')).toBeInTheDocument();
    await act(async () => {
      resolve(3);
      await promise;
    });
    expect(screen.getByText('3 stops open')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('reports a rejected promise as an error and still rejects for the caller', async () => {
    render(<Toaster />);
    const failure = new Error('nope');
    const promise = run(() =>
      toast.promise(Promise.reject(failure), {
        loading: 'Saving',
        success: 'Saved',
        error: (error) => (error instanceof Error ? error.message : 'Unknown'),
      }),
    );
    await act(async () => {
      await expect(promise).rejects.toBe(failure);
    });
    expect(list('assertive')).toHaveTextContent('nope');
  });

  it('moves into an open modal dialog, where it stays usable', async () => {
    const { rerender } = render(
      <>
        <Toaster />
        <Dialog open={false} onOpenChange={() => undefined} title="Settings" />
      </>,
    );
    run(() => toast.info('Saved'));
    rerender(
      <>
        <Toaster />
        <Dialog open onOpenChange={() => undefined} title="Settings" />
      </>,
    );
    expect(within(screen.getByRole('dialog')).getByText('Saved')).toBeInTheDocument();
    rerender(
      <>
        <Toaster />
        <Dialog open={false} onOpenChange={() => undefined} title="Settings" />
      </>,
    );
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });
});
