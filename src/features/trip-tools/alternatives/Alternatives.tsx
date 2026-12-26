/**
 * Up to three places that could take a stop's slot: shown as cards and as pins on the map, swapped
 * in with one undo step.
 */

import { Search } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { editWithUndo } from '../../../components/trip/undo.ts';
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ErrorState,
  ExternalLink,
  Input,
  LoadingBlock,
  ToggleChip,
} from '../../../components/ui/index.ts';
import { useTripWorkspace } from '../../../app/trip/workspaceContext.ts';
import { isApiError } from '../../../lib/api/errors.ts';
import { useAlternatives, usePlaceDetails } from '../../../lib/api/queries.ts';
import { useCapabilities } from '../../../lib/config.ts';
import { useOnlineStatus } from '../../../lib/hooks/useOnlineStatus.ts';
import { useProfileStore } from '../../../lib/stores/profile.ts';
import { useTrip } from '../../../lib/stores/trips.ts';
import { useUiStore } from '../../../lib/stores/ui.ts';
import { effectivePreferences } from '../../../lib/trip/itinerary.ts';
import { paidFor } from '../../../lib/trip/labels.ts';
import { findStop, isPriceKnown, type Stop } from '../../../lib/trip/selectors.ts';
import { haversineMeters } from '../../../../shared/engine/geo.ts';
import { checkOpen, describeHoursForDate } from '../../../../shared/engine/hours.ts';
import { timelineStarts } from '../../../../shared/engine/schedule.ts';
import { formatDate, formatTime } from '../../../../shared/engine/time.ts';
import { formatMoney } from '../../../../shared/format.ts';
import type { NewActivity, ProposedChange } from '../../../../shared/ops.ts';
import type { PlaceSummary } from '../../../../shared/schemas.ts';
import { PlaceCard } from '../../places/PlaceCard.tsx';
import { keepTimes } from '../../../lib/trip/keepTimes.ts';

const STEERS = [
  { label: 'Cheaper', hint: 'cheaper' },
  { label: 'Indoors', hint: 'indoors' },
  { label: 'Outdoors', hint: 'outdoors' },
  { label: 'Closer', hint: 'closer' },
  { label: 'More local', hint: 'more local' },
  { label: 'Vegetarian', hint: 'vegetarian', foodOnly: true },
];

interface Option {
  change: ProposedChange;
  activity: NewActivity;
}

/** Only swaps of this stop can be shown as places. */
const optionsOf = (changes: ProposedChange[], activityId: string): Option[] =>
  changes.flatMap((change) => {
    const op = change.ops.find((o) => o.op === 'replace_activity' && o.activityId === activityId);
    return op?.op === 'replace_activity' ? [{ change, activity: op.activity }] : [];
  });

const summaryOf = (activity: NewActivity): PlaceSummary | null =>
  activity.place
    ? {
        provider: activity.place.provider,
        id: activity.place.id,
        name: activity.title,
        ...(activity.location ? { address: activity.location } : {}),
        ...(activity.coordinates ? { location: activity.coordinates } : {}),
      }
    : null;

/** Whether the place is open for the slot it would take, when that can be known. */
function OpenAtTime({ activity, stop, start }: { activity: NewActivity; stop: Stop; start: number }) {
  const { status, placeDetailsUi } = useCapabilities();
  // Where only Google may show Google's details, its hours are not ours to read or repeat.
  const restricted =
    activity.place?.provider === 'google' && !(status === 'ready' && placeDetailsUi === 'api');
  const query = usePlaceDetails(restricted ? null : activity.place, {
    forDate: stop.date,
    name: activity.title,
  });
  if (restricted) return <Badge variant="outline">Check hours in Google Maps</Badge>;
  if (!activity.place || query.isError) return <Badge variant="outline">Hours not checked</Badge>;
  if (!query.data) return <Badge variant="outline">Checking hours</Badge>;
  const hours = query.data.openingHours;
  if (!hours) return <Badge variant="outline">Hours not published</Badge>;
  const length = activity.durationMinutes;
  const { status: open } = checkOpen(hours, stop.date, start, length);
  const when = formatTime(start % 1440);
  return (
    <>
      {open === 'open' ? (
        <Badge tone="success">Open at {when}</Badge>
      ) : open === 'partial' ? (
        <Badge tone="warning">Closes during your visit</Badge>
      ) : open === 'closed' ? (
        <Badge tone="danger">Closed at {when}</Badge>
      ) : (
        <Badge variant="outline">Hours not published</Badge>
      )}
      <span className="text-caption text-muted-foreground">
        {formatDate(stop.date, undefined, { weekday: 'short' })} {describeHoursForDate(hours, stop.date)}
      </span>
    </>
  );
}

