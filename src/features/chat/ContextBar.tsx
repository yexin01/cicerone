import { CalendarDays, LocateFixed, MapPin } from 'lucide-react';
import { Chip } from '../../components/ui/index.ts';
import type { ContextView } from './context.ts';

export interface ContextBarProps {
  context: ContextView;
  /** The traveler switched personalisation off, so their profile stays here. */
  profileWithheld: boolean;
  onRemove: (what: 'stop' | 'day' | 'location') => void;
}

/** What the next message will be about, each part removable. */
export function ContextBar({ context, profileWithheld, onRemove }: ContextBarProps) {
  const { stop, dayNumber, location } = context;
  return (
    <div className="flex flex-col gap-1">
      <div role="group" aria-label="Cicerone will consider" className="flex flex-wrap items-center gap-1.5">
        <span aria-hidden="true" className="text-caption text-muted-foreground">
          About
        </span>
        {dayNumber === undefined ? null : (
          <Chip
            icon={<CalendarDays aria-hidden="true" />}
            removeLabel={`Leave out day ${dayNumber}`}
            onRemove={() => onRemove('day')}
          >
            Day {dayNumber}
          </Chip>
        )}
        {stop ? (
          <Chip
            icon={<MapPin aria-hidden="true" />}
            removeLabel={`Leave out ${stop.title}`}
            onRemove={() => onRemove('stop')}
          >
            {stop.title}
          </Chip>
        ) : null}
        {location ? (
          <Chip
            icon={<LocateFixed aria-hidden="true" />}
            removeLabel="Leave out my location"
            onRemove={() => onRemove('location')}
          >
            Where I am
          </Chip>
        ) : null}
        {dayNumber === undefined && !stop && !location ? (
          <span className="text-caption font-semibold">your whole trip</span>
        ) : null}
      </div>
      {profileWithheld ? (
        <p className="text-caption text-muted-foreground">
          Personalisation is off, so your travel profile is not sent.
        </p>
      ) : null}
    </div>
  );
}
