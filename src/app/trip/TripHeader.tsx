import {
  Check,
  Info,
  LoaderCircle,
  Pencil,
  Redo2,
  Share2,
  Shield,
  ShieldAlert,
  Sun,
  Undo2,
  Wallet,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { dismissUndoToast } from '../../components/trip/undo.ts';
import { Badge } from '../../components/ui/Badge.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { cn } from '../../components/ui/cn.ts';
import { DialogUnavailable } from '../../components/ui/DialogUnavailable.tsx';
import { IconButton } from '../../components/ui/IconButton.tsx';
import { Input } from '../../components/ui/Input.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { onDemand } from '../../components/ui/onDemand.tsx';
import { toast } from '../../components/ui/toast.ts';
import { ShareDialog, ExportMenu } from '../../features/share/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import {
  useTrip,
  useTripBudget,
  useTripHistory,
  useTripsStore,
  useTripWarnings,
} from '../../lib/stores/trips.ts';
import { useHydrationStore, type HydrationStatus } from '../../lib/trip/hydrate.ts';
import { countLabel, formatTripDates, tripName, warningCounts } from '../../lib/trip/labels.ts';
import { useLegSyncStore } from '../../lib/trip/legSync.ts';
import { isTripHappeningToday, placesOf } from '../../lib/trip/selectors.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import { formatMoney } from '../../../shared/format.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { useTripWorkspace } from './workspaceContext.ts';

// The file, not the feature's index, which would bring the whole planner along.
const TripDetailsDialog = onDemand(
  () => import('../../features/planner/TripDetailsDialog.tsx').then((m) => m.TripDetailsDialog),
  { Unavailable: DialogUnavailable },
);

const chip =
  'touch-target inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border border-border-strong bg-surface px-3 text-xs font-semibold whitespace-nowrap hover:bg-muted [&_svg]:size-3.5';

function TitleForm({ tripId, initial, onDone }: { tripId: string; initial: string; onDone: () => void }) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);

  const save = (event: FormEvent) => {
    event.preventDefault();
    const title = value.trim();
    if (title && title !== initial) {
      editTrip(tripId, [{ op: 'update_trip', patch: { title: title.slice(0, 120) } }], {
        label: 'Rename trip',
      });
    }
    onDone();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onDone();
  };

  return (
    <form onSubmit={save} className="flex items-center gap-1.5">
      <Input
        ref={input}
        aria-label="Trip title"
        value={value}
        maxLength={120}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button type="submit" size="sm">
        Save
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        Cancel
      </Button>
    </form>
  );
}

/** By a check of this session, or by one whose answers were kept with the trip, as Google's may not be. */
const wasChecked = (trip: Itinerary, hydration: HydrationStatus | undefined): boolean =>
  hydration === 'done' || (trip.verifiedAt !== undefined && !placesOf(trip).sources.includes('Google Maps'));

function HealthChip({ tripId }: { tripId: string }) {
  const workspace = useTripWorkspace();
  const trip = useTrip(tripId);
  const hydration = useHydrationStore((s) => s.byTrip[tripId]?.status);
  const routing = useLegSyncStore((s) => s.byTrip[tripId]?.status);
  const { attention, notes } = warningCounts(useTripWarnings(tripId));

  let text = 'No problems found';
  let icon: ReactNode = <Check aria-hidden="true" className="text-success" />;
  if (hydration === 'checking' || routing === 'syncing') {
    text = hydration === 'checking' ? 'Checking places' : 'Updating travel times';
    icon = <LoaderCircle aria-hidden="true" className="animate-spin" />;
  } else if (hydration === 'error') {
    text = 'Places not checked';
    icon = <ShieldAlert aria-hidden="true" className="text-warning" />;
  } else if (attention > 0) {
    text = `${attention} to review`;
    icon = <ShieldAlert aria-hidden="true" className="text-warning" />;
  } else if (notes > 0) {
    text = countLabel(notes, 'note');
    icon = <Info aria-hidden="true" className="text-info" />;
  } else if (!trip || !wasChecked(trip, hydration)) {
    // Nobody has looked, so this is no good news yet. The Health panel says the same.
    text = 'No problems so far';
    icon = <Shield aria-hidden="true" className="text-muted-foreground" />;
  }

  return (
    <>
      <button type="button" className={chip} onClick={() => workspace?.openPanel('health')}>
        {icon}
        <span className="sr-only">Trip health: </span>
        {text}
      </button>
      {/* Only the verification is announced; edits announce themselves. */}
      <span role="status" className="sr-only">
        {hydration === 'checking'
          ? 'Checking places.'
          : hydration === 'done'
            ? 'Places checked.'
            : hydration === 'error'
              ? 'The places could not be checked.'
              : ''}
      </span>
    </>
  );
}

