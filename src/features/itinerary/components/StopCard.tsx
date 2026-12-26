import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Clock,
  Lock,
  LockOpen,
  Pencil,
  Search,
  Star,
  Ticket,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import {
  memo,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  type FocusEvent,
  type MouseEvent,
} from 'react';
import { Badge, Button, ExternalLink, IconButton, cn, dayColor } from '../../../components/ui/index.ts';
import { usePlaceDetails } from '../../../lib/api/queries.ts';
import { useCapabilities } from '../../../lib/config.ts';
import { useMoment } from '../../../lib/hooks/useMoment.ts';
import { useProfileStore } from '../../../lib/stores/profile.ts';
import { useTripsStore } from '../../../lib/stores/trips.ts';
import { useUiStore } from '../../../lib/stores/ui.ts';
import { effectivePreferences } from '../../../lib/trip/itinerary.ts';
import { formatDuration, formatMoney } from '../../../../shared/format.ts';
import { activitySearchUrl, isSafeHttpUrl, restaurantSearchUrl } from '../../../../shared/links.ts';
import type { Activity, ActivityWarning, DayPlan, Itinerary } from '../../../../shared/schemas.ts';
import { useTimeline, type EditField } from '../context.ts';
import { DraggingContext } from '../dnd/kit.ts';
import { clockRange, daySpans } from '../model/clock.ts';
import { stopDragId } from '../model/drag.ts';
import { isAnchored } from '../model/edits.ts';
import { claimsAPlace } from '../model/lookups.ts';
import type { Mark } from '../model/preview.ts';
import { cardFix, rankWarnings, type CardFix } from '../model/warnings.ts';
import { StopDetails } from './StopDetails.tsx';
import { StopEditor } from './StopEditor.tsx';
import { StopMenu } from './StopMenu.tsx';
import { TYPES } from './typeInfo.ts';
import { VerificationBadge } from './VerificationBadge.tsx';
import { WarningNotice } from './WarningNotice.tsx';

export interface StopCardProps {
  activity: Activity;
  day: DayPlan;
  index: number;
  currency: string;
  /** When the trip's places were last checked, in words. */
  checked: string | null;
  editing: EditField | null;
  marks?: Mark[] | undefined;
  /** The day is in the past, seen from the destination. */
  over?: boolean;
  /** A stop a suggestion would remove, listed for comparison. */
  ghost?: boolean;
}

const INTERACTIVE = 'a, button, input, select, textarea, label, summary, form, [role="menu"]';

function costText(activity: Activity, currency: string): string | null {
  if (activity.actualCost !== undefined) return `${formatMoney(activity.actualCost, currency)} paid`;
  const partly = activity.priceDetail?.category === 'partial_free' ? ', partly free' : '';
  if (activity.estimatedCost > 0) return `${formatMoney(activity.estimatedCost, currency)} est.${partly}`;
  return activity.priceDetail?.category === 'free' ? 'Free' : null;
}

/** Ticket and booking pages the data offers; failing that, a search built here and labelled as one. */
function BookingLinks({ activity, getTrip }: { activity: Activity; getTrip: () => Itinerary }) {
  const offered = (activity.links ?? []).filter(
    (l) => ['official', 'tickets', 'reservation'].includes(l.kind) && isSafeHttpUrl(l.url),
  );
  const destination = getTrip().destination;
  const search =
    activity.type === 'food'
      ? restaurantSearchUrl({ name: activity.title, destination })
      : activitySearchUrl({ query: activity.title, destination });
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption">
      <span className="inline-flex items-center gap-1.5 font-semibold">
        <Ticket aria-hidden="true" className="size-4 text-accent" />
        Book ahead
      </span>
      {offered.length > 0 ? (
        offered.map((link) => (
          <ExternalLink key={link.url} href={link.url}>
            {link.label}
          </ExternalLink>
        ))
      ) : (
        <ExternalLink href={search.url}>
          {activity.type === 'food' ? 'Search for a reservation' : 'Search for tickets'}
        </ExternalLink>
      )}
    </p>
  );
}

