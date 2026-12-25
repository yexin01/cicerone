import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DateInput } from './DateInput.tsx';
import { Field } from './Field.tsx';
import { Input } from './Input.tsx';
import { Select } from './Select.tsx';
import { Textarea } from './Textarea.tsx';

describe('Field', () => {
  it('wires label, hint and error to the control', () => {
    render(
      <Field label="Trip name" hint="Only you see it." error="Give the trip a name." required>
        <Input />
      </Field>,
    );
    const input = screen.getByRole('textbox', { name: 'Trip name' });
    expect(input).toHaveAccessibleDescription('Only you see it. Give the trip a name.');
    expect(input).toBeInvalid();
    expect(input).toBeRequired();
  });

  it('announces an error that appears later through a live region that already exists', () => {
    const { rerender } = render(
      <Field label="Name">
        <Input />
      </Field>,
    );
    const input = screen.getByRole('textbox');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).not.toHaveAccessibleDescription();
    const live = document.querySelector('[aria-live="polite"]');
    expect(live).toBeEmptyDOMElement();

    rerender(
      <Field label="Name" error="Required">
        <Input />
      </Field>,
    );
    expect(live).toHaveTextContent('Required');
    expect(input).toHaveAccessibleDescription('Required');
  });

  it('also works with Textarea, Select, DateInput and a custom control', () => {
    render(
      <>
        <Field label="Notes">
          <Textarea />
        </Field>
        <Field label="Currency">
          <Select options={[{ value: 'EUR', label: 'Euro' }]} />
        </Field>
        <Field label="Start">
          <DateInput value="" onValueChange={() => undefined} />
        </Field>
        <Field label="Colour" hint="Any.">
          {(control) => <input type="color" {...control} />}
        </Field>
      </>,
    );
    expect(screen.getByRole('textbox', { name: 'Notes' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Currency' })).toBeInTheDocument();
    expect(screen.getByLabelText('Start')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('Colour')).toHaveAccessibleDescription('Any.');
  });

  it('keeps the input, and its focus, when adornments come and go', async () => {
    function Box() {
      const [value, setValue] = useState('');
      return (
        <Input
          aria-label="Search"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          trailing={value ? 'typed' : undefined}
        />
      );
    }
    render(<Box />);
    const input = screen.getByRole('textbox');
    await userEvent.type(input, 'abc');
    expect(input).toHaveFocus();
    expect(input).toHaveValue('abc');
    expect(screen.getByText('typed')).toBeInTheDocument();
  });
});

describe('Select', () => {
  it('reports the chosen value and offers a placeholder', async () => {
    const onValueChange = vi.fn();
    render(
      <Select
        aria-label="Currency"
        placeholder="Pick one"
        options={[
          { value: 'EUR', label: 'Euro' },
          { value: 'USD', label: 'US dollar' },
        ]}
        defaultValue=""
        onValueChange={onValueChange}
      />,
    );
    expect(screen.getByRole('option', { name: 'Pick one' })).toBeDisabled();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Currency' }), 'USD');
    expect(onValueChange).toHaveBeenCalledWith('USD');
  });
});

describe('DateInput', () => {
  it('only reports complete dates and clearing', async () => {
    const onValueChange = vi.fn();
    function Box() {
      const [value, setValue] = useState('2027-04-12');
      return (
        <DateInput
          aria-label="Start date"
          value={value}
          onValueChange={(next) => {
            setValue(next);
            onValueChange(next);
          }}
        />
      );
    }
    render(<Box />);
    const input = screen.getByLabelText('Start date');
    await userEvent.clear(input);
    expect(onValueChange).toHaveBeenLastCalledWith('');
    await userEvent.type(input, '2027-05-01');
    expect(onValueChange.mock.calls).toEqual([[''], ['2027-05-01']]);
    expect(input).toHaveValue('2027-05-01');
  });
});
