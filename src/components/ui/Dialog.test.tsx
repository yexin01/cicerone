import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button.tsx';
import { Dialog, type DialogProps } from './Dialog.tsx';
import { Menu } from './Menu.tsx';
import { MenuItem } from './MenuItem.tsx';
import { Sheet } from './Sheet.tsx';

function Harness(props: Partial<DialogProps> & { onChange?: (open: boolean) => void }) {
  const { onChange, ...rest } = props;
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <Dialog
        title="Rename trip"
        description="Only you see it."
        footer={<Button onClick={() => setOpen(false)}>Save</Button>}
        {...rest}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          onChange?.(next);
        }}
      >
        {rest.children ?? <input aria-label="Name" />}
      </Dialog>
    </>
  );
}

const open = () => userEvent.click(screen.getByRole('button', { name: 'Open' }));

describe('Dialog', () => {
  it('is a modal named by its title and focuses the first field', async () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    render(<Harness />);
    await open();
    const dialog = screen.getByRole('dialog', { name: 'Rename trip' });
    expect(dialog).toHaveAccessibleDescription('Only you see it.');
    expect(showModal).toHaveBeenCalledOnce();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
  });

  it('keeps Tab inside, in both directions', async () => {
    render(<Harness />);
    await open();
    const close = screen.getByRole('button', { name: 'Close' });
    const save = screen.getByRole('button', { name: 'Save' });
    await userEvent.tab();
    expect(save).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(save).toHaveFocus();
  });

  it('closes on Escape and hands focus back to where it came from', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await open();
    await userEvent.keyboard('{Escape}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('closes on a press on the backdrop, but not on a drag that ends there', async () => {
    render(<Harness />);
    await open();
    const dialog = screen.getByRole('dialog');
    const field = screen.getByRole('textbox');
    fireEvent.mouseDown(field);
    fireEvent.click(dialog);
    expect(dialog).toBeInTheDocument();

    await userEvent.click(dialog);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('stays open when a file picker inside it is closed without choosing a file', async () => {
    const onChange = vi.fn();
    render(
      <Harness onChange={onChange}>
        <input type="file" aria-label="Booking" />
      </Harness>,
    );
    await open();
    // browsers send this event from the input, and it bubbles
    fireEvent(screen.getByLabelText('Booking'), new Event('cancel', { bubbles: true }));
    expect(onChange).not.toHaveBeenCalled();

    // the dialog's own close request (Android's back gesture) still works
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('cannot be dismissed when dismissable is false', async () => {
    const onChange = vi.fn();
    render(<Harness dismissable={false} onChange={onChange} />);
    await open();
    const dialog = screen.getByRole('dialog');
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(dialog);
    // the Android back gesture arrives as a cancel event
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(onChange).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();
  });

  it('honours initial focus and locks page scroll while open', async () => {
    render(<Harness footer={<Button data-autofocus="">Keep</Button>} />);
    await open();
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    expect(document.documentElement.style.overflow).toBe('hidden');
    await userEvent.keyboard('{Escape}');
    expect(document.documentElement.style.overflow).toBe('');
  });

  it('lets Escape close a menu inside it before closing itself', async () => {
    render(
      <Harness>
        <Menu label="Options" trigger={<Button>More</Button>}>
          <MenuItem>Duplicate</MenuItem>
        </Menu>
      </Harness>,
    );
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Sheet', () => {
  it('is a named modal with a close button', async () => {
    const onOpenChange = vi.fn();
    render(
      <Sheet open onOpenChange={onOpenChange} title="Trip settings">
        <input aria-label="Name" />
      </Sheet>,
    );
    expect(screen.getByRole('dialog', { name: 'Trip settings' })).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
