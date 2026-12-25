import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Toaster } from '../../components/ui/index.ts';
import { LazySetupDialog } from './LazySetupDialog.tsx';

vi.mock('./SetupDialog.tsx', () => ({
  SetupDialog: () => {
    throw new Error('the chunk could not be fetched');
  },
}));

describe('when the questions cannot be loaded', () => {
  it('says so to someone who asked for them, and closes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onClose = vi.fn();
    render(
      <>
        <LazySetupDialog mode="revisit" onClose={onClose} />
        <Toaster />
      </>,
    );
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    expect(onClose).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('stays out of the way on a first visit', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onClose = vi.fn();
    const { container } = render(<LazySetupDialog mode="first-visit" onClose={onClose} />);
    await waitFor(() => expect(logged).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    expect(onClose).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
