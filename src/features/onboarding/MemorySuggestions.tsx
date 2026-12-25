/**
 * What Cicerone picked up, waiting for a yes. Nothing reaches the profile from here without one.
 *
 * On the profile page it is the full list. On a trip page (`tripId`) it is one quiet line about what
 * watching the traveler turned up, which opens the same list in place. Never a modal.
 */

import { CircleCheck, Sparkles, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { MemoryItem } from '../../../shared/profile.ts';
import { Button, IconButton, Input, cn, toast } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { KIND_LABELS } from './memoryText.ts';
import { forgetMemory, restoreProfileData } from './restore.ts';
import { patchState, useOnboardingState } from './state.ts';

export function MemorySuggestions({ tripId }: { tripId?: string }) {
  return tripId === undefined ? <PendingList /> : <TripNudge />;
}

function usePending() {
  const suggestions = useProfileStore((s) => s.suggestions);
  const memories = useProfileStore((s) => s.profile.memories);
  const contradicted = useProfileStore((s) => s.contradicted);
  return {
    suggestions,
    memories,
    /** Memories that recent choices argue against. */
    outdated: memories.filter((m) => contradicted.includes(m.id)),
  };
}

/** Turning a suggestion down, with the way back. */
function dismiss(suggestion: MemoryItem) {
  const before = new Set(useProfileStore.getState().rejected);
  useProfileStore.getState().rejectSuggestion(suggestion.id);
  const added = new Set(useProfileStore.getState().rejected.filter((key) => !before.has(key)));
  toast.info('Dismissed. Cicerone won’t suggest it again.', {
    action: {
      label: 'Undo',
      onClick: () =>
        restoreProfileData((state) => ({
          rejected: state.rejected.filter((key) => !added.has(key)),
          suggestions: [suggestion, ...state.suggestions.filter((s) => s.id !== suggestion.id)],
        })),
    },
  });
}

function keep(memory: MemoryItem) {
  const { suggestions, contradicted, setSuggestions } = useProfileStore.getState();
  setSuggestions(
    suggestions,
    contradicted.filter((id) => id !== memory.id),
  );
}

interface ItemsProps {
  suggestions: MemoryItem[];
  outdated: MemoryItem[];
  memories: MemoryItem[];
  onAnswered: () => void;
}

function Items({ suggestions, outdated, memories, onAnswered }: ItemsProps) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  /** The suggestion whose "Edit" gets the keyboard back after cancelling. */
  const returnToRef = useRef<string | undefined>(undefined);
  const cancel = () => {
    returnToRef.current = editing?.id;
    setEditing(null);
  };

  const remember = (suggestion: MemoryItem, text = suggestion.text) => {
    const store = useProfileStore.getState();
    store.acceptSuggestion(suggestion.id);
    if (!useProfileStore.getState().profile.memories.some((m) => m.id === suggestion.id)) {
      toast.error('Your profile is full. Delete a memory to make room.');
      return;
    }
    if (text !== suggestion.text) store.updateMemory(suggestion.id, { text });
    setEditing(null);
    onAnswered();
  };

  const submit = (event: FormEvent, suggestion: MemoryItem) => {
    event.preventDefault();
    const text = editing?.text.trim();
    if (text) remember(suggestion, text);
  };

  return (
    <ul className="flex flex-col divide-y divide-border">
      {suggestions.map((suggestion) => {
        const replaces = memories.find((m) => m.id === suggestion.id);
        return (
          <li key={suggestion.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
            {editing?.id === suggestion.id ? (
              <form
                className="flex flex-col gap-2"
                onSubmit={(event) => submit(event, suggestion)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') cancel();
                }}
              >
                <Input
                  autoFocus
                  aria-label="What to remember"
                  maxLength={300}
                  value={editing.text}
                  onChange={(event) => setEditing({ id: suggestion.id, text: event.target.value })}
                />
                <div className="flex gap-2">
                  <Button size="sm" type="submit" disabled={!editing.text.trim()}>
                    Save
                  </Button>
                  <Button size="sm" variant="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <div className="flex flex-col gap-0.5">
                  <p className="font-medium break-words">{suggestion.text}</p>
                  <p className="text-caption break-words text-muted-foreground">
                    {KIND_LABELS[suggestion.kind]}
                    {suggestion.evidence ? ` · ${suggestion.evidence}` : null}
                  </p>
                  {replaces ? (
                    <p className="text-caption break-words text-muted-foreground">
                      Replaces: “{replaces.text}”
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    aria-label={`${replaces ? 'Update' : 'Remember'}: ${suggestion.text}`}
                    onClick={() => remember(suggestion)}
                  >
                    {replaces ? 'Update' : 'Remember'}
                  </Button>
                  <Button
                    ref={(button) => {
                      if (!button || returnToRef.current !== suggestion.id) return;
                      returnToRef.current = undefined;
                      button.focus();
                    }}
                    size="sm"
                    variant="outline"
                    aria-label={`Edit before saving: ${suggestion.text}`}
                    onClick={() => setEditing({ id: suggestion.id, text: suggestion.text })}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Dismiss: ${suggestion.text}`}
                    onClick={() => {
                      dismiss(suggestion);
                      onAnswered();
                    }}
                  >
                    Dismiss
                  </Button>
                </div>
              </>
            )}
          </li>
        );
      })}
      {outdated.map((memory) => (
        <li key={memory.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
          <div className="flex flex-col gap-0.5">
            <p className="text-caption font-semibold text-warning">Is this still true?</p>
            <p className="font-medium break-words">{memory.text}</p>
            <p className="text-caption text-muted-foreground">Your recent choices point the other way.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              aria-label={`Remove memory: ${memory.text}`}
              onClick={() => {
                forgetMemory(memory);
                onAnswered();
              }}
            >
              Remove it
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Keep memory: ${memory.text}`}
              onClick={() => {
                keep(memory);
                onAnswered();
              }}
            >
              Keep it
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Panel({
  items,
  action,
  className,
  takeFocus = false,
}: {
  items: Omit<ItemsProps, 'onAnswered'>;
  action?: ReactNode;
  className?: string;
  /** Opened by the traveler: the button that did it is gone, so the panel gets the keyboard. */
  takeFocus?: boolean;
}) {
  const heading = useId();
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (takeFocus) box.current?.focus();
  }, [takeFocus]);
  const waiting = items.suggestions.length + items.outdated.length;
  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-labelledby={heading}
      className={cn('flex flex-col gap-3 rounded-xl border border-border bg-accent-subtle p-4', className)}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={heading} className="text-subheading">
            {waiting > 0 ? 'Waiting for your OK' : 'All caught up'}
          </h2>
          <p className="text-caption text-muted-foreground">
            {waiting > 0
              ? 'Cicerone noticed these. Nothing is remembered unless you say so.'
              : 'You can change any of it on your profile.'}
          </p>
        </div>
        {action}
      </div>
      {waiting > 0 ? (
        // the button just used is gone: keep the keyboard here
        <Items {...items} onAnswered={() => box.current?.focus()} />
      ) : (
        <p className="flex items-center gap-2 text-sm" role="status">
          <CircleCheck aria-hidden="true" className="size-4 text-success" />
          Nothing else is waiting.
        </p>
      )}
    </section>
  );
}

function PendingList() {
  const { suggestions, outdated, memories } = usePending();
  const waiting = suggestions.length + outdated.length;
  // stays after the last answer, so that the keyboard is not dropped
  const [seen, setSeen] = useState(waiting > 0);
  if (waiting > 0 && !seen) setSeen(true);
  if (waiting === 0 && !seen) return null;
  return <Panel items={{ suggestions, outdated, memories }} />;
}

/** Sits above the plan, lined up with its cards. */
const PLACE = 'mx-3 mt-3 sm:mx-4 sm:mt-4';

function TripNudge() {
  const { suggestions, outdated, memories } = usePending();
  const noticed = useOnboardingState((s) => s.noticed);
  const dismissed = useOnboardingState((s) => s.nudgeDismissed);
  const [open, setOpen] = useState(false);

  const learned = suggestions.filter((s) => noticed?.includes(s.id));
  const ids = [...learned, ...outdated].map((item) => item.id);
  const fresh = ids.some((id) => !dismissed?.includes(id));
  const sentence = `Cicerone noticed ${ids.length === 1 ? 'something' : `${ids.length} things`} about how you travel`;

  const hide = () => {
    setOpen(false);
    patchState({ nudgeDismissed: [...new Set([...(dismissed ?? []), ...ids])].slice(-60) });
  };

  return (
    <>
      <p role="status" className="sr-only">
        {!open && fresh ? sentence : ''}
      </p>
      {open ? (
        <Panel
          takeFocus
          className={PLACE}
          items={{ suggestions: learned, outdated, memories }}
          action={
            <IconButton label="Close" size="sm" onClick={hide}>
              <X aria-hidden="true" />
            </IconButton>
          }
        />
      ) : fresh ? (
        <div
          data-print="hide"
          className={cn(
            PLACE,
            'flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 rounded-xl border border-border bg-accent-subtle py-2 pr-2 pl-3.5',
          )}
        >
          <Sparkles aria-hidden="true" className="size-4 shrink-0 text-accent" />
          <p className="min-w-0 flex-1 text-sm font-medium" aria-hidden="true">
            {sentence}
          </p>
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            Review
          </Button>
          <IconButton label="Dismiss this note" size="sm" onClick={hide}>
            <X aria-hidden="true" />
          </IconButton>
        </div>
      ) : null}
    </>
  );
}