export const StopCard = memo(function StopCard({
  activity,
  day,
  index,
  currency,
  checked,
  editing,
  marks,
  over = false,
  ghost = false,
}: StopCardProps) {
  const env = useTimeline();
  const { actions, editable, kit, getTrip } = env;
  const { id, title } = activity;
  const selected = useUiStore((s) => s.selectedActivityId === id);
  const hovered = useUiStore((s) => s.hoveredActivityId === id);
  const dragging = useContext(DraggingContext) === stopDragId(id);
  const anchored = isAnchored(activity);
  const span = daySpans(day.activities)[index];
  const range = span ? clockRange(span) : null;
  const type = TYPES[activity.type];
  const TypeIcon = type.icon;
  const color = dayColor(day.dayNumber);
  const titleId = `stop-${id}-title`;
  const changes = editable && !ghost;
  const unverified = activity.verification !== 'verified' && activity.verification !== 'ambiguous';

  // Nothing about a day that is over can be put right any more.
  const warnings = over ? [] : rankWarnings(activity.warnings);
  const top = warnings[0];

  useEffect(
    () => () => {
      const ui = useUiStore.getState();
      if (ui.hoveredActivityId === id) ui.hover(null);
    },
    [id],
  );

  // Pressing the card itself (not one of its controls) shows the stop on the map.
  const onClick = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as Element).closest(INTERACTIVE) || window.getSelection()?.toString()) return;
    useUiStore.getState().focusOnMap(id);
  };
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) useUiStore.getState().hover(null);
  };

  return (
    <article
      aria-labelledby={titleId}
      onClick={onClick}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') useUiStore.getState().hover(id);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') useUiStore.getState().hover(null);
      }}
      onFocus={() => useUiStore.getState().hover(id)}
      onBlur={onBlur}
      data-selected={selected || undefined}
      data-anchored={anchored || undefined}
      className={cn(
        'flex flex-col gap-1.5 rounded-xl border bg-surface p-2.5 shadow-xs sm:p-3 transition-[border-color,box-shadow,opacity]',
        anchored ? 'border-l-4 border-border-strong border-l-foreground/50 bg-muted/40' : 'border-border',
        activity.type === 'blocked' && 'border-dashed',
        hovered && !selected && 'border-primary/50 shadow-sm',
        selected && 'border-primary ring-2 ring-primary',
        dragging && 'opacity-40',
        ghost && 'border-dashed border-danger/50 bg-danger-subtle/50 shadow-none',
        marks && 'border-primary/60',
      )}
    >
      <div className="flex items-center gap-1.5">
        {changes && !anchored ? (
          <kit.Handle
            source={{ kind: 'stop', activityId: id }}
            label={`Drag ${title} to reorder`}
            dayNumber={day.dayNumber}
            index={index}
            focusKey={`handle:${id}`}
          />
        ) : anchored ? (
          <span className="flex h-9 w-7 shrink-0 items-center justify-center text-muted-foreground">
            <Lock aria-hidden="true" className="size-4" />
          </span>
        ) : null}
        {ghost ? null : (
          <span
            aria-hidden="true"
            className="flex size-6 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold"
            style={{ backgroundColor: color.bg, color: color.fg }}
          >
            {index + 1}
          </span>
        )}
        {range ? (
          <TimeRange range={range} title={title} onEdit={changes ? () => env.edit(id, 'time') : undefined} />
        ) : null}
        {ghost ? null : (
          <span className="ml-auto flex shrink-0 items-center">
            {changes ? (
              <IconButton
                label={`Edit ${title}`}
                size="sm"
                aria-expanded={editing !== null}
                data-focus={`edit:${id}`}
                onClick={() => (editing ? env.closeEdit(id) : env.edit(id, 'title'))}
              >
                <Pencil aria-hidden="true" />
              </IconButton>
            ) : null}
            {changes ? <StopMenu activity={activity} index={index} count={day.activities.length} /> : null}
          </span>
        )}
      </div>

      <h3 id={titleId} className="text-base leading-snug font-semibold break-words">
        {ghost ? (
          <span className="line-through decoration-danger/70">{title}</span>
        ) : (
          <button
            type="button"
            data-focus={`title:${id}`}
            className="relative max-w-full rounded-sm text-left break-words hover:underline pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-3"
            onClick={() => actions.details(id)}
          >
            {title}
          </button>
        )}
      </h3>

      {marks?.length || ghost ? (
        <p className="flex flex-wrap gap-1.5">
          {ghost ? <Badge tone="danger">Removed</Badge> : null}
          {marks?.map((mark) => (
            <Badge key={mark.kind} tone={mark.kind === 'added' ? 'success' : 'primary'}>
              {mark.label}
            </Badge>
          ))}
        </p>
      ) : null}

      {editing && changes ? (
        <StopEditor
          activity={activity}
          currency={currency}
          field={editing}
          locked={anchored && activity.type !== 'blocked'}
          onSave={(patch) => {
            if (Object.keys(patch).length === 0 || actions.edit(id, patch)) env.closeEdit(id);
          }}
          onCancel={() => env.closeEdit(id)}
        />
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <TypeIcon aria-hidden="true" className="size-4 shrink-0" />
              {type.label}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatDuration(activity.durationMinutes)}</span>
            <Cost
              activity={activity}
              currency={currency}
              onEdit={changes ? () => env.edit(id, 'cost') : undefined}
            />
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 empty:hidden">
            {activity.location ? (
              <p className="line-clamp-2 min-w-0 text-caption break-words text-muted-foreground">
                {activity.location}
              </p>
            ) : null}
            {ghost ? null : (
              <>
                <VerificationBadge activity={activity} checked={checked} />
                {changes && unverified && claimsAPlace(activity.type) ? (
                  <Button
                    variant="link"
                    size="sm"
                    className="min-h-6"
                    leadingIcon={<Search aria-hidden="true" />}
                    onClick={() => env.open({ kind: 'match', activityId: id })}
                  >
                    Find this place<span className="sr-only">: {title}</span>
                  </Button>
                ) : null}
                {activity.isMandatory ? (
                  <Badge tone="accent" icon={<Star aria-hidden="true" />}>
                    Must-do
                  </Badge>
                ) : null}
                {activity.isLocked ? <Badge icon={<Lock aria-hidden="true" />}>Locked</Badge> : null}
                {activity.timeChosen && !anchored ? (
                  <Badge icon={<Clock aria-hidden="true" />}>Time set</Badge>
                ) : null}
                {activity.type === 'blocked' && !activity.isLocked ? (
                  <Badge icon={<CalendarClock aria-hidden="true" />}>Blocked time</Badge>
                ) : null}
              </>
            )}
          </div>

          {ghost ? null : (
            <>
              {activity.bookingRequired ? <BookingLinks activity={activity} getTrip={getTrip} /> : null}
              {top ? <StopWarning activity={activity} day={day} warning={top} fixable={changes} /> : null}
              <StopDetails
                activity={activity}
                otherWarnings={warnings.slice(1)}
                getTrip={getTrip}
                actions={
                  changes ? (
                    <StopToolbar activity={activity} index={index} count={day.activities.length} />
                  ) : null
                }
              />
            </>
          )}
        </>
      )}
    </article>
  );
});

