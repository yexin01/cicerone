import {
  ArrowDown,
  ArrowUp,
  Ellipsis,
  Lock,
  LockOpen,
  MapPin,
  MessageCircle,
  Replace,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import { Badge, IconButton, Menu, MenuItem, Skeleton, cn } from '../../components/ui/index.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import type { DistanceUnits } from '../../lib/stores/ui.ts';
import { getSelectedOption } from '../../../shared/engine/transport.ts';
import { formatDistance, formatDuration, formatMoney } from '../../../shared/format.ts';
import type { ActivityPatch } from '../../../shared/ops.ts';
import type { Activity } from '../../../shared/schemas.ts';

export interface StopActions {
  move: (activity: Activity, step: -1 | 1) => void;
  moveToDay: (activity: Activity, dayNumber: number) => void;
  remove: (activity: Activity) => void;
  update: (activity: Activity, patch: ActivityPatch, label: string) => void;
  open: (activity: Activity) => void;
  showOnMap: (activity: Activity) => void;
  alternatives: (activity: Activity) => void;
  ask: (activity: Activity) => void;
}

const TYPE_LABELS: Record<Activity['type'], string> = {
  food: 'Food',
  culture: 'Sight',
  nature: 'Outdoors',
  transport: 'Transport',
  leisure: 'Leisure',
  logistics: 'Logistics',
  blocked: 'Blocked time',
  custom: 'Stop',
  shopping: 'Shopping',
  nightlife: 'Nightlife',
};

const WARNING_TONE = { error: 'text-danger', warn: 'text-warning', info: 'text-muted-foreground' } as const;

function cost(activity: Activity, currency: string): string | null {
  if (activity.actualCost !== undefined) return `${formatMoney(activity.actualCost, currency)} paid`;
  if (activity.estimatedCost > 0) return `${formatMoney(activity.estimatedCost, currency)} est.`;
  return activity.priceDetail?.category === 'free' ? 'Free' : null;
}

export function StopCard({
  activity,
  index,
  count,
  currency,
  units,
  editable,
  selected,
  travelPending,
  otherDays,
  actions,
}: {
  activity: Activity;
  index: number;
  count: number;
  currency: string;
  units: DistanceUnits;
  editable: boolean;
  selected: boolean;
  travelPending: boolean;
  otherDays: number[];
  actions: StopActions;
}) {
  const { title } = activity;
  const titleId = `stop-${activity.id}-title`;
  const price = cost(activity, currency);
  const travel = getSelectedOption(activity.leg);
  const last = index === count - 1;
  const toggle = (feedback: 'like' | 'dislike') =>
    actions.update(
      activity,
      { feedback: activity.feedback === feedback ? 'neutral' : feedback },
      activity.feedback === feedback
        ? `Clear rating of ${title}`
        : `${feedback === 'like' ? 'Like' : 'Dislike'} ${title}`,
    );

  return (
    <li aria-labelledby={titleId} data-stop={activity.id} className="flex flex-col gap-2">
      <div
        onPointerEnter={() => useUiStore.getState().hover(activity.id)}
        onPointerLeave={() => useUiStore.getState().hover(null)}
        className={cn(
          'flex flex-col gap-2 rounded-xl border bg-surface p-3',
          selected ? 'border-primary ring-2 ring-ring' : 'border-border',
        )}
      >
        <div className="flex gap-3">
          <p className="tabular w-11 shrink-0 pt-0.5 font-mono text-sm font-bold">{activity.time}</p>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h3 id={titleId} className="text-base font-semibold text-balance break-words">
              <button
                type="button"
                data-focus={`title:${activity.id}`}
                onClick={() => actions.open(activity)}
                className="touch-target rounded-sm text-left underline-offset-4 hover:underline"
              >
                {title}
              </button>
            </h3>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
              <span>{TYPE_LABELS[activity.type]}</span>
              <span className="tabular">{formatDuration(activity.durationMinutes)}</span>
              {price ? <span className="tabular">{price}</span> : null}
              {activity.verification === 'verified' ? <Badge tone="success">Verified</Badge> : null}
              {activity.verification === 'unverified' ? <Badge tone="warning">Unverified</Badge> : null}
              {activity.verification === 'ambiguous' ? <Badge tone="warning">Check the place</Badge> : null}
              {activity.isLocked ? <Badge icon={<Lock aria-hidden="true" />}>Locked</Badge> : null}
            </p>
            {activity.location ? (
              <p className="text-caption break-words text-muted-foreground">{activity.location}</p>
            ) : null}
            {activity.warnings?.length ? (
              <ul
                aria-label={`Warnings for ${title}`}
                className="flex flex-col gap-1 text-caption font-medium"
              >
                {activity.warnings.map((warning) => (
                  <li key={`${warning.code}|${warning.message}`} className={WARNING_TONE[warning.severity]}>
                    {warning.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-0.5">
          {editable ? (
            <>
              <IconButton
                label={`Move ${title} up`}
                data-focus={`up:${activity.id}`}
                disabled={index === 0}
                onClick={() => actions.move(activity, -1)}
              >
                <ArrowUp aria-hidden="true" />
              </IconButton>
              <IconButton
                label={`Move ${title} down`}
                data-focus={`down:${activity.id}`}
                disabled={last}
                onClick={() => actions.move(activity, 1)}
              >
                <ArrowDown aria-hidden="true" />
              </IconButton>
              <IconButton
                label={activity.isLocked ? `Unlock ${title}` : `Lock ${title}`}
                onClick={() =>
                  actions.update(
                    activity,
                    { isLocked: !activity.isLocked },
                    `${activity.isLocked ? 'Unlock' : 'Lock'} ${title}`,
                  )
                }
              >
                {activity.isLocked ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}
              </IconButton>
              <IconButton
                label={`Like ${title}`}
                aria-pressed={activity.feedback === 'like'}
                className={cn(activity.feedback === 'like' && 'bg-primary-subtle text-primary')}
                onClick={() => toggle('like')}
              >
                <ThumbsUp aria-hidden="true" />
              </IconButton>
              <IconButton
                label={`Dislike ${title}`}
                aria-pressed={activity.feedback === 'dislike'}
                className={cn(activity.feedback === 'dislike' && 'bg-primary-subtle text-primary')}
                onClick={() => toggle('dislike')}
              >
                <ThumbsDown aria-hidden="true" />
              </IconButton>
              <IconButton label={`Remove ${title}`} onClick={() => actions.remove(activity)}>
                <Trash2 aria-hidden="true" />
              </IconButton>
            </>
          ) : null}
          <Menu
            label={`More for ${title}`}
            align="end"
            trigger={
              <IconButton label={`More actions for ${title}`} tooltip={false}>
                <Ellipsis aria-hidden="true" />
              </IconButton>
            }
          >
            <MenuItem icon={<MapPin aria-hidden="true" />} onSelect={() => actions.showOnMap(activity)}>
              Show on map
            </MenuItem>
            {editable ? (
              <>
                <MenuItem
                  icon={<Replace aria-hidden="true" />}
                  onSelect={() => actions.alternatives(activity)}
                >
                  Find alternatives
                </MenuItem>
                <MenuItem icon={<MessageCircle aria-hidden="true" />} onSelect={() => actions.ask(activity)}>
                  Ask Cicerone
                </MenuItem>
                {otherDays.map((day) => (
                  <MenuItem key={day} onSelect={() => actions.moveToDay(activity, day)}>
                    Move to day {day}
                  </MenuItem>
                ))}
              </>
            ) : null}
          </Menu>
        </div>
      </div>
      {last ? null : travel ? (
        <p className="pl-14 text-caption text-muted-foreground">
          <span className="sr-only">Then </span>
          <span className="tabular">{formatDuration(travel.durationMinutes)}</span>{' '}
          {travel.label.toLowerCase()}
          {travel.distanceMeters === undefined ? '' : `, ${formatDistance(travel.distanceMeters, units)}`}
          {travel.source === 'estimate' || travel.source === 'llm' ? ' (estimate)' : ''}
        </p>
      ) : travelPending ? (
        <Skeleton className="ml-14 h-4 w-32" aria-label="Working out travel time" />
      ) : null}
    </li>
  );
}
