import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button.tsx';
import { Popover } from './Popover.tsx';
import { Tooltip } from './Tooltip.tsx';

describe('Tooltip', () => {
  it('shows on keyboard focus as the trigger description and hides on Escape and blur', async () => {
    render(
      <>
        <Tooltip content="Walking times are estimates">
          <Button>Why</Button>
        </Tooltip>
        <Button>Next</Button>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Why' });
    expect(button).toHaveAccessibleDescription('Walking times are estimates');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    await userEvent.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Walking times are estimates');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(button).toHaveFocus();

    await userEvent.tab({ shift: true });
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab({ shift: true });
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    await userEvent.tab();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows on hover after a moment and keeps the trigger handlers', async () => {
    const onClick = vi.fn();
    render(
      <Tooltip content="Hint">
        <Button onClick={onClick}>Info</Button>
      </Tooltip>,
    );
    await userEvent.hover(screen.getByRole('button'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Hint');
    await userEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});

describe('Popover', () => {
  const setup = () =>
    render(
      <>
        <Popover label="Filters" trigger={<Button>Filter</Button>}>
          {(close) => (
            <>
              <input aria-label="Query" />
              <Button onClick={close}>Done</Button>
            </>
          )}
        </Popover>
        <Button>Outside</Button>
      </>,
    );
  const trigger = () => screen.getByRole('button', { name: 'Filter' });

  it('opens as a named dialog with focus inside, and Escape returns focus', async () => {
    setup();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Query' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('closes from its content, an outside press or tabbing away', async () => {
    setup();
    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole('button', { name: 'Outside' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(trigger());
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('can be controlled', async () => {
    const onOpenChange = vi.fn();
    render(
      <Popover label="Filters" open={false} onOpenChange={onOpenChange} trigger={<Button>Filter</Button>}>
        x
      </Popover>,
    );
    await userEvent.click(trigger());
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
