/**
 * What likes, saves and removals add up to, as bars from -1 (rather not) to 1 (love it). The sign
 * and the side of the centre carry the direction; colour only repeats it.
 */

import { RotateCcw } from 'lucide-react';
import { useRef, useState } from 'react';
import { isDistinctive } from '../../../shared/personalization.ts';
import { Button, IconButton, cn, toast } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { restoreProfileData } from '../onboarding/index.ts';
import { saveProfile } from './autosave.ts';
import { ProfileSection } from './ProfileSection.tsx';

/** The planner is told about scores at least this strong. */
const TOLD = 0.3;
const SHOWN = 10;

const name = (key: string) => key.replace(/[-_]+/g, ' ');
/** Cut, not rounded: a score shown as 0.3 really is one the planner hears about. */
const signed = (score: number) => {
  const size = Math.floor(Math.round(Math.abs(score) * 1000) / 100) / 10;
  return `${size === 0 ? '' : score > 0 ? '+' : '−'}${size.toFixed(1)}`;
};

/** Name, bar, score, reset. */
const COLUMNS =
  // on narrow screens the bar keeps room for both of its end labels, and long names are cut
  'grid grid-cols-[minmax(0,1fr)_minmax(7rem,1.4fr)_2.25rem_2.25rem] gap-x-1.5 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_2.75rem_2.5rem] sm:gap-x-3';

/** Forgets the given scores, with the way back. */
function reset(keys: string[], message: string) {
  const store = useProfileStore.getState();
  store.syncFromStorage();
  const { affinities } = useProfileStore.getState().profile;
  const removed = Object.fromEntries(Object.entries(affinities).filter(([key]) => keys.includes(key)));
  saveProfile({
    affinities: Object.fromEntries(Object.entries(affinities).filter(([key]) => !keys.includes(key))),
  });
  toast.info(message, {
    action: {
      label: 'Undo',
      onClick: () =>
        restoreProfileData((state) => ({
          profile: { ...state.profile, affinities: { ...state.profile.affinities, ...removed } },
        })),
    },
  });
}

export function TasteSection() {
  const affinities = useProfileStore((s) => s.profile.affinities);
  const [all, setAll] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const entries = Object.entries(affinities)
    .filter(([key]) => isDistinctive(key))
    .sort(([, a], [, b]) => b - a);
  const strongest = new Set(
    [...entries]
      .sort(([, a], [, b]) => Math.abs(b) - Math.abs(a))
      .slice(0, SHOWN)
      .map(([key]) => key),
  );
  const rows = all ? entries : entries.filter(([key]) => strongest.has(key));

  return (
    <ProfileSection
      id="taste"
      title="Taste"
      description="Moves as you like, save, lock and remove stops, while learning is on. The planner hears about scores of 0.3 and beyond."
      actions={
        entries.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<RotateCcw aria-hidden="true" />}
            onClick={() => {
              reset(
                entries.map(([key]) => key),
                'Taste scores reset.',
              );
              box.current?.focus();
            }}
          >
            Reset all
          </Button>
        ) : null
      }
    >
      <div ref={box} tabIndex={-1} className="flex flex-col gap-3 outline-hidden">
        {entries.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border-strong px-4 py-6 text-center text-sm text-muted-foreground">
            No scores yet. They appear as you react to stops in your plans.
          </p>
        ) : (
          <>
            <div
              aria-hidden="true"
              className={cn(COLUMNS, 'text-caption whitespace-nowrap text-muted-foreground')}
            >
              <span className="col-start-2 flex justify-between gap-2">
                <span>Rather not</span>
                <span>Love it</span>
              </span>
            </div>
            <ul className="flex flex-col">
              {rows.map(([key, score]) => (
                <li key={key} className={cn(COLUMNS, 'min-h-11 items-center text-sm')}>
                  <span
                    className={cn('truncate capitalize', Math.abs(score) < TOLD && 'text-muted-foreground')}
                  >
                    {name(key)}
                  </span>
                  <span
                    aria-hidden="true"
                    className="relative h-2.5"
                    title={`${name(key)}: ${signed(score)}`}
                  >
                    <span className="absolute inset-x-0 top-1/2 h-px bg-border" />
                    <span className="absolute -inset-y-1 left-1/2 w-px bg-border-strong" />
                    <span
                      className={cn(
                        'absolute inset-y-0',
                        score >= 0
                          ? 'left-1/2 ml-px rounded-r-sm bg-primary dark:bg-primary/80'
                          : 'right-1/2 mr-px rounded-l-sm bg-accent dark:bg-accent/80',
                      )}
                      style={{ width: `${Math.min(1, Math.abs(score)) * 50}%` }}
                    />
                  </span>
                  <span className="tabular text-right text-muted-foreground">{signed(score)}</span>
                  <IconButton
                    label={`Reset ${name(key)}`}
                    size="sm"
                    onClick={() => {
                      reset([key], `Forgot your score for ${name(key)}.`);
                      box.current?.focus();
                    }}
                  >
                    <RotateCcw aria-hidden="true" />
                  </IconButton>
                </li>
              ))}
            </ul>
            {entries.length > SHOWN ? (
              <Button variant="link" size="sm" className="self-start" onClick={() => setAll(!all)}>
                {all ? 'Show the strongest only' : `Show all ${entries.length}`}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </ProfileSection>
  );
}
