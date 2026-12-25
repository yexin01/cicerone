import { ToggleChip } from '../../../components/ui/index.ts';
import type { ReactNode } from 'react';

interface Option {
  id: string;
  label: string;
}

/** A set of yes-or-no tags. Values with no matching option (typed into a profile) stay visible. */
export function ChipGroup({
  legend,
  options,
  selected,
  onChange,
  children,
}: {
  legend: string;
  options: readonly Option[];
  selected: readonly string[];
  onChange: (selected: string[]) => void;
  /** Under the chips: a marker or a hint. */
  children?: ReactNode;
}) {
  const extra = selected.filter((id) => !options.some((option) => option.id === id));
  const all = [...options, ...extra.map((id) => ({ id, label: id.replaceAll('_', ' ') }))];
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {all.map((option) => (
          <ToggleChip
            key={option.id}
            selected={selected.includes(option.id)}
            onSelectedChange={(on) =>
              onChange(on ? [...selected, option.id] : selected.filter((id) => id !== option.id))
            }
          >
            {option.label}
          </ToggleChip>
        ))}
      </div>
      {children}
    </fieldset>
  );
}
