/** The traveler's own checklist, started from the briefing's suggestions. */

import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, Checkbox, Field, IconButton, Input, Progress, toast } from '../../components/ui/index.ts';
import { Section } from './Section.tsx';
import { MAX_ITEM_LENGTH, useBriefEntry, useBriefStore, type PackingItem } from './store.ts';

function RenameForm({ item, onDone }: { item: PackingItem; onDone: (text: string | null) => void }) {
  const [text, setText] = useState(item.text);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onDone(text);
  };
  const cancel = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onDone(null);
  };
  return (
    <form onSubmit={submit} onKeyDown={cancel} className="flex flex-1 items-center gap-2 py-1">
      <Field label={`Rename ${item.text}`} hideLabel className="min-w-0 flex-1">
        <Input
          ref={input}
          value={text}
          maxLength={MAX_ITEM_LENGTH}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <Button type="submit" size="sm">
        Save
      </Button>
      <Button size="sm" variant="ghost" onClick={() => onDone(null)}>
        Cancel
      </Button>
    </form>
  );
}

export function PackingList({ id, tripId, pending }: { id: string; tripId: string; pending: boolean }) {
  const { items } = useBriefEntry(tripId);
  const unsaved = useBriefStore((s) => s.unsaved);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  /** The control to focus once the list has re-rendered, so that the keyboard is never lost. */
  const focusOn = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const add = useRef<HTMLInputElement>(null);
  const packed = items.filter((i) => i.packed).length;

  useEffect(() => {
    const wanted = focusOn.current;
    if (wanted === null) return;
    focusOn.current = null;
    const controls = [...(list.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])];
    (controls.find((control) => control.dataset.focus === wanted) ?? add.current)?.focus();
  });

  const store = useBriefStore.getState;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    store().addItem(tripId, draft);
    setDraft('');
  };
  const remove = (item: PackingItem, index: number) => {
    focusOn.current = `remove-${(items[index + 1] ?? items[index - 1])?.id ?? ''}`;
    store().removeItem(tripId, item.id);
    toast.success(`Removed ${item.text}.`, {
      action: { label: 'Undo', onClick: () => store().restoreItem(tripId, item, index) },
    });
  };

  return (
    <Section
      id={id}
      title="Packing list"
      aside={
        packed > 0 ? (
          <Button variant="ghost" size="sm" onClick={() => store().unpackAll(tripId)}>
            Untick all
          </Button>
        ) : null
      }
    >
      {items.length > 0 ? (
        <Progress label={`${packed} of ${items.length} packed`} value={packed} max={items.length} />
      ) : (
        <p className="text-muted-foreground">
          {pending
            ? 'Suggestions are on their way.'
            : 'Nothing on the list yet. Add what you must not forget.'}
        </p>
      )}
      {unsaved ? (
        <p role="status" className="text-caption text-warning">
          This browser is not saving changes, so the list is lost on reload.
        </p>
      ) : null}
      <ul ref={list} aria-label="Packing list" className="flex flex-col">
        {items.map((item, index) => (
          <li key={item.id} className="flex min-h-11 items-center gap-1">
            {editing === item.id ? (
              <RenameForm
                item={item}
                onDone={(text) => {
                  if (text !== null) store().renameItem(tripId, item.id, text);
                  focusOn.current = `rename-${item.id}`;
                  setEditing(null);
                }}
              />
            ) : (
              <>
                <div className="min-w-0 flex-1 py-1">
                  <Checkbox
                    label={
                      <span className={item.packed ? 'text-muted-foreground line-through' : undefined}>
                        {item.text}
                      </span>
                    }
                    checked={item.packed}
                    onCheckedChange={(value) => store().setPacked(tripId, item.id, value)}
                  />
                </div>
                <IconButton
                  label={`Rename ${item.text}`}
                  size="sm"
                  tooltip={false}
                  data-focus={`rename-${item.id}`}
                  onClick={() => setEditing(item.id)}
                >
                  <Pencil aria-hidden="true" />
                </IconButton>
                <IconButton
                  label={`Remove ${item.text}`}
                  size="sm"
                  tooltip={false}
                  data-focus={`remove-${item.id}`}
                  onClick={() => remove(item, index)}
                >
                  <Trash2 aria-hidden="true" />
                </IconButton>
              </>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={submit} className="flex items-end gap-2">
        <Field label="Add to the packing list" className="min-w-0 flex-1">
          <Input
            ref={add}
            value={draft}
            maxLength={MAX_ITEM_LENGTH}
            onChange={(e) => setDraft(e.target.value)}
          />
        </Field>
        <Button type="submit" variant="outline" leadingIcon={<Plus aria-hidden="true" />}>
          Add
        </Button>
      </form>
    </Section>
  );
}
