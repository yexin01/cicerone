import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PlaceSummary } from '../../../shared/schemas.ts';
import { Badge, Button, IconButton, Menu, MenuItem, toast } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip, useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import { PlaceCard } from '../places/index.ts';
import { activityFor, addToDay, dayFor, dayWith } from './places.ts';

const FIRST = 3;

export interface PlaceResultsProps {
  tripId: string;
  places: PlaceSummary[];
  /** The day the conversation is about. */
  dayInView: number | undefined;
  /** What was searched, when it was one search. */
  searched: string | undefined;
}

/** Place cards in the conversation, pinned on the map, each with a way into the plan. */
export function PlaceResults({ tripId, places, dayInView, searched }: PlaceResultsProps) {
  const trip = useTrip(tripId);
  // In Google's EEA mode a card is named by what was searched, not by Google.
  const ownName = useCapabilities().placeDetailsUi === 'google_ui_kit';
  const [all, setAll] = useState(false);
  const cards = useRef(new Map<string, HTMLLIElement>());
  const [added, setAdded] = useState<string | null>(null);

  // The button that was pressed gives way to "In your plan": the card keeps the keyboard.
  useEffect(() => {
    if (added) cards.current.get(added)?.focus({ preventScroll: true });
  }, [added]);

  const pin = (activeId?: string) =>
    useUiStore.getState().setPreviewPlaces({ source: 'chat', places, ...(activeId ? { activeId } : {}) });

  const add = (place: PlaceSummary, dayNumber: number) => {
    const current = useTripsStore.getState().trips[tripId];
    if (!current) return;
    const activity = activityFor(place, { ownName, ...(searched ? { searched } : {}) });
    const label = `Add "${activity.title}" to day ${dayNumber}`;
    const result = editTrip(tripId, [addToDay(current, dayNumber, activity)], { label });
    if (!result || result.applied === 0) {
      toast.error(result?.errors[0]?.message ?? 'This place could not be added.');
      return;
    }
    setAdded(place.id);
    toast.success(`Added to day ${dayNumber}`, {
      action: {
        label: 'Undo',
        onClick: () => {
          // Only while it is still the last step: never take back something else.
          const store = useTripsStore.getState();
          if (store.lastUndoLabel(tripId) === label) store.undo(tripId);
        },
      },
    });
  };

  const shown = all ? places : places.slice(0, FIRST);
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label="Places found" className="flex flex-col gap-2">
        {shown.map((place) => {
          const planned = trip ? dayWith(trip, place) : undefined;
          const target = trip ? dayFor(trip, place, dayInView) : undefined;
          return (
            <li
              key={`${place.provider}:${place.id}`}
              ref={(element) => {
                if (element) cards.current.set(place.id, element);
                else cards.current.delete(place.id);
              }}
              tabIndex={-1}
              className="rounded-xl"
              onPointerEnter={() => pin(place.id)}
              onFocus={() => pin(place.id)}
            >
              <PlaceCard
                place={place}
                compact
                actions={
                  <>
                    {planned !== undefined ? (
                      <Badge tone="success">In your plan, day {planned}</Badge>
                    ) : target !== undefined ? (
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          aria-label={`Add to day ${target}: ${place.name}`}
                          onClick={() => add(place, target)}
                        >
                          Add to day {target}
                        </Button>
                        {trip && trip.days.length > 1 ? (
                          <Menu
                            label={`Choose a day for ${place.name}`}
                            trigger={
                              <IconButton
                                label={`Choose another day for ${place.name}`}
                                size="sm"
                                variant="outline"
                                tooltip={false}
                              >
                                <ChevronDown aria-hidden="true" />
                              </IconButton>
                            }
                          >
                            {trip.days.map((day) => (
                              <MenuItem key={day.dayNumber} onSelect={() => add(place, day.dayNumber)}>
                                Day {day.dayNumber}
                              </MenuItem>
                            ))}
                          </Menu>
                        ) : null}
                      </div>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Details for ${place.name}`}
                      onClick={() =>
                        useUiStore.getState().openDetails({
                          place: { provider: place.provider, id: place.id },
                          name: place.name,
                        })
                      }
                    >
                      Details
                    </Button>
                  </>
                }
              />
            </li>
          );
        })}
      </ul>
      {places.length > FIRST ? (
        <Button size="sm" variant="ghost" className="w-fit" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${places.length - FIRST} more`}
        </Button>
      ) : null}
    </div>
  );
}