/**
 * The most serious warning, with its one-tap fix. Memoised on its own: working out a fix tries it
 * on the trip first, which hovering over a card must not repeat.
 */
const StopWarning = memo(function StopWarning({
  activity,
  day,
  warning,
  fixable,
}: {
  activity: Activity;
  day: DayPlan;
  warning: ActivityWarning;
  fixable: boolean;
}) {
  const { tripId, actions, open } = useTimeline();
  const { status, canPlan } = useCapabilities();
  const { id, title } = activity;
  const trip = useTripsStore((s) => s.trips[tripId]!);
  const preferences = useProfileStore((s) => s.profile.preferences);
  const moment = useMoment(trip);
  const wantsHours = fixable && warning.code === 'closed' && activity.place !== undefined;
  const hours = usePlaceDetails(wantsHours ? activity.place : null, { forDate: day.date, name: title }).data
    ?.openingHours;

  // While the configuration is loading nothing is known to be missing.
  const suggest = canPlan || status === 'loading';
  // The way out may lead to another day, so a change anywhere in the plan counts. All the cards on
  // screen then work theirs out again, which must not hold up the change itself.
  const asked = useDeferredValue(
    useMemo(
      () => ({
        activity,
        warning,
        context: {
          trip,
          preferences: effectivePreferences(trip, preferences),
          hours,
          canPlan: suggest,
          moment,
        },
      }),
      [activity, warning, trip, preferences, hours, suggest, moment],
    ),
  );
  const fix = useMemo(
    () => (fixable ? cardFix(asked.activity, asked.warning, asked.context) : undefined),
    [fixable, asked],
  );
  const applyFix = (chosen: CardFix) => {
    // Pressed twice, or just after another change: this one was proven for the plan before it.
    if (asked.context.trip !== trip) return;
    if (chosen.kind === 'apply') actions.fix(id, chosen);
    else open({ kind: 'alternatives', activityId: id, hint: chosen.hint });
  };

  return <WarningNotice warning={warning} fix={fix} onFix={applyFix} />;
});

