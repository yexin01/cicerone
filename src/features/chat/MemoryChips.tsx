import { BookmarkCheck } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import type { MemoryItem } from '../../../shared/profile.ts';
import { Button, Input } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';

const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * "Remember this?" for what the agent picked up in a reply. Nothing reaches the profile without a
 * yes, and nothing is offered while personalisation is off.
 */
export function MemoryChips({ items }: { items: MemoryItem[] }) {
  const learning = useProfileStore((s) => s.learningEnabled);
  const suggestions = useProfileStore((s) => s.suggestions);
  const [saved, setSaved] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const box = useRef<HTMLElement>(null);
  const heading = useId();

  // Those still waiting for an answer: answering here or on the profile page is the same.
  const waiting = items.flatMap(
    (item) => suggestions.find((s) => s.id === item.id || sameWords(s.text, item.text)) ?? [],
  );
  if (!learning || (waiting.length === 0 && saved.length === 0)) return null;

  const answered = () => {
    setEditing(null);
    // The buttons just used are gone; keep the keyboard here.
    box.current?.focus();
  };

  const remember = (suggestion: MemoryItem, text = suggestion.text) => {
    const store = useProfileStore.getState();
    store.acceptSuggestion(suggestion.id);
    if (text !== suggestion.text) store.updateMemory(suggestion.id, { text });
    if (useProfileStore.getState().profile.memories.some((m) => m.id === suggestion.id)) {
      setSaved((previous) => [...previous, text]);
    }
    answered();
  };

  const submit = (event: FormEvent, suggestion: MemoryItem) => {
    event.preventDefault();
    const text = editing?.text.trim();
    if (text) remember(suggestion, text);
  };

  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-labelledby={heading}
      className="flex flex-col gap-2.5 rounded-xl border border-border bg-accent-subtle p-3.5 text-sm"
    >
      <h3 id={heading} className="font-semibold">
        {waiting.length > 0 ? 'Remember this?' : 'Saved to your profile'}
      </h3>
      {waiting.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {waiting.map((suggestion) =>
            editing?.id === suggestion.id ? (
              <li key={suggestion.id}>
                <form className="flex flex-col gap-2" onSubmit={(event) => submit(event, suggestion)}>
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
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </div>
                </form>
              </li>
            ) : (
              <li key={suggestion.id} className="flex flex-col gap-1.5">
                <p className="break-words">{suggestion.text}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    aria-label={`Remember: ${suggestion.text}`}
                    onClick={() => remember(suggestion)}
                  >
                    Remember
                  </Button>
                  <Button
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
                    aria-label={`Not now: ${suggestion.text}`}
                    onClick={() => {
                      useProfileStore.getState().rejectSuggestion(suggestion.id);
                      answered();
                    }}
                  >
                    Not now
                  </Button>
                </div>
              </li>
            ),
          )}
        </ul>
      ) : null}
      {saved.map((text) => (
        <p key={text} className="flex items-start gap-2 text-caption">
          <BookmarkCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-success" />
          <span>Remembered: {text}</span>
        </p>
      ))}
      <p className="text-caption text-muted-foreground">
        Saved only if you say so.{' '}
        <Link href="/profile" className="text-primary underline">
          See your profile
        </Link>
      </p>
    </section>
  );
}
