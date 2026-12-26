/**
 * What one pin is, docked at the foot of the map: the plan's own fields, and for a suggestion the
 * name it came with. Ratings, photos, hours and Google addresses stay in the details panel, so the
 * card is the same on a Google map in strict mode.
 */

import { CalendarPlus, Info, Navigation, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, type ReactNode, type Ref } from 'react';
import {
  Badge,
  Button,
  ExternalLink,
  IconButton,
  buttonClass,
  cn,
  dayColor,
} from '../../components/ui/index.ts';
import type { Itinerary, PlaceRef } from '../../../shared/schemas.ts';
import { isStopPin, type MapPin } from './mapModel.ts';
import { TYPE_LABELS, directionsUrl, placeMapsUrl, verificationLabel } from './placeText.ts';

const actionClass = cn(buttonClass({ variant: 'outline', size: 'sm' }), 'touch-target no-underline');

export interface PinCardProps {
  trip: Itinerary;
  pin: MapPin;
  readOnly: boolean;
  /** On a short map: the name and what can be done, nothing else. */
  brief: boolean;
  /** Set once after a keyboard activation, so the reader lands on the card. */
  takeFocus: boolean;
  onFocusTaken: () => void;
  onClose: () => void;
  onDetails: (pin: MapPin) => void;
  onAdd: (pin: MapPin) => void;
  ref?: Ref<HTMLDivElement>;
}

export function PinCard({
  trip,
  pin,
  readOnly,
  brief,
  takeFocus,
  onFocusTaken,
  onClose,
  onDetails,
  onAdd,
  ref,
}: PinCardProps) {
  const card = useRef<HTMLDivElement>(null);
  const taken = useEffectEvent(onFocusTaken);
  useEffect(() => {
    if (!takeFocus) return;
    card.current?.focus({ preventScroll: true });
    taken();
  }, [takeFocus, pin.key]);

  let eyebrow: string;
  let badges: ReactNode = null;
  let note: string | null = null;
  let actions: ReactNode;
  const external = (href: string | null, label: string, icon?: ReactNode) =>
    href ? (
      <ExternalLink href={href} showHost={false} plain className={actionClass}>
        {icon}
        {label}
      </ExternalLink>
    ) : null;
  const details = (
    <Button
      size="sm"
      className="touch-target"
      leadingIcon={<Info aria-hidden="true" />}
      onClick={() => onDetails(pin)}
    >
      Details
    </Button>
  );
  const add = readOnly ? null : (
    <Button
      size="sm"
      variant="outline"
      className="touch-target"
      leadingIcon={<CalendarPlus aria-hidden="true" />}
      onClick={() => onAdd(pin)}
    >
      Add to day…
    </Button>
  );

  if (isStopPin(pin)) {
    const { activity, dayNumber, number } = pin;
    eyebrow = `Day ${dayNumber} · Stop ${number} · ${activity.time}`;
    const verdict = verificationLabel(activity);
    badges = (
      <>
        <Badge>{TYPE_LABELS[activity.type]}</Badge>
        {verdict ? <Badge tone={verdict.tone}>{verdict.text}</Badge> : null}
      </>
    );
    actions = (
      <>
        {details}
        {external(directionsUrl(activity, trip), 'Directions', <Navigation aria-hidden="true" />)}
      </>
    );
  } else if (pin.kind === 'stay') {
    const { accommodation } = trip.logistics;
    eyebrow = 'Where you stay';
    note = accommodation.place?.provider === 'google' ? null : accommodation.address || null;
    actions = external(
      placeMapsUrl({ name: pin.title, at: pin.at, ref: accommodation.place }),
      'Open in Google Maps',
      <Navigation aria-hidden="true" />,
    );
  } else {
    const place = pin.kind === 'preview' ? pin.place : pin.saved.place;
    eyebrow = pin.name.slice(0, pin.name.indexOf(':'));
    note =
      pin.kind === 'saved'
        ? (pin.saved.note ?? null)
        : pin.place?.provider === 'google'
          ? null
          : (pin.place?.address ?? null);
    const reference: PlaceRef | undefined = place ? { provider: place.provider, id: place.id } : undefined;
    actions = (
      <>
        {add}
        {reference ? (
          <Button
            size="sm"
            variant="outline"
            className="touch-target"
            leadingIcon={<Info aria-hidden="true" />}
            onClick={() => onDetails(pin)}
          >
            Details
          </Button>
        ) : null}
        {external(placeMapsUrl({ name: pin.title, at: pin.at, ref: reference }), 'Google Maps')}
      </>
    );
  }

  return (
    <div
      ref={(node) => {
        card.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
      role="group"
      aria-label={pin.name}
      tabIndex={-1}
      className="pointer-events-auto w-full max-w-sm animate-pop-in rounded-xl border border-border bg-surface-raised p-3 text-sm text-foreground shadow-lg"
    >
      <div className="flex items-start gap-3">
        {isStopPin(pin) ? (
          <span
            aria-hidden="true"
            className="tabular mt-0.5 grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold text-white"
            style={{ backgroundColor: dayColor(pin.dayNumber).bg }}
          >
            {pin.number}
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="eyebrow text-muted-foreground">{eyebrow}</p>
          <h3 className="line-clamp-2 text-base leading-snug font-semibold break-words">{pin.title}</h3>
        </div>
        <IconButton label="Close" size="sm" className="touch-target -mt-1 -mr-1" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      {badges && !brief ? <div className="mt-1.5 flex flex-wrap gap-1.5">{badges}</div> : null}
      {note && !brief ? (
        <p className="mt-1.5 line-clamp-2 text-caption text-muted-foreground">{note}</p>
      ) : null}
      <div className={cn('flex flex-wrap gap-2', brief ? 'mt-1.5' : 'mt-2.5')}>{actions}</div>
    </div>
  );
}
