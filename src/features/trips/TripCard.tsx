import { Copy, Ellipsis, History, ListChecks, Navigation, Pencil, Trash2 } from 'lucide-react';
import { Link } from 'wouter';
import { Badge, Card, IconButton, LinkButton, Menu, MenuItem } from '../../components/ui/index.ts';
import type { TripListEntry } from '../../lib/stores/trips.ts';
import { countLabel, formatTripDates, tripName } from '../../lib/trip/labels.ts';
import { editedAt, editedLabel, startsIn, type Phase } from './organize.ts';
import { CoverCredit, TripCover } from './TripCover.tsx';

export interface TripCardProps {
  entry: TripListEntry;
  phase: Phase;
  now: Date;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/** The page about the trip itself: now and next while it runs, a checklist before, a recap after. */
const DAY_PAGE = {
  ongoing: { label: 'Today', named: (name: string) => `Today on ${name}`, icon: Navigation },
  upcoming: { label: 'Get ready', named: (name: string) => `Get ready for ${name}`, icon: ListChecks },
  past: { label: 'Recap', named: (name: string) => `Recap of ${name}`, icon: History },
} satisfies Record<Phase, unknown>;

export function TripCard({ entry, phase, now, onRename, onDuplicate, onDelete }: TripCardProps) {
  const { id, trip } = entry;
  const name = tripName(trip);
  const soon = phase === 'upcoming' ? startsIn(entry, now) : null;
  const edited = editedLabel(editedAt(entry), now);
  const place = trip.destination.trim();
  const dayPage = DAY_PAGE[phase];
  const DayIcon = dayPage.icon;

  return (
    <Card as="li" interactive className="relative flex overflow-hidden sm:flex-col">
      <TripCover
        destination={trip.destination}
        imageUrl={trip.coverImageUrl}
        className="w-20 sm:h-24 sm:w-full"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-4 pr-2">
        <div className="flex items-start gap-1">
          <h3 className="min-w-0 flex-1 text-subheading break-words">
            <Link href={`/trip/${id}`} data-trip-link={id} className="after:absolute after:inset-0">
              {name}
            </Link>
          </h3>
          <Menu
            label={`Actions for ${name}`}
            align="end"
            trigger={
              <IconButton label={`Actions for ${name}`} className="relative z-10 -mt-2.5 -mb-3">
                <Ellipsis aria-hidden="true" />
              </IconButton>
            }
          >
            <MenuItem icon={<Pencil aria-hidden="true" />} onSelect={onRename}>
              Rename
            </MenuItem>
            <MenuItem icon={<Copy aria-hidden="true" />} onSelect={onDuplicate}>
              Duplicate
            </MenuItem>
            <MenuItem icon={<Trash2 aria-hidden="true" />} danger onSelect={onDelete}>
              Delete
            </MenuItem>
          </Menu>
        </div>
        {place && !name.toLowerCase().includes(place.toLowerCase()) ? (
          <p className="text-sm">{place}</p>
        ) : null}
        <p className="text-caption text-muted-foreground">
          {[formatTripDates(trip), countLabel(trip.days.length, 'day')].filter(Boolean).join(' · ')}
        </p>
        {edited ? <p className="text-caption text-muted-foreground">{edited}</p> : null}
        {soon ? (
          <Badge tone="accent" className="mt-1 self-start">
            {soon}
          </Badge>
        ) : null}
        <LinkButton
          to={`/trip/${id}/today`}
          size="sm"
          variant={phase === 'ongoing' ? 'primary' : 'outline'}
          className="relative z-10 mt-2 self-start"
          leadingIcon={<DayIcon aria-hidden="true" className="size-4" />}
          aria-label={dayPage.named(name)}
        >
          {dayPage.label}
        </LinkButton>
        {/* above the link that covers the card, so that it can be followed */}
        <CoverCredit imageUrl={trip.coverImageUrl} className="relative z-10 mt-auto self-start pt-1" />
      </div>
    </Card>
  );
}
