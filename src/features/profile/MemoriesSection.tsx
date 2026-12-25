/** Everything remembered, grouped, each with where it came from. All of it editable. */

import { Pencil, Trash2 } from 'lucide-react';
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import type { MemoryItem, MemoryKind } from '../../../shared/profile.ts';
import { Button, Field, IconButton, Input, Select, Textarea, toast } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { KIND_LABELS, KIND_OPTIONS, KIND_ORDER, SOURCE_LABELS, forgetMemory } from '../onboarding/index.ts';
import { ProfileSection } from './ProfileSection.tsx';

const MAX_TEXT = 300;

export function MemoriesSection() {
  const memories = useProfileStore((s) => s.profile.memories);
  const list = useRef<HTMLDivElement>(null);
  /** The memory whose edit button gets the keyboard back when it is next drawn. */
  const returnToRef = useRef<string | undefined>(undefined);

  return (
    <ProfileSection
      id="memories"
      title="Memories"
      description="Short facts Cicerone keeps in mind. Nothing is added here without your OK."
    >
      <div ref={list} tabIndex={-1} className="flex flex-col gap-5 outline-hidden">
        {memories.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border-strong px-4 py-6 text-center text-sm text-muted-foreground">
            Nothing remembered yet. Add something below, or just tell Cicerone in a trip chat.
          </p>
        ) : (
          KIND_ORDER.map((kind) => {
            const group = memories.filter((memory) => memory.kind === kind);
            if (group.length === 0) return null;
            return (
              <div key={kind} className="flex flex-col gap-1">
                <h3 className="eyebrow text-muted-foreground">{KIND_LABELS[kind]}</h3>
                <ul className="divide-y divide-border">
                  {group.map((memory) => (
                    <Memory
                      key={memory.id}
                      memory={memory}
                      returnToRef={returnToRef}
                      // the row is gone: keep the keyboard in the list
                      onForgotten={() => list.current?.focus()}
                    />
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </div>
      <AddMemory />
    </ProfileSection>
  );
}

interface MemoryProps {
  memory: MemoryItem;
  returnToRef: RefObject<string | undefined>;
  onForgotten: () => void;
}

function Memory({ memory, returnToRef, onForgotten }: MemoryProps) {
  const [editing, setEditing] = useState(false);
  // the button is new after editing, also when a new kind moved the row to another group
  const takeFocus = (button: HTMLButtonElement | null) => {
    if (!button || returnToRef.current !== memory.id) return;
    returnToRef.current = undefined;
    button.focus();
  };
  const done = () => {
    returnToRef.current = memory.id;
    setEditing(false);
  };

  if (editing) {
    return (
      <li className="py-3">
        <EditMemory memory={memory} onDone={done} />
      </li>
    );
  }
  return (
    <li className="flex items-start gap-2 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="break-words">{memory.text}</p>
        <p className="text-caption break-words text-muted-foreground">
          {SOURCE_LABELS[memory.source]}
          {memory.evidence ? ` · ${memory.evidence}` : null}
        </p>
      </div>
      <IconButton
        ref={takeFocus}
        label={`Edit: ${memory.text}`}
        tooltip={false}
        onClick={() => setEditing(true)}
      >
        <Pencil aria-hidden="true" />
      </IconButton>
      <IconButton
        label={`Forget: ${memory.text}`}
        tooltip={false}
        onClick={() => {
          forgetMemory(memory);
          onForgotten();
        }}
      >
        <Trash2 aria-hidden="true" />
      </IconButton>
    </li>
  );
}

function EditMemory({ memory, onDone }: { memory: MemoryItem; onDone: () => void }) {
  const [text, setText] = useState(memory.text);
  const [kind, setKind] = useState<MemoryKind>(memory.kind);

  const save = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    if (trimmed !== memory.text || kind !== memory.kind) {
      useProfileStore.getState().updateMemory(memory.id, { text: trimmed, kind });
    }
    onDone();
  };

  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={save}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onDone();
      }}
    >
      <Textarea
        autoFocus
        autoGrow
        rows={2}
        aria-label="Memory"
        maxLength={MAX_TEXT}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="Kind of memory"
          wrapperClassName="w-full sm:w-52"
          options={KIND_OPTIONS}
          value={kind}
          onValueChange={(value) => setKind(value as MemoryKind)}
        />
        <Button type="submit" disabled={!text.trim()}>
          Save
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function AddMemory() {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<MemoryKind>('like');

  const add = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    const store = useProfileStore.getState();
    const before = store.profile.memories.length;
    const memory = store.addMemory({ text: trimmed, kind });
    if (!memory) {
      toast.error('Your profile is full. Delete a memory to make room.');
      return;
    }
    if (useProfileStore.getState().profile.memories.length === before) {
      toast.info('Already remembered.');
    }
    setText('');
  };

  return (
    <form className="flex flex-col gap-2.5 rounded-xl border border-border bg-surface p-4" onSubmit={add}>
      <Field label="Add something to remember">
        <Input
          maxLength={MAX_TEXT}
          placeholder="e.g. Loves a long lunch outdoors"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Select
          aria-label="What kind is it"
          wrapperClassName="w-full sm:w-52"
          options={KIND_OPTIONS}
          value={kind}
          onValueChange={(value) => setKind(value as MemoryKind)}
        />
        <Button type="submit" variant="outline" disabled={!text.trim()}>
          Add memory
        </Button>
      </div>
    </form>
  );
}