function TimeRange({
  range,
  title,
  onEdit,
}: {
  range: ReturnType<typeof clockRange>;
  title: string;
  onEdit: (() => void) | undefined;
}) {
  const nextDay = range.startsNextDay || range.endsNextDay;
  const text = (
    <span className="font-mono text-sm font-semibold tabular whitespace-nowrap">
      {range.from}–{range.to}
      {nextDay ? (
        <>
          <sup aria-hidden="true" className="ml-0.5 text-[0.65rem]">
            +1
          </sup>
          <span className="sr-only">{range.startsNextDay ? ' after midnight' : ' ending the next day'}</span>
        </>
      ) : null}
    </span>
  );
  if (!onEdit) return text;
  return (
    <button
      type="button"
      className="relative rounded-md px-1 py-1 hover:bg-muted pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2"
      // the times as printed are part of the name, so that voice control can find the button
      aria-label={`Change time of ${title}: ${range.from}–${range.to}${nextDay ? ' +1, next day' : ''}`}
      onClick={onEdit}
    >
      {text}
    </button>
  );
}

function Cost({
  activity,
  currency,
  onEdit,
}: {
  activity: Activity;
  currency: string;
  onEdit: (() => void) | undefined;
}) {
  const text = costText(activity, currency);
  if (!text) return null;
  return (
    <>
      <span aria-hidden="true">·</span>
      {onEdit ? (
        <button
          type="button"
          className="tabular relative rounded-sm underline decoration-border-strong decoration-dotted underline-offset-4 hover:text-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-3.5"
          aria-label={`Change cost of ${activity.title}: ${text} for everyone`}
          onClick={onEdit}
        >
          {text}
        </button>
      ) : (
        <span className="tabular">
          {text} <span className="sr-only">for everyone</span>
        </span>
      )}
    </>
  );
}

function StopToolbar({ activity, index, count }: { activity: Activity; index: number; count: number }) {
  const { actions } = useTimeline();
  const { id, title } = activity;
  const anchored = isAnchored(activity);
  // It is kept at its time as it is: there is no order to change and nothing to lock.
  const blocked = activity.type === 'blocked';
  // Taste is about places and things to do, not flights or blocked hours.
  const rated = !['logistics', 'transport', 'blocked'].includes(activity.type);
  return (
    <div className="ml-auto flex items-center">
      {blocked ? null : (
        <>
          <IconButton
            label={`Move ${title} up`}
            size="sm"
            data-focus={`up:${id}`}
            disabled={anchored || index === 0}
            onClick={() => actions.step(id, -1)}
          >
            <ArrowUp aria-hidden="true" />
          </IconButton>
          <IconButton
            label={`Move ${title} down`}
            size="sm"
            data-focus={`down:${id}`}
            disabled={anchored || index === count - 1}
            onClick={() => actions.step(id, 1)}
          >
            <ArrowDown aria-hidden="true" />
          </IconButton>
        </>
      )}
      {blocked && !activity.isLocked ? null : (
        <IconButton
          label={activity.isLocked ? `Unlock ${title}` : `Lock ${title}`}
          size="sm"
          data-focus={`lock:${id}`}
          className={cn(activity.isLocked && 'bg-primary-subtle text-primary')}
          onClick={() => actions.toggleLock(id)}
        >
          {activity.isLocked ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}
        </IconButton>
      )}
      {rated ? (
        <>
          <IconButton
            label={`Like ${title}`}
            size="sm"
            aria-pressed={activity.feedback === 'like'}
            className={cn(activity.feedback === 'like' && 'bg-success-subtle text-success')}
            onClick={() => actions.feedback(id, 'like')}
          >
            <ThumbsUp aria-hidden="true" />
          </IconButton>
          <IconButton
            label={`Dislike ${title}`}
            size="sm"
            aria-pressed={activity.feedback === 'dislike'}
            className={cn(activity.feedback === 'dislike' && 'bg-danger-subtle text-danger')}
            onClick={() => actions.feedback(id, 'dislike')}
          >
            <ThumbsDown aria-hidden="true" />
          </IconButton>
        </>
      ) : null}
      <IconButton
        label={`Remove ${title}`}
        size="sm"
        className="text-muted-foreground hover:bg-danger-subtle hover:text-danger"
        onClick={(event) => {
          // The next stop's button slides into this spot, so a double click would remove two.
          if (event.detail <= 1) actions.remove(id);
        }}
      >
        <Trash2 aria-hidden="true" />
      </IconButton>
    </div>
  );
}
