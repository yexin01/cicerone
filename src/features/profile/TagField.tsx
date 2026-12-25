import { useId, useRef, useState, type FormEvent } from 'react';
import { Button, Chip, Input, ToggleChip } from '../../components/ui/index.ts';

/** The planner cuts longer words. */
const MAX_TAG_CHARS = 60;

interface TagFieldProps {
  label: string;
  hint?: string;
  options: ReadonlyArray<{ id: string; label: string }>;
  /** Selected option ids. */
  selected: string[];
  /** Words the traveler added themselves. */
  custom: string[];
  onSelectedChange: (selected: string[]) => void;
  onCustomChange: (custom: string[]) => void;
  /** Accessible name of the "add your own" box. */
  addLabel: string;
  placeholder: string;
  maxLength?: number;
}

const words = (value: string) => value.replaceAll('_', ' ').trim().toLowerCase();

/** Suggested tags to switch on and off, and the traveler's own next to them. */
export function TagField({
  label,
  hint,
  options,
  selected,
  custom,
  onSelectedChange,
  onCustomChange,
  addLabel,
  placeholder,
  maxLength = MAX_TAG_CHARS,
}: TagFieldProps) {
  const [text, setText] = useState('');
  const id = useId();
  const group = useRef<HTMLFieldSetElement>(null);

  const add = (event: FormEvent) => {
    event.preventDefault();
    const tag = text.trim().slice(0, maxLength);
    if (!tag) return;
    const option = options.find((o) => words(o.label) === words(tag) || words(o.id) === words(tag));
    if (option) {
      if (!selected.includes(option.id)) onSelectedChange([...selected, option.id]);
    } else if (!custom.some((existing) => words(existing) === words(tag))) {
      onCustomChange([...custom, tag]);
    }
    setText('');
  };

  return (
    <fieldset
      ref={group}
      tabIndex={-1}
      className="min-w-0 outline-hidden"
      aria-describedby={hint ? `${id}-hint` : undefined}
    >
      <legend className="mb-2 text-sm font-semibold">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <ToggleChip
            key={option.id}
            selected={selected.includes(option.id)}
            onSelectedChange={(on) =>
              onSelectedChange(
                on ? [...selected, option.id] : selected.filter((value) => value !== option.id),
              )
            }
          >
            {option.label}
          </ToggleChip>
        ))}
        {custom.map((tag) => (
          <Chip
            key={tag}
            className="min-h-9 border-primary bg-primary-subtle text-primary pointer-coarse:min-h-11"
            removeLabel={`Remove ${tag.replaceAll('_', ' ')}`}
            onRemove={() => {
              onCustomChange(custom.filter((existing) => existing !== tag));
              group.current?.focus();
            }}
          >
            {tag.replaceAll('_', ' ')}
          </Chip>
        ))}
      </div>
      <form className="mt-2.5 flex max-w-sm gap-2" onSubmit={add}>
        <Input
          aria-label={addLabel}
          placeholder={placeholder}
          maxLength={maxLength}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" variant="outline" aria-label={`Add to ${label.toLowerCase()}`}>
          Add
        </Button>
      </form>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-caption text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </fieldset>
  );
}
