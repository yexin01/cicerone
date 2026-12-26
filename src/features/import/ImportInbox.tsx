/**
 * The inbox: start from anywhere. Links, notes, screenshots and map files go in; what was found
 * comes back to be checked, and only then is it saved to the trip, added to the plan, or kept for
 * a trip that does not exist yet.
 */

import { FileText, Link2, Map as MapIcon, MapPinned, ScreenShare, Ticket } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import { Button, Callout, cn, toast } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import type { ExtractedPlace, Itinerary, PlaceSummary } from '../../../shared/schemas.ts';
import { ACCEPTED_FILES, attachmentKind } from './attachments.ts';
import { BookingImportDialog } from './BookingImportDialog.tsx';
import { Composer } from './Composer.tsx';
import { detect } from './detect.ts';
import { useInboxStore } from './inbox.ts';
import { JobCard } from './JobCard.tsx';
import { PRE_TRIP, useImportJobs, type ImportJob, type JobContext, type JobSource } from './jobs.ts';
import { coordinatesOf, reviewRows } from './places.ts';
import { SavedForLater } from './SavedForLater.tsx';
import { SavedPlaces } from './SavedPlaces.tsx';

const MAX_FILES = 10;

const contextOf = (trip: Itinerary | undefined): JobContext =>
  trip
    ? {
        ...(trip.destination ? { destinationHint: trip.destination.slice(0, 200) } : {}),
        ...(trip.center ? { near: trip.center } : {}),
      }
    : {};

/** What can be picked from a dropped or chosen set of files, and why the rest cannot. */
function sortFiles(files: readonly File[], booking: boolean): { sources: JobSource[]; rejected: string[] } {
  const sources: JobSource[] = [];
  const rejected: string[] = [];
  for (const file of files.slice(0, MAX_FILES)) {
    switch (attachmentKind(file)) {
      case 'places':
        sources.push({ kind: 'file', file });
        break;
      case 'image':
        sources.push({ kind: 'image', file });
        break;
      case 'pdf':
        rejected.push(
          booking
            ? `${file.name}: a PDF is read as a booking. Use “Add a booking” for it.`
            : `${file.name}: PDFs cannot be read here. Add a screenshot of the page instead.`,
        );
        break;
      case 'kmz':
        rejected.push(
          `${file.name}: KMZ is a zipped map. Export it as KML instead (in Google My Maps, tick “Export as KML”).`,
        );
        break;
      case 'zip':
        rejected.push(
          `${file.name}: unzip it first, then add the files inside. Google Takeout keeps your lists in the folder “Saved”.`,
        );
        break;
      default:
        rejected.push(`${file.name}: not a picture or a map file, so there is nothing to read.`);
    }
  }
  if (files.length > MAX_FILES) rejected.push(`Only the first ${MAX_FILES} files were added.`);
  return { sources, rejected };
}

/** Pins the ticked places of what is being reviewed while the inbox, or the map it opened, shows. */
function usePins(jobs: ImportJob[], trip: Itinerary | undefined) {
  const activePanel = useUiStore((s) => s.activePanel);
  const workspace = useTripWorkspace();
  const [onMap, setOnMap] = useState(false);
  const open = activePanel === 'inbox';
  const followed = onMap && activePanel === null && workspace?.mapVisible === true;
  if (onMap && !followed && !open) setOnMap(false);
  const pinned = Boolean(workspace) && (open || followed);

  const places: PlaceSummary[] = [];
  const unmatched: ExtractedPlace[] = [];
  const seen = new Set<string>();
  for (const job of jobs) {
    if (!job.result) continue;
    for (const { extracted, chosen } of reviewRows(job.result.item, job, trip)) {
      const { place } = extracted;
      const location = coordinatesOf(extracted);
      if (!chosen || !location) continue;
      if (!place) {
        unmatched.push(extracted);
        continue;
      }
      if (seen.has(place.id)) continue;
      seen.add(place.id);
      // a Google place is labelled with the source's own name
      places.push({ ...place, location, ...(place.provider === 'google' ? { name: extracted.name } : {}) });
    }
  }
  const count = places.length + unmatched.length;
  const key = JSON.stringify([
    places.map((place) => [place.id, place.location]),
    unmatched.map((place) => [place.name, place.location]),
  ]);
  const pin = useEffectEvent(() =>
    useUiStore.getState().setPreviewPlaces({ source: 'import', places, unmatched }),
  );
  const some = count > 0;
  useEffect(() => {
    if (!pinned || !some) return;
    pin();
    return () => useUiStore.getState().clearPreviewPlaces('import');
  }, [pinned, some, key]);

  const canShow = some && workspace && (workspace.mode !== 'desktop' || !workspace.mapVisible);
  return {
    count,
    show: canShow
      ? () => {
          setOnMap(true);
          workspace.showMap();
        }
      : undefined,
  };
}

