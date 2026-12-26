import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Toaster } from '../../components/ui/index.ts';
import { LazySetupDialog } from './LazySetupDialog.tsx';

const download = vi.hoisted(() => ({ asked: 0 }));
vi.mock('./SetupDialog.tsx', () => ({
  get SetupDialog() {
    download.asked += 1;
    throw new Error('the chunk could not be fetched');
  },
}));

describe('when the questions cannot be loaded', () => {
  it('says so to someone who asked for them, and closes', async () => {
    const onClose = vi.fn();
    render(
      <>
        <LazySetupDialog mode="revisit" onClose={onClose} />
        <Toaster />
      </>,
    );
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    expect(onClose).toHaveBeenCalled();
  });

  it('stays out of the way on a first visit', async () => {
    const onClose = vi.fn();
    const before = download.asked;
    const { container } = render(<LazySetupDialog mode="first-visit" onClose={onClose} />);
    await vi.waitFor(() => expect(download.asked).toBeGreaterThan(before));
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
    expect(onClose).not.toHaveBeenCalled();
  });
});