function Price({ activity, stop, currency }: { activity: NewActivity; stop: Stop; currency: string }) {
  if (!isPriceKnown(activity)) return <span>No price estimate</span>;
  const price = activity.estimatedCost ?? 0;
  const difference = isPriceKnown(stop.activity) ? price - stop.activity.estimatedCost : 0;
  return (
    <span className="tabular">
      {price === 0 ? 'Free' : `About ${formatMoney(price, currency)}`}
      {Math.abs(difference) >= 0.5
        ? `, ${formatMoney(Math.abs(difference), currency)} ${difference < 0 ? 'less' : 'more'} than now`
        : ''}
    </span>
  );
}

function Suggestion({
  option,
  stop,
  start,
  currency,
  onSwap,
}: {
  option: Option;
  stop: Stop;
  start: number;
  currency: string;
  onSwap: () => void;
}) {
  const { activity, change } = option;
  const place = summaryOf(activity);
  const from = stop.activity.coordinates;
  const distance = from && activity.coordinates ? haversineMeters(from, activity.coordinates) : undefined;
  const link = activity.googleMapsUrl ?? activity.links?.[0]?.url;

  const details = (
    <div className="flex flex-col gap-1.5">
      {change.rationale ? <p className="break-words">{change.rationale}</p> : null}
      <p className="text-caption text-muted-foreground">
        <Price activity={activity} stop={stop} currency={currency} />
        {distance === undefined ? '' : ' · distance in a straight line from the current stop'}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button size="sm" aria-label={`Swap in ${activity.title}`} onClick={onSwap}>
          Swap
        </Button>
        {link ? (
          <ExternalLink href={link} showHost={false}>
            View on a map<span className="sr-only">: {activity.title}</span>
          </ExternalLink>
        ) : null}
      </div>
    </div>
  );

  if (!place) {
    return (
      <li className="flex flex-col gap-2 rounded-lg border border-dashed border-border-strong p-3">
        <p className="flex flex-wrap items-center gap-2 font-semibold break-words">
          {activity.title} <Badge variant="outline">Not verified</Badge>
        </p>
        {details}
      </li>
    );
  }
  return (
    <li>
      <PlaceCard
        place={place}
        compact
        {...(distance === undefined ? {} : { distanceMeters: distance })}
        note={<OpenAtTime activity={activity} stop={stop} start={start} />}
        actions={details}
      />
    </li>
  );
}

