import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button.tsx';
import { Menu } from './Menu.tsx';
import { MenuCheckboxItem, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator } from './MenuItem.tsx';

function StopMenu({ onRemove = () => undefined, onLock = () => undefined }) {
  const [onMap, setOnMap] = useState(true);
  const [sort, setSort] = useState('time');
  return (
    <>
      <Menu label="Stop actions" trigger={<Button>More</Button>}>
        <MenuItem>Duplicate</MenuItem>
        <MenuItem>Details</MenuItem>
        <MenuItem disabled onSelect={onLock}>
          Lock
        </MenuItem>
        <MenuCheckboxItem checked={onMap} onCheckedChange={setOnMap}>
          Show on map
        </MenuCheckboxItem>
        <MenuSeparator />
        <MenuRadioGroup label="Sort by" value={sort} onValueChange={setSort}>
          <MenuRadioItem value="time">Time</MenuRadioItem>
          <MenuRadioItem value="distance">Distance</MenuRadioItem>
        </MenuRadioGroup>
        <MenuItem danger onSelect={onRemove}>
          Remove
        </MenuItem>
      </Menu>
      <Button>After</Button>
    </>
  );
}

const trigger = () => screen.getByRole('button', { name: 'More' });
const item = (name: string) => {
  const element = screen.getByText(name, { selector: 'span' }).closest<HTMLElement>('[role^="menuitem"]');
  if (!element) throw new Error(`No menu item "${name}"`);
  return element;
};

describe('Menu', () => {
  it('announces itself on the trigger and opens from the keyboard on the first item', async () => {
    render(<StopMenu />);
    expect(trigger()).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    trigger().focus();
    await userEvent.keyboard('{Enter}');
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu', { name: 'Stop actions' })).toBeInTheDocument();
    expect(item('Duplicate')).toHaveFocus();
  });

  it('moves with arrows, Home and End, wrapping around', async () => {
    render(<StopMenu />);
    trigger().focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(item('Remove')).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(item('Duplicate')).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(item('Remove')).toHaveFocus();
    await userEvent.keyboard('{Home}{ArrowDown}');
    expect(item('Details')).toHaveFocus();
  });

  it('jumps to items by typing, cycling on a repeated letter', async () => {
    render(<StopMenu />);
    trigger().focus();
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('r');
    expect(item('Remove')).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, 650));
    await userEvent.keyboard('d');
    expect(item('Duplicate')).toHaveFocus();
    await userEvent.keyboard('d');
    expect(item('Details')).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, 650));
    await userEvent.keyboard('sh');
    expect(item('Show on map')).toHaveFocus();
  });

  it('runs an item with Space after it was found by typing', async () => {
    const onRemove = vi.fn();
    render(<StopMenu onRemove={onRemove} />);
    trigger().focus();
    await userEvent.keyboard('{ArrowDown}r');
    await new Promise((resolve) => setTimeout(resolve, 650));
    await userEvent.keyboard(' ');
    expect(onRemove).toHaveBeenCalledOnce();
  });

  it('runs an item, closes and returns focus', async () => {
    const onRemove = vi.fn();
    render(<StopMenu onRemove={onRemove} />);
    await userEvent.click(trigger());
    await userEvent.click(item('Remove'));
    expect(onRemove).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('closes on Escape, Tab and outside press', async () => {
    render(<StopMenu />);
    trigger().focus();
    await userEvent.keyboard('{Enter}{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();

    await userEvent.keyboard('{Enter}');
    await userEvent.tab();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();

    await userEvent.click(trigger());
    await userEvent.click(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('keeps checkbox items open and reports radio choices', async () => {
    render(<StopMenu />);
    await userEvent.click(trigger());
    await userEvent.click(item('Show on map'));
    expect(item('Show on map')).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(item('Distance'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await userEvent.click(trigger());
    expect(item('Distance')).toHaveAttribute('aria-checked', 'true');
    expect(item('Time')).toHaveAttribute('aria-checked', 'false');
  });

  it('does not run a disabled item', async () => {
    const onLock = vi.fn();
    render(<StopMenu onLock={onLock} />);
    await userEvent.click(trigger());
    expect(item('Lock')).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(item('Lock'));
    expect(onLock).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});