function BudgetChip({ tripId }: { tripId: string }) {
  const workspace = useTripWorkspace();
  const budget = useTripBudget(tripId);
  const trip = useTrip(tripId);
  if (!budget || !trip) return null;
  const total = formatMoney(budget.total, budget.currency);
  return (
    <button
      type="button"
      className={cn(chip, budget.overBudget && 'border-danger text-danger')}
      onClick={() => workspace?.openPanel('budget')}
    >
      <Wallet aria-hidden="true" />
      <span className="sr-only">Budget: </span>
      <span className="tabular">
        {budget.hasBudget ? `${total} of ${formatMoney(trip.totalBudget, budget.currency)}` : total}
      </span>
      {budget.overBudget ? <span className="sr-only">, over budget</span> : null}
    </button>
  );
}

export function TripHeader({ tripId, readOnly }: { tripId: string; readOnly: boolean }) {
  const trip = useTrip(tripId);
  const history = useTripHistory(tripId);
  const workspace = useTripWorkspace();
  const demo = useCapabilities().mode === 'demo';
  const now = useNow();
  const [, navigate] = useLocation();
  const [sharing, setSharing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showingDetails, setShowingDetails] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  if (!trip) return null;
  const name = tripName(trip);
  const phone = workspace?.mode === 'phone';
  const facts = [formatTripDates(trip), countLabel(trip.travelers ?? 1, 'traveler')]
    .filter(Boolean)
    .join(' · ');

  const step = (direction: 'undo' | 'redo') => {
    const label = useTripsStore.getState()[direction](tripId);
    if (!label) return;
    dismissUndoToast(tripId);
    toast.info(`${direction === 'undo' ? 'Undone' : 'Redone'}: ${label}`, { id: 'history' });
  };

  const saveCopy = () => {
    const id = useTripsStore.getState().adoptTrip(tripId);
    if (!id) return;
    toast.success('Saved to My trips');
    navigate(`/trip/${id}`);
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <div className="min-w-0 flex-1 basis-40 md:basis-52">
        {editing ? (
          <>
            <h1 tabIndex={-1} className="sr-only">
              {name}
            </h1>
            <TitleForm tripId={tripId} initial={name} onDone={() => setEditing(false)} />
          </>
        ) : (
          <div className="flex min-w-0 items-center gap-1">
            <h1 tabIndex={-1} className="truncate text-heading">
              {name}
            </h1>
            {readOnly ? (
              <Badge>Read-only</Badge>
            ) : (
              <IconButton ref={editButton} label="Edit title" size="sm" onClick={() => setEditing(true)}>
                <Pencil aria-hidden="true" />
              </IconButton>
            )}
          </div>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 text-caption text-muted-foreground">
          {readOnly ? (
            <p className="truncate">{facts}</p>
          ) : (
            <button
              type="button"
              className="min-h-6 max-w-full truncate rounded-sm text-left underline decoration-dotted underline-offset-3 hover:text-foreground hover:decoration-solid"
              onClick={() => setShowingDetails(true)}
            >
              <span className="sr-only">Trip details: </span>
              {facts}
            </button>
          )}
          {/* a phone shows this screen without the app header, which is where this is said otherwise */}
          {phone && demo ? <p>· Demo mode</p> : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 max-md:order-last max-md:basis-full max-md:pb-1">
        <BudgetChip tripId={tripId} />
        <HealthChip tripId={tripId} />
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {isTripHappeningToday(trip, now) ? (
          <LinkButton
            to={`/trip/${tripId}/today`}
            size="sm"
            variant="secondary"
            leadingIcon={<Sun aria-hidden="true" className="size-4" />}
          >
            Today
          </LinkButton>
        ) : null}
        {readOnly ? (
          <Button size="sm" onClick={saveCopy}>
            Save a copy
          </Button>
        ) : phone ? null : (
          <>
            <IconButton label="Undo" size="sm" disabled={!history.canUndo} onClick={() => step('undo')}>
              <Undo2 aria-hidden="true" />
            </IconButton>
            <IconButton label="Redo" size="sm" disabled={!history.canRedo} onClick={() => step('redo')}>
              <Redo2 aria-hidden="true" />
            </IconButton>
          </>
        )}
        <Button
          size="sm"
          leadingIcon={<Share2 aria-hidden="true" className="size-4" />}
          onClick={() => setSharing(true)}
        >
          <span className="max-sm:sr-only">Share</span>
        </Button>
        <ExportMenu tripId={tripId} />
      </div>
      {sharing ? <ShareDialog tripId={tripId} open onOpenChange={setSharing} /> : null}
      {showingDetails ? <TripDetailsDialog tripId={tripId} onClose={() => setShowingDetails(false)} /> : null}
    </div>
  );
}