export default function Alternatives({
  tripId,
  activityId,
  initialHint,
  onDone,
}: {
  tripId: string;
  activityId: string;
  initialHint?: string | undefined;
  onDone: () => void;
}) {
  const trip = useTrip(tripId);
  const stop = trip ? findStop(trip, activityId) : undefined;
  const { status, canPlan } = useCapabilities();
  const online = useOnlineStatus();
  const workspace = useTripWorkspace();
  const [hint, setHint] = useState(initialHint ?? '');
  const [text, setText] = useState('');
  const query = useAlternatives(canPlan ? { tripId, activityId, ...(hint ? { hint } : {}) } : null);

  const options = useMemo(() => optionsOf(query.data ?? [], activityId), [query.data, activityId]);
  const pins = useMemo(
    () => options.flatMap(({ activity }) => (activity.coordinates ? [summaryOf(activity)] : [])),
    [options],
  );

  useEffect(() => {
    const places = pins.filter((p) => p !== null);
    if (places.length === 0) return;
    useUiStore.getState().setPreviewPlaces({ source: 'alternatives', places });
    return () => useUiStore.getState().clearPreviewPlaces('alternatives');
  }, [pins]);

  if (!trip || !stop) return null;
  const start =
    timelineStarts(trip.days.find((d) => d.dayNumber === stop.dayNumber)!.activities)[stop.index] ?? 12 * 60;

  const explore =
    workspace && status !== 'offline' ? (
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          onDone();
          workspace.openPanel('places');
        }}
      >
        Search for a place yourself
      </Button>
    ) : undefined;

  if (status === 'ready' && !canPlan) {
    return (
      <Callout tone="info" title="Suggestions are not available" action={explore}>
        This server has no language model set up, so it cannot suggest places. You can still search for one
        and add it to your day.
      </Callout>
    );
  }
  if (status === 'offline' && !query.data) {
    return (
      <Callout tone="info">The server cannot be reached. Suggestions appear once you are connected.</Callout>
    );
  }

  const swap = ({ change, activity }: Option) => {
    const preferences = effectivePreferences(trip, useProfileStore.getState().profile.preferences);
    const paid = paidFor([stop.activity], trip.currency);
    const applied = editWithUndo(tripId, keepTimes(trip, change.ops, preferences), {
      label: change.summary,
      title: `Swapped in ${activity.title}`,
      description:
        [
          stop.activity.isLocked ? 'The stop stays locked.' : '',
          paid ? `${paid} for ${stop.activity.title} is no longer counted.` : '',
        ]
          .filter(Boolean)
          .join(' ') || undefined,
    });
    if (applied) onDone();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setHint(text.trim());
  };

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">
        In place of <span className="font-semibold text-foreground">{stop.activity.title}</span>, day{' '}
        {stop.dayNumber} at {stop.activity.time}.
        {stop.activity.isLocked ? ' This stop is locked; a swap keeps it locked.' : ''}
      </p>
      <div role="group" aria-label="Steer the suggestions" className="flex flex-wrap gap-2">
        {STEERS.filter((s) => !s.foodOnly || stop.activity.type === 'food').map((steer) => (
          <ToggleChip
            key={steer.hint}
            selected={hint === steer.hint}
            onSelectedChange={(selected) => {
              setText('');
              setHint(selected ? steer.hint : '');
            }}
          >
            {steer.label}
          </ToggleChip>
        ))}
      </div>
      <form onSubmit={submit} className="flex gap-2">
        <Input
          aria-label="Describe what you want instead"
          placeholder="Or say what you want"
          maxLength={200}
          value={text}
          leading={<Search aria-hidden="true" />}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" variant="outline" disabled={!text.trim()}>
          Suggest
        </Button>
      </form>

      {!online && !query.data ? (
        <Callout tone="info">You are offline. Suggestions need a connection.</Callout>
      ) : query.isPending ? (
        <LoadingBlock label="Looking for alternatives" />
      ) : query.isError && isApiError(query.error) && query.error.code === 'llm_not_configured' ? (
        <Callout tone="info" title="Suggestions are not available" action={explore}>
          This server has no language model set up.
        </Callout>
      ) : query.isError ? (
        <ErrorState compact message={query.error.message} onRetry={() => void query.refetch()} />
      ) : options.length === 0 ? (
        <EmptyState
          compact
          headingLevel={3}
          title="Nothing suitable nearby"
          description={
            hint
              ? 'No confirmed place nearby matches that. Try another wish.'
              : 'No confirmed place nearby fits that time.'
          }
          action={explore}
        />
      ) : (
        <>
          <ul className="flex flex-col gap-3" aria-label="Suggestions">
            {options.map((option) => (
              <Suggestion
                key={option.change.id}
                option={option}
                stop={stop}
                start={start}
                currency={trip.currency}
                onSwap={() => swap(option)}
              />
            ))}
          </ul>
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            New suggestions
          </Button>
        </>
      )}
    </div>
  );
}
