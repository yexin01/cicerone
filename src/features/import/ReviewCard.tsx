/**
 * What was found, before anything is saved: where it came from (and how much of it was really read),
 * the places with what they were matched to, and where the chosen ones should go.
 */

import { CalendarPlus, ChevronDown, X } from 'lucide-react';
import { useState } from 'react';
import {
  Button,
  Callout,
  Card,
  Checkbox,
  cn,
  ExternalLink,
  Field,
  IconButton,
  Menu,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  Select,
  toast,
} from '../../components/ui/index.ts';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import { countLabel, tripName } from '../../lib/trip/labels.ts';
import { useTrip, useTripList, useTripMeta } from '../../lib/stores/trips.ts';
import { centroid } from '../../../shared/engine/geo.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { Itinerary, WishlistItem } from '../../../shared/schemas.ts';
import { addToPlan, keepForLater, saveToTrip } from './actions.ts';
import { useImportJobs, type ImportJob } from './jobs.ts';
import { PlaceRow } from './PlaceRow.tsx';
import { platformNote, readLimit } from './platforms.ts';
import { coordinatesOf, reviewRows, sourceLink, type ReviewRow } from './places.ts';

export interface ReviewCardProps {
  job: ImportJob;
  /** Set inside a trip; without it the traveler chooses where the places go. */
  tripId?: string;
  headingLevel: 2 | 3;
  onPasteText: () => void;
  onAddFiles: () => void;
}

const LATER = 'later';
/** Rows shown at first: a list of saved places can have hundreds. */
const FIRST = 40;
const PREVIEW_ONLY = /only shows a preview/i;

function titleOf(job: ImportJob, item: WishlistItem): string {
  const { source } = job;
  if (source.kind === 'file') return source.file.name;
  if (source.kind === 'image') return 'Your picture';
  if (source.kind === 'text') return item.analysis?.possibleName || job.label;
  return item.source?.title || item.analysis?.possibleName || job.label;
}

/** Said under the title, so that nobody thinks more was read than was. */
function originOf(job: ImportJob, item: WishlistItem): string {
  const { source } = job;
  if (source.kind === 'file') return 'Read from your file';
  if (source.kind === 'image') return `Read from ${source.file.name || 'your picture'}`;
  if (source.kind === 'text') {
    return source.sourceUrl ? 'Read from your words; the link was not opened' : 'Read from your notes';
  }
  const by = [item.source?.siteName, item.source?.author && `by ${item.source.author}`].filter(Boolean);
  return by.length > 0 ? by.join(', ') : 'From your link';
}

function Thumbnail({ src }: { src: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="size-16 shrink-0 rounded-lg border border-border bg-muted object-cover"
    />
  );
}