export interface ImportInboxProps {
  /** Without a trip, things are kept on the device until there is one. */
  tripId?: string;
  initialText?: string;
}

export function ImportInbox({ tripId, initialText = '' }: ImportInboxProps) {
  const scope = tripId ?? PRE_TRIP;
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const jobs = useImportJobs(useShallow((state) => state.jobs.filter((job) => job.scope === scope)));
  const kept = useInboxStore((state) => state.items.length);
  const online = useOnlineStatus();
  const { status, canPlan } = useCapabilities();
  const [text, setText] = useState(initialText);
  const [rejected, setRejected] = useState<string[]>([]);
  const [booking, setBooking] = useState(false);
  const [dragging, setDragging] = useState(0);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pins = usePins(jobs, trip);
  const headingLevel = tripId ? 3 : 2;
  const canBook = !readOnly;

  const append = (value: string) => setText((before) => (before.trim() ? `${before}\n${value}` : value));
  const focusText = () => textRef.current?.focus();
  const chooseFiles = () => fileRef.current?.click();

  const addFiles = (files: File[]) => {
    const sorted = sortFiles(files, canBook);
    setRejected(sorted.rejected);
    if (sorted.sources.length > 0) {
      const { added, duplicates } = useImportJobs.getState().add(scope, sorted.sources, contextOf(trip));
      if (added === 0 && duplicates > 0) toast.info('That is already below');
    }
  };

  const read = () => {
    const { inputs, rest } = detect(text);
    if (inputs.length === 0) return;
    const { added, duplicates } = useImportJobs.getState().add(scope, inputs, contextOf(trip));
    setText(rest);
    setRejected([]);
    if (added === 0 && duplicates > 0) toast.info('That is already below');
  };

  // something handed over from the chat: it goes in the box, for the traveler to send
  const draft = useUiStore((s) => (tripId ? s.inboxDraft : null));
  const takeDraft = useEffectEvent((value: string) => {
    useUiStore.getState().setInboxDraft(null);
    append(value);
    focusText();
  });
  useEffect(() => {
    if (draft === null) return;
    // after the panel has moved focus to itself
    const timer = setTimeout(() => takeDraft(draft), 0);
    return () => clearTimeout(timer);
  }, [draft]);

  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  const carriesText = (event: DragEvent) =>
    !(event.target instanceof HTMLTextAreaElement) &&
    ['text/uri-list', 'text/plain'].some((type) => event.dataTransfer.types.includes(type));
  const accepts = (event: DragEvent) => carriesFiles(event) || carriesText(event);

  const latest = jobs.reduce<ImportJob | undefined>(
    (last, job) => ((job.finished ?? 0) > (last?.finished ?? 0) ? job : last),
    undefined,
  );
  const found = latest?.result?.item.places?.length ?? 0;
  const empty = jobs.length === 0 && !trip?.wishlist.length && kept === 0;

  return (
    <div
      // inside the trip's side panel it needs its own padding; on its own page it does not
      className={cn('relative flex flex-col gap-4 text-sm', tripId && 'p-4')}
      onDragEnter={(event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        setDragging((depth) => depth + 1);
      }}
      onDragOver={(event) => {
        if (accepts(event)) event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (accepts(event)) setDragging((depth) => Math.max(0, depth - 1));
      }}
      onDrop={(event) => {
        setDragging(0);
        if (!accepts(event)) return;
        event.preventDefault();
        if (carriesFiles(event)) return addFiles([...event.dataTransfer.files]);
        const value = event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain');
        if (value.trim()) {
          append(value.trim());
          focusText();
        }
      }}
    >
      {dragging > 0 ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-1 z-20 flex items-start justify-center rounded-xl border-2 border-dashed border-primary bg-primary-subtle/90 pt-16 font-semibold"
        >
          Drop to read
        </div>
      ) : null}

      {!online ? (
        <Callout tone="warning" title="You are offline">
          Reading needs a connection. What you type stays here, and saved places are still available.
        </Callout>
      ) : status === 'ready' && !canPlan ? (
        <Callout tone="info" title="No AI model here">
          Google Maps links and map files (KML, GPX, GeoJSON, Takeout) can be read. Notes, screenshots and
          most pages cannot.
        </Callout>
      ) : null}

      <Composer
        value={text}
        onValueChange={setText}
        textRef={textRef}
        onRead={read}
        onFiles={addFiles}
        onAddFiles={chooseFiles}
        onPasteText={focusText}
        {...(canBook ? { onBooking: () => setBooking(true) } : {})}
        online={online}
      />
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        data-testid="import-files"
        accept={ACCEPTED_FILES}
        onChange={(event) => {
          addFiles([...(event.target.files ?? [])]);
          // the same file may be picked again
          event.target.value = '';
        }}
      />

      {rejected.length > 0 ? (
        <Callout tone="warning" live onDismiss={() => setRejected([])}>
          <ul className="flex flex-col gap-1">
            {rejected.map((reason) => (
              <li key={reason} className="break-words">
                {reason}
              </li>
            ))}
          </ul>
        </Callout>
      ) : null}

      <p role="status" className="sr-only">
        {latest ? `${countLabel(found, 'place')} found in ${latest.label}. Check them before saving.` : ''}
      </p>

      {pins.show ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          leadingIcon={<MapPinned aria-hidden="true" className="size-4" />}
          onClick={pins.show}
        >
          Show {countLabel(pins.count, 'place')} on the map
        </Button>
      ) : null}

      {jobs.map((job) => (
        <JobCard
          key={job.id}
          job={job}
          {...(tripId ? { tripId } : {})}
          headingLevel={headingLevel}
          onPasteText={focusText}
          onAddFiles={chooseFiles}
        />
      ))}

      {tripId && trip && trip.wishlist.length > 0 ? (
        <SavedPlaces trip={trip} tripId={tripId} headingLevel={headingLevel} />
      ) : null}
      <SavedForLater {...(tripId && !readOnly ? { tripId } : {})} headingLevel={headingLevel} />

      {empty ? <WhatWorks booking={canBook} /> : null}

      {booking ? (
        <BookingImportDialog {...(tripId ? { tripId } : {})} open onOpenChange={setBooking} />
      ) : null}
    </div>
  );
}

