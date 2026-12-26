import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Checkbox } from './Checkbox.tsx';
import { Chip, ToggleChip } from './Chip.tsx';
import { RadioGroup } from './RadioGroup.tsx';
import { SegmentedControl } from './SegmentedControl.tsx';
import { Slider } from './Slider.tsx';
import { Stepper } from './Stepper.tsx';
import { Switch } from './Switch.tsx';

describe('Checkbox and Switch', () => {
  it('toggle from their labels and describe themselves', async () => {
    const onCheckbox = vi.fn();
    const onSwitch = vi.fn();
    render(
      <>
        <Checkbox label="Step-free" description="Avoid stairs." onCheckedChange={onCheckbox} />
        <Switch label="Use miles" onCheckedChange={onSwitch} />
      </>,
    );
    const checkbox = screen.getByRole('checkbox', { name: 'Step-free' });
    expect(checkbox).toHaveAccessibleDescription('Avoid stairs.');
    await userEvent.click(screen.getByText('Step-free'));
    expect(checkbox).toBeChecked();
    expect(onCheckbox).toHaveBeenCalledWith(true);

    const toggle = screen.getByRole('switch', { name: 'Use miles' });
    toggle.focus();
    await userEvent.keyboard(' ');
    expect(toggle).toBeChecked();
    expect(onSwitch).toHaveBeenCalledWith(true);
  });

  it('shows a mixed state', () => {
    render(<Checkbox label="All days" indeterminate />);
    expect(screen.getByRole('checkbox', { name: 'All days' })).toBePartiallyChecked();
  });
});

describe('RadioGroup', () => {
  it('is a named group whose options carry descriptions', async () => {
    const onValueChange = vi.fn();
    render(
      <RadioGroup
        label="Pace"
        defaultValue="relaxed"
        onValueChange={onValueChange}
        options={[
          { value: 'relaxed', label: 'Relaxed', description: '2 stops a day' },
          { value: 'packed', label: 'Packed' },
        ]}
      />,
    );
    const group = screen.getByRole('group', { name: 'Pace' });
    const relaxed = within(group).getByRole('radio', { name: 'Relaxed' });
    expect(relaxed).toBeChecked();
    expect(relaxed).toHaveAccessibleDescription('2 stops a day');
    await userEvent.click(within(group).getByRole('radio', { name: 'Packed' }));
    expect(onValueChange).toHaveBeenCalledWith('packed');
    expect(relaxed).not.toBeChecked();
  });
});

describe('SegmentedControl', () => {
  it('selects with a click and with the arrow keys', async () => {
    function View() {
      const [value, setValue] = useState('list');
      return (
        <SegmentedControl
          label="View"
          value={value}
          onValueChange={setValue}
          options={[
            { value: 'list', label: 'List' },
            { value: 'map', label: 'Map' },
          ]}
        />
      );
    }
    render(<View />);
    const group = screen.getByRole('radiogroup', { name: 'View' });
    await userEvent.click(within(group).getByRole('radio', { name: 'Map' }));
    expect(within(group).getByRole('radio', { name: 'Map' })).toBeChecked();
    await userEvent.keyboard('{ArrowLeft}');
    expect(within(group).getByRole('radio', { name: 'List' })).toBeChecked();
    expect(within(group).getByRole('radio', { name: 'List' })).toHaveFocus();
  });
});

describe('Slider', () => {
  it('is named and reads the formatted value', () => {
    render(
      <Slider
        label="Budget"
        value={1200}
        onValueChange={() => undefined}
        min={200}
        max={3000}
        formatValue={(v) => `${v} euros`}
      />,
    );
    expect(screen.getByRole('slider', { name: 'Budget' })).toHaveAttribute('aria-valuetext', '1200 euros');
    expect(screen.getByRole('status')).toHaveTextContent('1200 euros');
  });
});

describe('Stepper', () => {
  function Travellers({ onChange }: { onChange: (value: number) => void }) {
    const [value, setValue] = useState(2);
    return (
      <Stepper
        label="Travelers"
        value={value}
        min={1}
        max={20}
        onValueChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  it('steps with its buttons and arrow keys within the limits', async () => {
    const onChange = vi.fn();
    render(<Travellers onChange={onChange} />);
    const input = screen.getByRole('spinbutton', { name: 'Travelers' });
    await userEvent.click(screen.getByRole('button', { name: 'Decrease travelers' }));
    expect(input).toHaveValue('1');
    expect(screen.getByRole('button', { name: 'Decrease travelers' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Increase travelers' }));
    input.focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(input).toHaveAttribute('aria-valuenow', '3');
  });

  it('accepts typing and clamps when it is finished', async () => {
    const onChange = vi.fn();
    render(<Travellers onChange={onChange} />);
    const input = screen.getByRole('spinbutton');
    await userEvent.clear(input);
    await userEvent.type(input, '45');
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.tab();
    expect(onChange).toHaveBeenCalledWith(20);
    expect(input).toHaveValue('20');

    await userEvent.clear(input);
    await userEvent.tab();
    expect(input).toHaveValue('20');
  });

  it('steps on from what was just typed', async () => {
    render(<Travellers onChange={vi.fn()} />);
    const input = screen.getByRole('spinbutton');
    await userEvent.clear(input);
    await userEvent.type(input, '6{ArrowUp}');
    expect(input).toHaveValue('7');
  });
});

describe('Chips', () => {
  it('ToggleChip is a pressed button', async () => {
    function Food() {
      const [selected, setSelected] = useState(false);
      return (
        <ToggleChip selected={selected} onSelectedChange={setSelected}>
          Food
        </ToggleChip>
      );
    }
    render(<Food />);
    const chip = screen.getByRole('button', { name: 'Food', pressed: false });
    await userEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
  });

  it('Chip removes through a named button', async () => {
    const onRemove = vi.fn();
    render(
      <Chip onRemove={onRemove} removeLabel="Remove Alex">
        Alex
      </Chip>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Remove Alex' }));
    expect(onRemove).toHaveBeenCalledOnce();
  });
});
