import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { Button } from './Button.tsx';
import { IconButton } from './IconButton.tsx';
import { LinkButton } from './LinkButton.tsx';

describe('Button', () => {
  it('is not a submit button unless asked', async () => {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button>Cancel</Button>
        <Button type="submit">Save</Button>
      </form>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('while loading keeps its name and focus but ignores presses and submits', async () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading onClick={onClick}>
          Save trip
        </Button>
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Save trip' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button);
    await userEvent.keyboard('{Enter}');
    expect(onClick).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
  });
});

describe('IconButton', () => {
  it('is named by its label, shown as a tooltip on keyboard focus without repeating it', async () => {
    render(
      <IconButton label="Share trip">
        <svg aria-hidden="true" />
      </IconButton>,
    );
    await userEvent.tab();
    const button = screen.getByRole('button', { name: 'Share trip' });
    expect(button).toHaveFocus();
    expect(button).not.toHaveAccessibleDescription();
    expect(await screen.findByRole('tooltip', { hidden: true })).toHaveTextContent('Share trip');
  });
});

describe('LinkButton', () => {
  it('is a link that navigates in the app', async () => {
    const location = memoryLocation({ path: '/', record: true });
    render(
      <Router hook={location.hook}>
        <LinkButton to="/plan">Plan a trip</LinkButton>
      </Router>,
    );
    const link = screen.getByRole('link', { name: 'Plan a trip' });
    expect(link).toHaveAttribute('href', '/plan');
    await userEvent.click(link);
    expect(location.history.at(-1)).toBe('/plan');
  });
});
