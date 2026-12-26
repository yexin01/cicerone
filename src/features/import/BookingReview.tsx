/** The editable form of a read confirmation. */

import { Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button, Callout, Checkbox, Field, Input, Select } from '../../components/ui/index.ts';
import type { Itinerary, TransferType, TripLogistics } from '../../../shared/schemas.ts';
import {
  dayOf,
  differs,
  fitOf,
  hasLeg,
  hasStay,
  isAnotherStay,
  legFrom,
  spokenDate,
  stayFrom,
  type Block,
  type BookingDraft,
  type LegForm,
  type Role,
  type StayForm,
  type StayItem,
  type TransportItem,
} from './bookingDraft.ts';

const TYPES: Array<{ value: TransferType; label: string }> = [
  { value: 'flight', label: 'Flight' },
  { value: 'train', label: 'Train' },
  { value: 'bus', label: 'Bus' },
  { value: 'car', label: 'Car' },
];

export interface BookingReviewProps {
  draft: BookingDraft;
  onChange: (draft: BookingDraft) => void;
  /** The trip it will be applied to, when there is one: its current values are shown as hints. */
  trip: Itinerary | undefined;
  blocks: Block[];
  ticked: Record<string, boolean>;
  onTick: (key: string, on: boolean) => void;
}

export function BookingReview({ draft, onChange, trip, blocks, ticked, onTick }: BookingReviewProps) {
  // sections the traveler opened by hand, for what the document did not say
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const open = (key: string) => setOpened((before) => new Set(before).add(key));
  const current: TripLogistics | undefined = trip?.logistics;

  const showArrival = hasLeg(draft.arrival) || opened.has('arrival');
  const showDeparture = hasLeg(draft.departure) || opened.has('departure');
  const showStay = hasStay(draft.stay) || opened.has('stay');
  const otherStays = draft.stays.filter((stay) => stay !== draft.stay.item);

  // asked for by hand, they count whatever day they are on
  const takeLeg = (leg: TransportItem, role: Role) => {
    const form = legFrom(leg, role);
    const anyDay = trip !== undefined && fitOf(trip, role, form) === 'apart';
    onChange({ ...draft, [role]: { ...form, anyDay } });
  };
  const takeStay = (item: StayItem) => onChange({ ...draft, stay: { ...stayFrom(item), anyDay: true } });

  return (
    <>
      {draft.cautions.length > 0 ? (
        <Callout tone="warning">
          {draft.cautions.map((caution) => (
            <p key={caution}>{caution}</p>
          ))}
        </Callout>
      ) : null}

      {showArrival ? (
        <Leg
          legend="Arrival"
          form={draft.arrival}
          current={current?.arrival}
          dateLabel="Lands"
          onChange={(arrival) => onChange({ ...draft, arrival })}
        >
          <DateMismatch
            trip={trip}
            role="arrival"
            form={draft.arrival}
            onChange={(arrival) => onChange({ ...draft, arrival })}
          />
        </Leg>
      ) : null}
      {showDeparture ? (
        <Leg
          legend="Departure"
          form={draft.departure}
          current={current?.departure}
          dateLabel="Leaves"
          onChange={(departure) => onChange({ ...draft, departure })}
        >
          <DateMismatch
            trip={trip}
            role="departure"
            form={draft.departure}
            onChange={(departure) => onChange({ ...draft, departure })}
          />
        </Leg>
      ) : null}
      {showStay ? (
        <Stay
          form={draft.stay}
          current={current?.accommodation}
          onChange={(stay) => onChange({ ...draft, stay })}
        >
          <StayMismatch trip={trip} form={draft.stay} onChange={(stay) => onChange({ ...draft, stay })} />
        </Stay>
      ) : null}

      {!showArrival || !showDeparture || !showStay ? (
        <div className="flex flex-wrap gap-2">
          {showArrival ? null : <AddSection onClick={() => open('arrival')}>Add arrival</AddSection>}
          {showDeparture ? null : <AddSection onClick={() => open('departure')}>Add departure</AddSection>}
          {showStay ? null : <AddSection onClick={() => open('stay')}>Add a stay</AddSection>}
        </div>
      ) : null}

      {draft.otherLegs.length > 0 ? (
        <Section legend="Other journeys on this booking">
          <ul className="flex flex-col gap-2">
            {draft.otherLegs.map((leg, index) => (
              <OtherLeg
                key={index}
                leg={leg}
                onArrival={() => takeLeg(leg, 'arrival')}
                onDeparture={() => takeLeg(leg, 'departure')}
              />
            ))}
          </ul>
        </Section>
      ) : null}

      {otherStays.length > 0 ? (
        <Section legend="Other stays on this booking">
          <ul className="flex flex-col gap-2">
            {otherStays.map((stay, index) => (
              <OtherStay key={index} stay={stay} onUse={() => takeStay(stay)} />
            ))}
          </ul>
        </Section>
      ) : null}

      {draft.extras.some((item) => item.kind === 'rental') ? (
        <Section legend="Car rental">
          {draft.extras.map((item, index) =>
            item.kind === 'rental' ? (
              <p key={index} className="break-words">
                {[
                  item.company ?? 'Rental car',
                  item.pickup && `pick-up ${item.pickup}`,
                  item.from && spokenDate(item.from),
                  item.to && `return ${spokenDate(item.to)}`,
                ]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            ) : null,
          )}
          <p className="text-caption text-muted-foreground">
            Shown for reference; it is not added to the trip.
          </p>
        </Section>
      ) : null}

      {blocks.length > 0 ? (
        <Section legend="Block the time in your plan">
          <ul className="flex flex-col gap-2">
            {blocks.map((block) => (
              <li key={block.key}>
                <Checkbox
                  label={<span className="break-words">{block.label}</span>}
                  description={
                    [block.dayNumber && `Day ${block.dayNumber} at ${block.time}`, block.note]
                      .filter(Boolean)
                      .join('. ') || undefined
                  }
                  disabled={!block.activity}
                  checked={Boolean(block.activity) && (ticked[block.key] ?? block.on)}
                  onCheckedChange={(on) => onTick(block.key, on)}
                />
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

/** Says so when a leg is not dated the trip's first or last day, and what is kept off the trip. */
function DateMismatch({
  trip,
  role,
  form,
  onChange,
}: {
  trip: Itinerary | undefined;
  role: Role;
  form: LegForm;
  onChange: (form: LegForm) => void;
}) {
  const day = trip && dayOf(trip, role);
  const fit = trip ? fitOf(trip, role, form) : 'same';
  if (!day || fit === 'same') return null;
  const [starts, arrives, first] =
    role === 'arrival' ? ['starts', 'arrives', 'first'] : ['ends', 'leaves', 'last'];
  // of a landing without a date, only the day it left is known
  const left = spokenDate(form.item?.departDate ?? '');
  const when = form.date
    ? `${arrives} ${spokenDate(form.date)}`
    : `${form.time ? 'arrives after' : 'leaves'} ${left}`;
  const [unused, anyway] =
    fit === 'apart'
      ? [`It is not used as your ${role}.`, `Use it as your ${role} anyway`]
      : form.time
        ? [`The time is not set for your ${first} day.`, `Use the time for the ${first} day anyway`]
        : ['', ''];
  return (
    <Callout tone="warning">
      <p>
        Your trip {starts} {spokenDate(day)}, and this {when}. {form.anyDay ? '' : unused}
      </p>
      {anyway ? (
        <Checkbox
          label={anyway}
          checked={Boolean(form.anyDay)}
          onCheckedChange={(anyDay) => onChange({ ...form, anyDay })}
        />
      ) : null}
    </Callout>
  );
}

/** The same for a stay with no night in the trip, such as the hotel of another one. */
function StayMismatch({
  trip,
  form,
  onChange,
}: {
  trip: Itinerary | undefined;
  form: StayForm;
  onChange: (form: StayForm) => void;
}) {
  if (!trip || !isAnotherStay(trip, form)) return null;
  const [first = '', last = ''] = [dayOf(trip, 'arrival'), dayOf(trip, 'departure')];
  return (
    <Callout tone="warning">
      <p>
        Your trip is {spokenDate(first)} to {spokenDate(last)}, and this stay is at another time.{' '}
        {form.anyDay ? '' : 'It is not used.'}
      </p>
      <Checkbox
        label="Use it for this trip anyway"
        checked={Boolean(form.anyDay)}
        onCheckedChange={(anyDay) => onChange({ ...form, anyDay })}
      />
    </Callout>
  );
}

function AddSection({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={onClick}
      leadingIcon={<Plus aria-hidden="true" className="size-4" />}
    >
      {children}
    </Button>
  );
}

function Section({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-3 first:border-t-0 first:pt-0">
      <legend className="float-left mb-1 w-full text-subheading">{legend}</legend>
      <div className="clear-both flex min-w-0 flex-col gap-3">{children}</div>
    </fieldset>
  );
}

/** What the trip holds where the field is left empty. */
const stays = (value: string | undefined) => (value ? `Stays as: ${value}` : undefined);

function Leg({
  legend,
  form,
  current,
  dateLabel,
  onChange,
  children,
}: {
  legend: string;
  form: LegForm;
  current: TripLogistics['arrival'] | undefined;
  dateLabel: string;
  onChange: (form: LegForm) => void;
  children?: ReactNode;
}) {
  const set = (change: Partial<LegForm>) => onChange({ ...form, ...change });
  // a different airport or station empties what belonged to the old one
  const another = Boolean(current?.location) && differs(form.location, current?.location);
  const kept = (value: string | undefined) =>
    another ? (value ? `${value} belonged to ${current?.location} and is cleared` : undefined) : stays(value);
  return (
    <Section legend={legend}>
      {form.date ? (
        <p className="font-medium">
          {dateLabel} {spokenDate(form.date)}
        </p>
      ) : null}
      {children}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Airport, station or city" hint={form.location ? undefined : stays(current?.location)}>
          <Input value={form.location} maxLength={200} onChange={(e) => set({ location: e.target.value })} />
        </Field>
        <Field label="Time" hint={form.time ? undefined : (kept(current?.time) ?? 'Not stated')}>
          <Input type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} />
        </Field>
        <Field label="By">
          <Select
            value={form.type}
            placeholder={
              current ? `Stays as: ${TYPES.find((t) => t.value === current.type)?.label}` : 'Not stated'
            }
            options={TYPES}
            onValueChange={(type) => set({ type: type as TransferType })}
          />
        </Field>
        <Field label="Flight or train number" hint={form.reference ? undefined : kept(current?.reference)}>
          <Input value={form.reference} maxLength={60} onChange={(e) => set({ reference: e.target.value })} />
        </Field>
        {form.address ? (
          <Field label="Terminal or address" className="sm:col-span-2">
            <Input value={form.address} maxLength={300} onChange={(e) => set({ address: e.target.value })} />
          </Field>
        ) : null}
      </div>
    </Section>
  );
}

const nights = ({ checkIn, checkOut }: Pick<StayItem, 'checkIn' | 'checkOut'>): string[] => [
  ...(checkIn ? [`check-in ${spokenDate(checkIn)}`] : []),
  ...(checkOut ? [`check-out ${spokenDate(checkOut)}`] : []),
];

function Stay({
  form,
  current,
  onChange,
  children,
}: {
  form: StayForm;
  current: TripLogistics['accommodation'] | undefined;
  onChange: (form: StayForm) => void;
  children?: ReactNode;
}) {
  const dates = nights(form).join(', ');
  return (
    <Section legend="Where you stay">
      {dates ? <p className="font-medium first-letter:uppercase">{dates}</p> : null}
      {children}
      <Field label="Name" hint={form.name ? undefined : stays(current?.name)}>
        <Input
          value={form.name}
          maxLength={200}
          onChange={(e) => onChange({ ...form, name: e.target.value })}
        />
      </Field>
      <Field label="Address" hint={form.address ? undefined : stays(current?.address)}>
        <Input
          value={form.address}
          maxLength={300}
          onChange={(e) => onChange({ ...form, address: e.target.value })}
        />
      </Field>
    </Section>
  );
}

function OtherLeg({
  leg,
  onArrival,
  onDeparture,
}: {
  leg: TransportItem;
  onArrival: () => void;
  onDeparture: () => void;
}) {
  const spot = (s: TransportItem['from']) => s.code ?? s.name ?? s.city;
  const label = [
    leg.mode.charAt(0).toUpperCase() + leg.mode.slice(1),
    leg.number,
    spot(leg.from) && `from ${spot(leg.from)}`,
    spot(leg.to) && `to ${spot(leg.to)}`,
    leg.departDate && spokenDate(leg.departDate),
    leg.departTime,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span className="min-w-0 break-words">{label}</span>
      <span className="flex gap-2">
        <Button size="sm" variant="ghost" aria-label={`Use as arrival: ${label}`} onClick={onArrival}>
          Use as arrival
        </Button>
        <Button size="sm" variant="ghost" aria-label={`Use as departure: ${label}`} onClick={onDeparture}>
          Use as departure
        </Button>
      </span>
    </li>
  );
}

function OtherStay({ stay, onUse }: { stay: StayItem; onUse: () => void }) {
  const label = [stay.name ?? stay.address, ...nights(stay)].filter(Boolean).join(', ');
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span className="min-w-0 break-words">{label}</span>
      <Button size="sm" variant="ghost" aria-label={`Use this stay: ${label}`} onClick={onUse}>
        Use this stay
      </Button>
    </li>
  );
}
