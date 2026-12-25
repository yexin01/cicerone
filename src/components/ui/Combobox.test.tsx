import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Combobox, type ComboboxProps } from './Combobox.tsx';
import { Dialog } from './Dialog.tsx';

const cities = ['Lisbon', 'Ljubljana', 'Lyon'];

function Search({
  onSelect = () => undefined,
  onSubmit = () => undefined,
  ...props
}: Partial<ComboboxProps<string>> & { onSubmit?: () => void }) {
  const [query, setQuery] = useState('');
  const options = query ? cities.filter((c) => c.toLowerCase().startsWith(query.toLowerCase())) : [];
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <Combobox
        aria-label="Destination"
        inputValue={query}
        onInputChange={setQuery}
        options={options}
        getOptionKey={(c) => c}
        getOptionLabel={(c) => c}
        onSelect={onSelect}
        emptyText="No places match"
        footer="Powered by a demo"
        {...props}
      />
    </form>
  );
}

const input = () => screen.getByRole('combobox', { name: 'Destination' });
const options = () => screen.queryAllByRole('option');
const selected = () => options().find((o) => o.getAttribute('aria-selected') === 'true');

describe('Combobox', () => {
  it('has the ARIA 1.2 wiring', async () => {
    render(<Search />);
    expect(input()).toHaveAttribute('aria-expanded', 'false');
    expect(input()).toHaveAttribute('aria-autocomplete', 'list');
    await userEvent.type(input(), 'l');
    expect(input()).toHaveAttribute('aria-expanded', 'true');
    const listbox = screen.getByRole('listbox', { name: 'Suggestions' });
    expect(input()).toHaveAttribute('aria-controls', listbox.id);
    expect(within(listbox).getAllByRole('option')).toHaveLength(3);
    expect(input()).not.toHaveAttribute('aria-activedescendant');
    expect(screen.getByRole('status')).toHaveTextContent('3 suggestions available');
    expect(screen.getByText('Powered by a demo')).toBeInTheDocument();
  });

  it('moves the active descendant with the arrows while focus stays in the input', async () => {
    render(<Search />);
    await userEvent.type(input(), 'l');
    await userEvent.keyboard('{ArrowDown}');
    expect(input()).toHaveAttribute('aria-activedescendant', selected()?.id);
    expect(selected()).toHaveTextContent('Lisbon');
    await userEvent.keyboard('{ArrowUp}');
    expect(selected()).toHaveTextContent('Lyon');
    await userEvent.keyboard('{ArrowDown}');
    expect(selected()).toHaveTextContent('Lisbon');
    expect(input()).toHaveFocus();
  });

  it('chooses with Enter and closes, without submitting the form', async () => {
    const onSelect = vi.fn();
    const onSubmit = vi.fn();
    render(<Search onSelect={onSelect} onSubmit={onSubmit} />);
    await userEvent.type(input(), 'lj');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('Ljubljana');
    expect(input()).toHaveValue('Ljubljana');
    expect(input()).toHaveAttribute('aria-expanded', 'false');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('lets Enter submit when nothing is highlighted', async () => {
    const onSubmit = vi.fn();
    render(<Search onSubmit={onSubmit} />);
    await userEvent.type(input(), 'l{Enter}');
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('chooses with a press, keeping focus (and the phone keyboard) in the input', async () => {
    const onSelect = vi.fn();
    render(<Search onSelect={onSelect} />);
    await userEvent.type(input(), 'l');
    await userEvent.click(screen.getByRole('option', { name: 'Lyon' }));
    expect(onSelect).toHaveBeenCalledWith('Lyon');
    expect(input()).toHaveFocus();
    expect(options()).toHaveLength(0);
  });

  it('closes on Escape, then clears on a second Escape', async () => {
    render(<Search />);
    await userEvent.type(input(), 'l');
    await userEvent.keyboard('{Escape}');
    expect(input()).toHaveAttribute('aria-expanded', 'false');
    expect(input()).toHaveValue('l');
    await userEvent.keyboard('{Escape}');
    expect(input()).toHaveValue('');
  });

  it('only closes its list, not a surrounding dialog, on Escape', async () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange} title="Add a stop">
        <Search />
      </Dialog>,
    );
    await userEvent.type(input(), 'l');
    await userEvent.keyboard('{Escape}{Escape}');
    expect(onOpenChange).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows loading and then results that arrive later', async () => {
    function Async({ load }: { load: (deliver: (found: string[]) => void) => void }) {
      const [query, setQuery] = useState('');
      const [state, setState] = useState<{ loading: boolean; found: string[] }>({
        loading: false,
        found: [],
      });
      return (
        <Combobox
          aria-label="Destination"
          inputValue={query}
          onInputChange={(value) => {
            setQuery(value);
            setState({ loading: true, found: [] });
            load((found) => setState({ loading: false, found }));
          }}
          options={state.found}
          loading={state.loading}
          getOptionKey={(c) => c}
          getOptionLabel={(c) => c}
          onSelect={() => undefined}
          emptyText="No places match"
        />
      );
    }
    let deliver!: (found: string[]) => void;
    render(<Async load={(d) => (deliver = d)} />);
    await userEvent.type(input(), 'p');
    expect(input()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Searching');
    act(() => deliver(['Porto', 'Paris']));
    expect(options().map((o) => o.textContent)).toEqual(['Porto', 'Paris']);
    await userEvent.keyboard('{ArrowDown}');
    expect(selected()).toHaveTextContent('Porto');

    // new results drop the old highlight
    act(() => deliver(['Perugia']));
    expect(input()).not.toHaveAttribute('aria-activedescendant');

    act(() => deliver([]));
    expect(screen.getByRole('status')).toHaveTextContent('No places match');
  });

  it('supports custom rows', async () => {
    render(<Search renderOption={(city, { active }) => <b>{active ? `> ${city}` : city}</b>} />);
    await userEvent.type(input(), 'ly');
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('option')).toHaveTextContent('> Lyon');
  });

  it('closes when focus leaves', async () => {
    render(<Search />);
    await userEvent.type(input(), 'l');
    await userEvent.tab();
    expect(input()).toHaveAttribute('aria-expanded', 'false');
  });
});
