import { ChevronDown } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { ExternalLink, cn } from '../../../components/ui/index.ts';
import { activityLinks, isSafeHttpUrl } from '../../../../shared/links.ts';
import type { Activity, ActivityLink, ActivityWarning, Itinerary } from '../../../../shared/schemas.ts';
import { WarningNotice } from './WarningNotice.tsx';

export interface StopDetailsProps {
  activity: Activity;
  otherWarnings: ActivityWarning[];
  /** Where the stop is, to build the map and directions links. */
  getTrip: () => Itinerary;
  /** Shares the row with the toggle. */
  actions?: ReactNode;
}

/** The links a stop may carry, plus the ones built here. Only safe http(s) addresses survive. */
function linksOf(activity: Activity, trip: Itinerary): ActivityLink[] {
  const built = activityLinks(activity, trip);
  const stored = (activity.links ?? []).filter((l) => l.kind !== 'maps' && l.kind !== 'directions');
  return [...stored, ...built].filter((l) => isSafeHttpUrl(l.url));
}

/** The reasons, tips, notes, links and sources of a stop, folded away until asked for. */
export function StopDetails({ activity, otherWarnings, getTrip, actions }: StopDetailsProps) {
  const [open, setOpen] = useState(false);
  const id = useId();

  return (
    <div className="flex flex-col gap-2">
      <div className="-mb-1 flex flex-wrap items-center justify-between gap-x-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="inline-flex min-h-9 items-center gap-1 rounded-md text-caption font-semibold text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
        >
          {activity.why ? 'Why this' : 'Details'}
          <span className="sr-only">: {activity.title}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn('size-4 transition-transform', open && 'rotate-180')}
          />
        </button>
        {actions}
      </div>
      <div id={id} hidden={!open}>
        {open ? <Details activity={activity} otherWarnings={otherWarnings} getTrip={getTrip} /> : null}
      </div>
    </div>
  );
}

function Details({ activity, otherWarnings, getTrip }: Omit<StopDetailsProps, 'actions'>) {
  const sources = (activity.sources ?? []).filter((s) => isSafeHttpUrl(s.url));
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3 pb-1 text-sm">
      {activity.why ? (
        <div>
          <p className="eyebrow">Why this fits you</p>
          <p className="break-words">{activity.why}</p>
        </div>
      ) : null}
      {activity.tips?.length ? (
        <div>
          <p className="eyebrow">Tips</p>
          <ul className="flex list-disc flex-col gap-0.5 pl-4">
            {activity.tips.map((tip, i) => (
              <li key={i} className="break-words">
                {tip}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {activity.description ? <p className="break-words">{activity.description}</p> : null}
      {activity.userNotes ? (
        <div>
          <p className="eyebrow">Your notes</p>
          <p className="break-words whitespace-pre-line">{activity.userNotes}</p>
        </div>
      ) : null}
      {otherWarnings.map((warning) => (
        <WarningNotice key={`${warning.code}:${warning.message}`} warning={warning} />
      ))}
      <LinkList links={linksOf(activity, getTrip())} />
      {sources.length > 0 ? (
        <div>
          <p className="eyebrow">Sources</p>
          <ul className="flex flex-col gap-0.5">
            {sources.map((source) => (
              <li key={source.url}>
                <ExternalLink href={source.url}>{source.title || source.domain}</ExternalLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function LinkList({ links }: { links: ActivityLink[] }) {
  if (links.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1">
      {links.map((link) => (
        <li key={`${link.kind}:${link.url}`}>
          <ExternalLink href={link.url}>{link.label}</ExternalLink>
        </li>
      ))}
    </ul>
  );
}
