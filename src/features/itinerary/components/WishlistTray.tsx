/** Places saved for this trip, from videos and links or the chat, ready to be put on a day. */

import { Bookmark, CalendarPlus, Check, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { Button, Collapsible, ExternalLink, Menu, MenuItem } from '../../../components/ui/index.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import { isSafeHttpUrl } from '../../../../shared/links.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { useTimeline } from '../context.ts';
import { dayWithIdea, savedIdeas, type SavedIdea } from '../model/wishlist.ts';
import { TYPES } from './typeInfo.ts';

export function WishlistTray({ trip }: { trip: Itinerary }) {
  const [open, setOpen] = useState(false);
  const ideas = savedIdeas(trip.wishlist);
  if (ideas.length === 0 || trip.days.length === 0) return null;
  const waiting = ideas.filter((idea) => dayWithIdea(trip, idea) === null).length;

  return (
    <section aria-label="Saved ideas" className="rounded-xl border border-border bg-surface px-3">
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        headingLevel={2}
        triggerClassName="text-sm"
        title={
          <span className="flex flex-wrap items-center gap-x-2">
            <Bookmark aria-hidden="true" className="size-4 text-accent" />
            Saved ideas ({ideas.length})
            <span className="text-caption font-normal text-muted-foreground">
              {waiting === 0 ? 'all in your plan' : `${waiting} not in your plan yet`}
            </span>
          </span>
        }
      >
        <ul className="flex flex-col divide-y divide-border">
          {ideas.map((idea) => (
            <IdeaRow key={idea.key} idea={idea} trip={trip} />
          ))}
        </ul>
      </Collapsible>
    </section>
  );
}

function IdeaRow({ idea, trip }: { idea: SavedIdea; trip: Itinerary }) {
  const { editable, actions, kit } = useTimeline();
  const planned = dayWithIdea(trip, idea);
  const type = idea.category ? TYPES[idea.category] : null;
  const credit = idea.credit;

  return (
    <li className="flex items-start gap-2 py-2.5">
      {editable ? (
        <kit.Handle source={{ kind: 'idea', key: idea.key }} label={`Drag ${idea.name} to a day`} />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-sm font-semibold break-words">{idea.name}</p>
        <p className="text-caption break-words text-muted-foreground">
          {[type?.label, idea.city].filter(Boolean).join(' · ')}
        </p>
        {idea.note ? <p className="text-caption break-words">{idea.note}</p> : null}
        {credit ? (
          <p className="text-caption break-words text-muted-foreground">
            From{' '}
            {credit.url && isSafeHttpUrl(credit.url) ? (
              <ExternalLink href={credit.url}>{credit.label}</ExternalLink>
            ) : (
              credit.label
            )}
          </p>
        ) : null}
        {planned === null ? null : (
          <p className="flex items-center gap-1 text-caption font-semibold text-success">
            <Check aria-hidden="true" className="size-3.5" />
            In your plan, day {planned}
          </p>
        )}
        {editable && planned === null ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<CalendarPlus aria-hidden="true" />}
              aria-label={`Add ${idea.name} to best day`}
              onClick={() => actions.addIdea(idea)}
            >
              Add to best day
            </Button>
            {trip.days.length > 1 ? (
              <Menu
                label={`Add ${idea.name} to a day`}
                trigger={
                  <Button size="sm" variant="ghost" aria-label={`Choose a day for ${idea.name}`}>
                    Choose day
                    <ChevronDown aria-hidden="true" className="size-4" />
                  </Button>
                }
              >
                {trip.days.map((day) => (
                  <MenuItem key={day.dayNumber} onSelect={() => actions.addIdea(idea, day.dayNumber)}>
                    Day {day.dayNumber}, {formatDate(day.date)}
                    {day.city ? ` · ${day.city}` : ''}
                  </MenuItem>
                ))}
              </Menu>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}
