import { Download, FolderOpen, MapPinned, Plus, Search, Upload } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { Page, PageHeader } from '../../app/layout/Page.tsx';
import {
  Button,
  Callout,
  EmptyState,
  Field,
  Input,
  LinkButton,
  Menu,
  MenuItem,
  Select,
  toast,
} from '../../components/ui/index.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useTripList, useTripsStore, type TripListEntry } from '../../lib/stores/trips.ts';
import { countLabel, tripName } from '../../lib/trip/labels.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import { todayInTimeZone } from '../../../shared/engine/time.ts';
import { backupFileName, buildBackup, MAX_FILE_BYTES, planRestore, readBackup } from './backup.ts';
import { PHASES, phaseOf, search, sortTrips, type Sort } from './organize.ts';
import { RenameDialog } from './RenameDialog.tsx';
import { TripCard } from './TripCard.tsx';

const SORTS: Array<{ value: Sort; label: string }> = [
  { value: 'date', label: 'Trip date' },
  { value: 'edited', label: 'Last edited' },
  { value: 'name', label: 'Name' },
];

/** Where focus goes after the list has changed under it. */
type Refocus = { id: string } | { index: number };

function download(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // some browsers read the address after the click has returned
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function downloadBackup(): void {
  const { trips, order } = useTripsStore.getState();
  const list = order.flatMap((id) => trips[id] ?? []);
  if (list.length === 0) return;
  download(buildBackup(list), backupFileName(todayInTimeZone()));
  toast.success(`Backup of ${countLabel(list.length, 'trip')} downloaded`);
}

export function TripsPage() {
  const trips = useTripList();
  const persistError = useTripsStore((s) => s.persistError);
  const now = useNow();
  const root = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('date');
  const [renaming, setRenaming] = useState<TripListEntry | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refocus, setRefocus] = useState<Refocus | null>(null);

  useLayoutEffect(() => {
    if (!refocus) return;
    const links = [...(root.current?.querySelectorAll<HTMLElement>('[data-trip-link]') ?? [])];
    const next =
      'id' in refocus
        ? links.find((link) => link.dataset.tripLink === refocus.id)
        : links[Math.min(refocus.index, links.length - 1)];
    if (next) next.focus();
    else root.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [refocus]);

  const remove = ({ id, trip }: TripListEntry) => {
    const links = [...(root.current?.querySelectorAll<HTMLElement>('[data-trip-link]') ?? [])];
    const index = links.findIndex((link) => link.dataset.tripLink === id);
    const { restore } = useTripsStore.getState().deleteTrip(id);
    setRefocus({ index });
    toast.success(`Deleted ${tripName(trip)}`, {
      action: {
        label: 'Undo',
        onClick: () => {
          restore();
          setRefocus({ id });
        },
      },
    });
  };

  const duplicate = ({ id, trip }: TripListEntry) => {
    const copy = useTripsStore.getState().duplicateTrip(id);
    if (!copy) return;
    setQuery('');
    setRefocus({ id: copy });
    toast.success(`Duplicated ${tripName(trip)}`);
  };

  const rename = (id: string, title: string) => {
    const result = editTrip(id, [{ op: 'update_trip', patch: { title } }], { label: 'Rename trip' });
    if (!result || result.applied === 0) toast.error('Could not rename that trip');
  };

  const restore = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const chosen = input.files?.[0];
    // so that picking the same file again is a change too
    input.value = '';
    if (!chosen) return;
    setProblem(null);
    if (chosen.size > MAX_FILE_BYTES) return setProblem('That file is too large to be a backup of trips.');
    let text: string;
    try {
      text = await chosen.text();
    } catch {
      return setProblem('That file could not be opened.');
    }
    const read = readBackup(text);
    if (!read.ok) return setProblem(read.problem);

    const store = useTripsStore.getState();
    const { add, duplicates } = planRestore(read.trips, Object.values(store.trips));
    const added = add.length > 0 ? store.importTrips(add) : { imported: [], skipped: 0 };
    const already = duplicates + added.skipped;
    const notes = [
      already > 0 ? `${countLabel(already, 'trip')} already here` : '',
      read.unreadable > 0 ? `${countLabel(read.unreadable, 'entry', 'entries')} could not be read` : '',
    ]
      .filter(Boolean)
      .join(', ');

    if (added.imported.length > 0) {
      setQuery('');
      toast.success(`Restored ${countLabel(added.imported.length, 'trip')}`, {
        ...(notes ? { description: notes } : {}),
      });
    } else if (read.trips.length === 0) {
      setProblem(
        read.unreadable > 0 ? 'None of the trips in that file could be read.' : 'That file holds no trips.',
      );
    } else {
      toast.info('Nothing new to restore', { ...(notes ? { description: notes } : {}) });
    }
  };

  const openFile = () => file.current?.click();
  const found = search(trips, query);
  const groups = PHASES.map((phase) => ({
    ...phase,
    entries: sortTrips(
      found.filter((entry) => phaseOf(entry, now) === phase.id),
      sort,
      phase.id,
    ),
  })).filter((group) => group.entries.length > 0);

  return (
    <Page>
      <div ref={root} className="flex flex-col gap-8">
        <PageHeader
          title="My trips"
          description="Saved in this browser. A backup file keeps a copy, or moves them to another device."
          actions={
            <>
              <LinkButton to="/plan" leadingIcon={<Plus aria-hidden="true" className="size-4" />}>
                New trip
              </LinkButton>
              <Menu
                label="Backup"
                align="end"
                trigger={
                  <Button
                    variant="outline"
                    leadingIcon={<FolderOpen aria-hidden="true" className="size-4" />}
                  >
                    Backup
                  </Button>
                }
              >
                <MenuItem
                  icon={<Download aria-hidden="true" />}
                  disabled={trips.length === 0}
                  onSelect={downloadBackup}
                >
                  Download a backup
                </MenuItem>
                <MenuItem icon={<Upload aria-hidden="true" />} onSelect={openFile}>
                  Restore from a file
                </MenuItem>
              </Menu>
            </>
          }
        />
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          aria-label="Backup file"
          tabIndex={-1}
          className="sr-only"
          onChange={(event) => void restore(event)}
        />

        {problem ? (
          <Callout
            tone="danger"
            live
            title="Nothing was restored"
            onDismiss={() => {
              setProblem(null);
              root.current?.querySelector<HTMLElement>('h1')?.focus();
            }}
          >
            {problem}
          </Callout>
        ) : null}
        {persistError && trips.length > 0 ? (
          <Callout
            tone="warning"
            title="These trips are not safely saved"
            action={
              <Button size="sm" variant="outline" onClick={downloadBackup}>
                Download a backup now
              </Button>
            }
          >
            {persistError.message}
          </Callout>
        ) : null}

        {trips.length === 0 ? (
          <EmptyState
            icon={<MapPinned />}
            title="No trips yet"
            description="Plan your first trip and it will be kept here. Coming from another device? Restore a backup."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <LinkButton to="/plan">Plan a trip</LinkButton>
                <Button variant="outline" onClick={openFile}>
                  Restore a backup
                </Button>
              </div>
            }
          />
        ) : (
          <>
            {trips.length > 1 ? (
              <div className="-mb-2 flex flex-wrap items-end gap-3">
                <Field label="Search trips" className="min-w-0 flex-1 basis-40 sm:max-w-sm">
                  <Input
                    type="search"
                    value={query}
                    leading={<Search aria-hidden="true" className="size-4" />}
                    placeholder="Name or destination"
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </Field>
                <Field label="Sort by" className="w-36 sm:w-40">
                  <Select value={sort} onValueChange={(value) => setSort(value as Sort)} options={SORTS} />
                </Field>
              </div>
            ) : null}
            <p role="status" className="sr-only">
              {query.trim() ? `${countLabel(found.length, 'trip')} found` : ''}
            </p>
            {groups.length === 0 ? (
              <EmptyState
                compact
                title="No trips match"
                description={`Nothing is called or goes to "${query.trim()}".`}
                action={
                  <Button
                    variant="outline"
                    onClick={() => {
                      setQuery('');
                      root.current?.querySelector<HTMLElement>('input[type="search"]')?.focus();
                    }}
                  >
                    Show all trips
                  </Button>
                }
              />
            ) : (
              groups.map((group) => (
                <section key={group.id} aria-labelledby={`trips-${group.id}`} className="flex flex-col gap-3">
                  <h2 id={`trips-${group.id}`} className="border-b border-border pb-2">
                    {group.title}
                  </h2>
                  <ul
                    aria-label={`Your trips, ${group.title.toLowerCase()}`}
                    className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
                  >
                    {group.entries.map((entry) => (
                      <TripCard
                        key={entry.id}
                        entry={entry}
                        phase={group.id}
                        now={now}
                        onRename={() => setRenaming(entry)}
                        onDuplicate={() => duplicate(entry)}
                        onDelete={() => remove(entry)}
                      />
                    ))}
                  </ul>
                </section>
              ))
            )}
          </>
        )}
      </div>
      {renaming ? (
        <RenameDialog
          name={tripName(renaming.trip)}
          onClose={() => setRenaming(null)}
          onRename={(title) => rename(renaming.id, title)}
        />
      ) : null}
    </Page>
  );
}
