// Walking-skeleton version: the profile workstream (U4) replaces this file and keeps the props.
import { Button, Card } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';

/** Things Cicerone noticed, waiting for a yes or no. Renders nothing when there are none. */
export function MemorySuggestions({ tripId }: { tripId?: string }) {
  const suggestions = useProfileStore((s) => s.suggestions);
  if (suggestions.length === 0) return null;
  const headingId = `memory-suggestions-${tripId ?? 'profile'}`;
  return (
    <Card as="section" aria-labelledby={headingId} className="flex flex-col gap-2 p-3 text-sm">
      <h3 id={headingId} className="text-subheading">
        Remember this?
      </h3>
      <ul className="flex flex-col gap-3">
        {suggestions.map((memory) => (
          <li key={memory.id} className="flex flex-col gap-1.5">
            <p>{memory.text}</p>
            <div className="flex gap-2">
              <Button
                size="sm"
                aria-label={`Remember: ${memory.text}`}
                onClick={() => useProfileStore.getState().acceptSuggestion(memory.id)}
              >
                Remember
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Not now: ${memory.text}`}
                onClick={() => useProfileStore.getState().rejectSuggestion(memory.id)}
              >
                Not now
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
