import { fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';
import { useFloating } from './useFloating.ts';

function Floating() {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const floatingRef = useRef<HTMLDivElement>(null);
  useFloating({ open: true, anchorRef, floatingRef });
  return (
    <>
      <button ref={anchorRef}>Anchor</button>
      <div ref={floatingRef} data-testid="floating">
        <ul>
          <li>Option</li>
        </ul>
      </div>
    </>
  );
}

// jsdom has no layout, so this checks when the position is recomputed, not where it lands
describe('useFloating', () => {
  it('repositions when the page scrolls but not when its own content does', () => {
    render(<Floating />);
    const floating = screen.getByTestId('floating');
    floating.style.top = '999px';
    fireEvent.scroll(screen.getByRole('list'));
    expect(floating.style.top).toBe('999px');
    fireEvent.scroll(document);
    expect(floating.style.top).not.toBe('999px');
  });
});
