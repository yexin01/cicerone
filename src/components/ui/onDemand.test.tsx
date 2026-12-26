import { render, screen, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DialogUnavailable } from './DialogUnavailable.tsx';
import { onDemand } from './onDemand.tsx';
import { Toaster } from './Toaster.tsx';

const Greeting = ({ name }: { name: string }) => <p>Hello {name}</p>;
const views = {
  Loading: () => <p>Loading</p>,
  Unavailable: ({ name }: { name: string }) => <p>Nothing for {name}</p>,
};

describe('onDemand', () => {
  it('shows the part once it has arrived, and at once the next time', async () => {
    const load = vi.fn(() => Promise.resolve(Greeting));
    const Part = onDemand(load, views);
    const first = render(<Part name="Ada" />);
    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(await screen.findByText('Hello Ada')).toBeInTheDocument();
    first.unmount();

    render(<Part name="Bo" />);
    expect(screen.getByText('Hello Bo')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('asks again after a failed download, the next time it is shown', async () => {
    const load = vi
      .fn<() => Promise<ComponentType<{ name: string }>>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValue(Greeting);
    const Part = onDemand(load, views);
    const first = render(<Part name="Ada" />);
    expect(await screen.findByText('Nothing for Ada')).toBeInTheDocument();
    first.unmount();

    render(<Part name="Ada" />);
    expect(await screen.findByText('Hello Ada')).toBeInTheDocument();
  });

  it('says that a dialog could not be downloaded, and closes it', async () => {
    const Part = onDemand<{ onClose: () => void }>(() => Promise.reject(new TypeError('offline')), {
      Unavailable: DialogUnavailable,
    });
    const onClose = vi.fn();
    render(
      <>
        <Part onClose={onClose} />
        <Toaster />
      </>,
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('That could not be opened')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });
});
