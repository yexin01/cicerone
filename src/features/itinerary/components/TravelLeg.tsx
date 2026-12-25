/** What lies between two stops: how to get there, how long it takes and whether it fits. */

import {
  Bike,
  Bus,
  Car,
  CarTaxiFront,
  ChevronDown,
  Footprints,
  Plus,
  Route,
  type LucideIcon,
} from 'lucide-react';
import { memo } from 'react';
import {
  Button,
  ExternalLink,
  IconButton,
  Menu,
  MenuRadioGroup,
  MenuRadioItem,
  Skeleton,
  cn,
} from '../../../components/ui/index.ts';
import { getSelectedOption } from '../../../../shared/engine/transport.ts';
import { formatDistance, formatDuration, formatMoney } from '../../../../shared/format.ts';
import { activityMapPoint, googleMapsDirectionsUrl } from '../../../../shared/links.ts';
import type { Activity, TransportOption } from '../../../../shared/schemas.ts';
import { useTimeline } from '../context.ts';

const ICONS: Record<TransportOption['mode'], LucideIcon> = {
  walk: Footprints,
  transit: Bus,
  drive: Car,
  taxi: CarTaxiFront,
  bicycle: Bike,
  other: Route,
};

const isEstimate = (option: TransportOption) => option.source === 'estimate' || option.source === 'llm';

export interface TravelLegProps {
  from: Activity;
  to: Activity;
  city: string;
  currency: string;
  /** Travel times are being looked up. */
  pending: boolean;
  /** Free minutes left after travelling, when there is a real gap. */
  free: number | null;
  changes: boolean;
  dayNumber: number;
}

export const TravelLeg = memo(function TravelLeg({
  from,
  to,
  city,
  currency,
  pending,
  free,
  changes,
  dayNumber,
}: TravelLegProps) {
  const { actions, units, open } = useTimeline();
  const option = getSelectedOption(from.leg);
  const options = from.leg?.options ?? [];
  const origin = activityMapPoint(from, city);
  const destination = activityMapPoint(to, city);
  const route =
    origin && destination
      ? googleMapsDirectionsUrl({ origin, destination, ...(option ? { mode: option.mode } : {}) })
      : null;
  const tooFar =
    option?.mode === 'walk' && (to.warnings?.some((w) => w.code === 'far_from_previous') ?? false);

  let chip = null;
  if (option) {
    const Icon = ICONS[option.mode];
    const estimate = isEstimate(option);
    const distance =
      option.distanceMeters === undefined ? null : formatDistance(option.distanceMeters, units);
    const summary = [
      estimate ? `about ${formatDuration(option.durationMinutes)}` : formatDuration(option.durationMinutes),
      distance,
    ]
      .filter(Boolean)
      .join(' · ');
    const look = cn(
      'inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-caption font-medium tabular pointer-coarse:min-h-11',
      estimate ? 'border-dashed border-border-strong' : 'border-border',
      tooFar ? 'border-warning/60 bg-warning-subtle' : 'bg-surface',
    );
    const content = (
      <>
        <Icon aria-hidden="true" className={cn('size-4 shrink-0', tooFar && 'text-warning')} />
        <span className="sr-only">{option.label}, </span>
        <span>{summary}</span>
        {estimate ? <span className="text-muted-foreground">estimate</span> : null}
        {tooFar ? <span className="text-warning">too far to walk</span> : null}
      </>
    );
    chip =
      changes && options.length > 1 ? (
        <Menu
          label={`Travel from ${from.title} to ${to.title}`}
          trigger={
            <button
              type="button"
              data-focus={`travel:${from.id}`}
              className={cn(look, 'hover:bg-muted')}
              aria-label={`Travel from ${from.title} to ${to.title}: ${option.label}, ${summary}${
                estimate ? ', estimate' : ''
              }${tooFar ? ', too far to walk' : ''}. Change how you get there`}
            >
              {content}
              <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
            </button>
          }
        >
          <MenuRadioGroup
            label="How to get there"
            value={option.id}
            onValueChange={(value) => actions.travelBy(from.id, value)}
          >
            {options.map((other) => {
              const OtherIcon = ICONS[other.mode];
              return (
                <MenuRadioItem key={other.id} value={other.id} icon={<OtherIcon aria-hidden="true" />}>
                  <span className="block">{other.label}</span>
                  <span className="block text-caption text-muted-foreground tabular">
                    {[
                      `${isEstimate(other) ? 'about ' : ''}${formatDuration(other.durationMinutes)}`,
                      other.distanceMeters === undefined ? null : formatDistance(other.distanceMeters, units),
                      other.cost === undefined
                        ? null
                        : other.cost === 0
                          ? 'free'
                          : `${formatMoney(other.cost, currency)} est.`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </Menu>
      ) : (
        <span className={look}>{content}</span>
      );
  } else if (pending && origin && destination) {
    chip = (
      <Skeleton className="h-9 w-40 rounded-full pointer-coarse:h-11" aria-label="Loading travel time" />
    );
  } else if (from.leg && options.length === 0 && origin && destination) {
    chip = <span className="text-caption text-muted-foreground">No route found</span>;
  }

  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1 pl-4">
      <span aria-hidden="true" className="h-6 w-0.5 shrink-0 rounded-full bg-border-strong" />
      {chip}
      {route ? (
        <ExternalLink
          href={route.url}
          showHost={false}
          className="inline-flex min-h-9 items-center text-caption font-medium pointer-coarse:min-h-11"
        >
          Directions{' '}
          <span className="sr-only">
            from {from.title} to {to.title}
          </span>
        </ExternalLink>
      ) : null}
      {free === null ? null : (
        <span className="text-caption text-muted-foreground tabular">{formatDuration(free)} free</span>
      )}
      {changes ? (
        <IconButton
          label={`Add a stop after ${from.title}`}
          size="sm"
          className="ml-auto border border-dashed border-border-strong text-muted-foreground"
          onClick={() => open({ kind: 'add', dayNumber, afterId: from.id })}
        >
          <Plus aria-hidden="true" />
        </IconButton>
      ) : null}
    </div>
  );
});

export function AddHere({ dayNumber }: { dayNumber: number }) {
  const { open } = useTimeline();
  return (
    <Button
      variant="outline"
      fullWidth
      className="border-dashed"
      data-focus={`add:${dayNumber}`}
      leadingIcon={<Plus aria-hidden="true" />}
      onClick={() => open({ kind: 'add', dayNumber })}
    >
      Add a stop <span className="sr-only">to day {dayNumber}</span>
    </Button>
  );
}