export function ReviewCard({ job, tripId, headingLevel, onPasteText, onAddFiles }: ReviewCardProps) {
  const inTrip = useTripWorkspace() !== null;
  const { choose, fix, discard } = useImportJobs.getState();
  const [target, setTarget] = useState(LATER);
  const [showAll, setShowAll] = useState(false);
  const trips = useTripList();
  const chosenTrip = tripId ?? (target === LATER ? undefined : target);
  const trip = useTrip(chosenTrip);
  const readOnly = useTripMeta(chosenTrip)?.ephemeral === true;
  const destination = readOnly ? undefined : chosenTrip;

  const result = job.result;
  if (!result) return null;
  const { item } = result;
  const rows = reviewRows(item, job, trip);
  const chosen = rows.filter((row) => row.chosen);
  // what has nothing to do with this trip goes last
  const ordered = [...rows].sort((a, b) => Number(a.far) - Number(b.far));
  const title = titleOf(job, item);
  const Heading = `h${headingLevel}` as const;

  const link = job.source.kind === 'link' ? job.source.url : undefined;
  const previewOnly =
    result.notices.some((notice) => PREVIEW_ONLY.test(notice)) ||
    (link !== undefined && platformNote(link)?.kind === 'login_wall');
  // what a site keeps from being read stays said on the result, not only before sending
  const limit = link === undefined ? undefined : readLimit(link);
  const notices = [
    ...(limit ? [limit] : []),
    ...result.notices.filter((notice) => !PREVIEW_ONLY.test(notice)),
  ];
  const source = sourceLink(item);
  const thumbnail = job.preview ?? item.source?.thumbnailUrl;
  const showThumbnail = thumbnail !== undefined && (thumbnail === job.preview || isSafeHttpUrl(thumbnail));
  const near = trip?.center ?? centroid(rows.flatMap((row) => coordinatesOf(row.extracted) ?? []));

  const dismiss = () => {
    const restore = discard(job.id);
    toast.info('Dismissed without saving', { action: { label: 'Undo', onClick: restore } });
  };

  /** The item holding only what was ticked. */
  const picked = (): WishlistItem => ({
    ...item,
    ...(item.places ? { places: chosen.map((row) => row.extracted) } : {}),
    createdAt: new Date().toISOString(),
  });

  /** Takes the card away once its places are safe; their Undo brings it back. */
  const settle = (act: (onUndo: () => void) => boolean) => {
    let restore: (() => void) | undefined;
    if (act(() => restore?.())) restore = discard(job.id);
  };

  const save = () =>
    settle((onUndo) =>
      destination ? saveToTrip(destination, picked(), { onUndo }) : keepForLater(picked(), { onUndo }),
    );
  const plan = (where: number | 'best') =>
    settle((onUndo) =>
      destination
        ? addToPlan(
            destination,
            chosen.map((row) => row.extracted),
            picked(),
            where,
            { onUndo },
          )
        : false,
    );

  const nothingToChoose = rows.length === 0;
  const canSave = nothingToChoose || chosen.length > 0;
  const noun = nothingToChoose ? ' as a note' : '';

  return (
    <Card as="section" aria-label={`What was found: ${title}`} className="flex flex-col">
      <div className="flex min-w-0 flex-col gap-3 p-4">
        <div className="flex min-w-0 items-start gap-3">
          {showThumbnail ? <Thumbnail src={thumbnail} /> : null}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <Heading className="line-clamp-2 text-subheading break-words">{title}</Heading>
            <p className="text-caption break-words text-muted-foreground">{originOf(job, item)}</p>
            {source ? (
              <p className="text-caption">
                <ExternalLink href={source.url} showHost>
                  Open the source
                </ExternalLink>
              </p>
            ) : null}
          </div>
          <IconButton label="Dismiss" size="sm" onClick={dismiss} className="-mt-1 -mr-1">
            <X aria-hidden="true" />
          </IconButton>
        </div>

        {previewOnly ? (
          <Callout
            tone="warning"
            title="Only the link preview was read"
            action={
              <>
                <Button size="sm" variant="outline" onClick={onPasteText}>
                  Paste the caption
                </Button>
                <Button size="sm" variant="outline" onClick={onAddFiles}>
                  Add a screenshot
                </Button>
              </>
            }
          >
            The post itself is behind a sign-in wall, so places mentioned in it may be missing.
          </Callout>
        ) : null}

        {notices.length > 0 || job.fileNotice ? (
          <ul className="flex flex-col gap-1 text-caption text-muted-foreground">
            {job.fileNotice ? <li>{job.fileNotice}</li> : null}
            {notices.map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
        ) : null}

        {nothingToChoose ? (
          <p className="text-sm">There are no places to choose. You can still keep this as a note.</p>
        ) : (
          <>
            <Selection rows={rows} chosen={chosen} onChoose={(which, on) => choose(job.id, which, on)} />
            {/* what takes focus must not stop behind the pinned actions below */}
            <ul className="flex flex-col divide-y divide-border [&_:is(a,button,input)]:scroll-mb-52">
              {ordered.slice(0, showAll ? undefined : FIRST).map((row) => (
                <PlaceRow
                  key={`${row.row}-${row.extracted.name}`}
                  review={row}
                  {...(near ? { near } : {})}
                  onToggle={() => choose(job.id, [row.row], !row.chosen)}
                  onMatch={(place) => fix(job.id, row.row, place)}
                />
              ))}
            </ul>
            {rows.length > FIRST ? (
              <Button variant="ghost" size="sm" className="self-start" onClick={() => setShowAll(!showAll)}>
                {showAll ? 'Show fewer' : `Show all ${rows.length}`}
              </Button>
            ) : null}
          </>
        )}
      </div>

      {/* on a page of its own the tab bar of a phone covers the bottom edge */}
      <div
        className={cn(
          'sticky z-10 flex flex-col gap-3 rounded-b-xl border-t border-border bg-surface px-4 py-3',
          inTrip ? 'bottom-0' : 'bottom-[calc(var(--toast-offset,0px)+env(safe-area-inset-bottom,0px))]',
        )}
      >
        {!tripId && trips.length > 0 ? (
          <Field label="Save to">
            <Select
              value={target}
              onValueChange={setTarget}
              options={[
                { value: LATER, label: 'Saved for later, on this device' },
                ...trips.map((entry) => ({ value: entry.id, label: tripName(entry.trip) })),
              ]}
            />
          </Field>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 *:grow">
          <Button onClick={save} disabled={!canSave}>
            {destination ? `Save to wishlist${noun}` : `Keep for later${noun}`}
          </Button>
          {destination && trip && !nothingToChoose ? (
            <AddToItinerary trip={trip} disabled={chosen.length === 0} onChoose={plan} />
          ) : null}
        </div>
        {!canSave ? (
          <p className="text-caption text-muted-foreground">
            {rows.every((row) => row.already)
              ? 'Everything here is already in your trip. Tick a place to save it again.'
              : 'Tick at least one place to save.'}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

function Selection({
  rows,
  chosen,
  onChoose,
}: {
  rows: ReviewRow[];
  chosen: ReviewRow[];
  onChoose: (rows: number[], on: boolean) => void;
}) {
  const all = chosen.length === rows.length;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 border-b border-border pb-2">
      <p className="font-semibold">{countLabel(rows.length, 'place')} found</p>
      {rows.length > 1 ? (
        <Checkbox
          label={`All (${chosen.length} of ${rows.length} chosen)`}
          checked={all}
          indeterminate={!all && chosen.length > 0}
          onCheckedChange={() =>
            onChoose(
              rows.map((row) => row.row),
              !all,
            )
          }
          className="items-center text-caption"
        />
      ) : null}
    </div>
  );
}

function AddToItinerary({
  trip,
  disabled,
  onChoose,
}: {
  trip: Itinerary;
  disabled: boolean;
  onChoose: (where: number | 'best') => void;
}) {
  return (
    <Menu
      label="Add to itinerary"
      side="top"
      trigger={
        <Button
          variant="outline"
          disabled={disabled}
          leadingIcon={<CalendarPlus aria-hidden="true" className="size-4" />}
          trailingIcon={<ChevronDown aria-hidden="true" className="size-4" />}
        >
          Add to itinerary
        </Button>
      }
    >
      <MenuItem onSelect={() => onChoose('best')}>Best day for each place</MenuItem>
      <MenuSeparator />
      <MenuLabel>Or all on one day</MenuLabel>
      {trip.days.map((day) => (
        <MenuItem key={day.dayNumber} onSelect={() => onChoose(day.dayNumber)}>
          Day {day.dayNumber}: {formatDate(day.date)}
        </MenuItem>
      ))}
    </Menu>
  );
}