function WhatWorks({ booking }: { booking: boolean }) {
  return (
    <ul className="flex flex-col gap-3 rounded-xl border border-dashed border-border p-4">
      <Kind icon={<Link2 aria-hidden="true" />} title="Links">
        Blog posts, Google Maps places and routes, YouTube, TikTok, Reddit.
      </Kind>
      <Kind icon={<ScreenShare aria-hidden="true" />} title="Screenshots">
        The best way in for Instagram and anything behind a sign-in.
      </Kind>
      <Kind icon={<MapIcon aria-hidden="true" />} title="Map files">
        KML, GPX, GeoJSON, a CSV or a Google Takeout export of saved places.
      </Kind>
      <Kind icon={<FileText aria-hidden="true" />} title="Notes">
        A friend’s message, a list, a few lines you jotted down.
      </Kind>
      {booking ? (
        <Kind icon={<Ticket aria-hidden="true" />} title="Bookings">
          A confirmation or ticket fills in flights and where you stay.
        </Kind>
      ) : null}
    </ul>
  );
}

function Kind({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex shrink-0 text-accent [&_svg]:size-4">{icon}</span>
      <p>
        <span className="font-semibold">{title}. </span>
        <span className="text-muted-foreground">{children}</span>
      </p>
    </li>
  );
}
