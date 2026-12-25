import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { parseHotkey } from './hotkeys.ts';
import { useHotkeys, type UseHotkeysOptions } from './useHotkeys.ts';

function Keys({ undo, help, ...options }: { undo: () => void; help: () => void } & UseHotkeysOptions) {
  useHotkeys({ 'mod+z': undo, '?': help }, options);
  return (
    <>
      <input aria-label="Name" />
      <div role="dialog">
        <button>Inside</button>
      </div>
    </>
  );
}

describe('useHotkeys', () => {
  it('parses modifiers and aliases', () => {
    expect(parseHotkey('Mod+Shift+Z')).toMatchObject({ key: 'z', mod: true, shift: true });
    expect(parseHotkey('esc').key).toBe('escape');
  });

  it('fires document shortcuts', async () => {
    const undo = vi.fn();
    const help = vi.fn();
    render(<Keys undo={undo} help={help} />);
    await userEvent.keyboard('{Control>}z{/Control}');
    await userEvent.keyboard('{Shift>}?{/Shift}');
    expect(undo).toHaveBeenCalledOnce();
    expect(help).toHaveBeenCalledOnce();
    await userEvent.keyboard('z');
    expect(undo).toHaveBeenCalledOnce();
  });

  it('stays quiet while typing or inside an overlay, unless allowed', async () => {
    const help = vi.fn();
    const { getByRole, rerender } = render(<Keys undo={() => undefined} help={help} />);
    await userEvent.type(getByRole('textbox'), '?');
    getByRole('button').focus();
    await userEvent.keyboard('?');
    expect(help).not.toHaveBeenCalled();
    rerender(<Keys undo={() => undefined} help={help} allowInInputs allowInOverlays />);
    await userEvent.keyboard('?');
    expect(help).toHaveBeenCalledOnce();
  });

  it('can be switched off', async () => {
    const help = vi.fn();
    render(<Keys undo={() => undefined} help={help} enabled={false} />);
    await userEvent.keyboard('?');
    expect(help).not.toHaveBeenCalled();
  });
});
