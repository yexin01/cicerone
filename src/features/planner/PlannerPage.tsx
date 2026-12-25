// Walking-skeleton version: the planner workstream (U5a) replaces this file and keeps the props.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import { Page, PageHeader } from '../../app/layout/Page.tsx';
import {
  Button,
  Callout,
  DateInput,
  Field,
  Input,
  SegmentedControl,
  Select,
  Stepper,
  Textarea,
  ToggleChip,
  toast,
} from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useGeneration, useGenerationStore } from '../../lib/stores/generation.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { INTEREST_OPTIONS } from '../../../shared/profile.ts';
import { PlaceAutocomplete } from '../places/index.ts';
import { GenerationView } from './GenerationView.tsx';
import {
  initialForm,
  toTripInput,
  validate,
  type FormErrors,
  type Pace,
  type PlannerForm,
} from './tripInput.ts';

const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK'];

export function PlannerPage() {
  const run = useGeneration();
  const [, navigate] = useLocation();
  const [form, setForm] = useState<PlannerForm>(() => initialForm(useProfileStore.getState().profile));
  // A plan that finished while the traveler was elsewhere waits to be opened; one that finishes
  // while they watch opens by itself.
  const [finishedBefore] = useState(() => useGenerationStore.getState().generation?.status === 'succeeded');
  const succeeded = run?.status === 'succeeded';
  const tripId = run?.tripId;
  const opened = useRef(false);

  useEffect(() => {
    if (!succeeded || finishedBefore || !tripId || opened.current) return;
    opened.current = true;
    navigate(`/trip/${tripId}`);
    useGenerationStore.getState().dismiss();
  }, [succeeded, finishedBefore, tripId, navigate]);

  const planning = run?.status === 'running' || run?.status === 'failed';
  const ready = succeeded && finishedBefore;

  // Keep the keyboard and screen reader with the view that just appeared.
  const top = useRef<HTMLDivElement>(null);
  const shown = useRef(planning);
  useEffect(() => {
    if (shown.current === planning) return;
    shown.current = planning;
    top.current?.querySelector('h1')?.focus();
  }, [planning]);

  return (
    <Page width="narrow">
      <div ref={top}>
        <PageHeader
          title={planning ? `Planning ${run.request.input.destination}` : 'Plan your trip'}
          description={planning ? 'This can take a minute. You can leave this page.' : undefined}
        />
      </div>
      {ready ? (
        <Callout
          tone="success"
          title="Your last plan is ready"
          action={
            <Button
              size="sm"
              onClick={() => {
                navigate(`/trip/${run.tripId}`);
                useGenerationStore.getState().dismiss();
              }}
            >
              Open trip
            </Button>
          }
          onDismiss={() => useGenerationStore.getState().dismiss()}
        >
          You can also find it under My trips.
        </Callout>
      ) : null}
      {planning ? <GenerationView run={run} /> : <Form form={form} onChange={setForm} />}
    </Page>
  );
}

function Form({ form, onChange }: { form: PlannerForm; onChange: (form: PlannerForm) => void }) {
  const [errors, setErrors] = useState<FormErrors>({});
  const { status, canPlan } = useCapabilities();
  const online = useOnlineStatus();
  const [, navigate] = useLocation();
  const element = useRef<HTMLFormElement>(null);
  const unavailable = status === 'ready' && !canPlan;
  const set = (patch: Partial<PlannerForm>) => {
    onChange({ ...form, ...patch });
    setErrors((current) => (Object.keys(current).length === 0 ? current : {}));
  };

  // Focus the first field that needs attention once its message is on screen.
  const [invalid, setInvalid] = useState(0);
  useEffect(() => {
    if (invalid) element.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [invalid]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setInvalid((n) => n + 1);
      return;
    }
    const input = toTripInput(form, useProfileStore.getState().profile);
    useGenerationStore
      .getState()
      .startGeneration({ input })
      .then((id) => {
        // Say so only to someone who is neither watching nor already looking at the new trip.
        const path = window.location.pathname;
        if (path === '/plan' || path === `/trip/${id}`) return;
        toast.success('Your trip is ready', {
          action: { label: 'Open', onClick: () => navigate(`/trip/${id}`) },
        });
      })
      // The run keeps the error and the view shows it.
      .catch(() => {});
  };

  const currencies = CURRENCIES.includes(form.currency) ? CURRENCIES : [form.currency, ...CURRENCIES];

  return (
    <form
      ref={element}
      onSubmit={submit}
      noValidate
      aria-label="Trip details"
      className="flex flex-col gap-5"
    >
      <div>
        <PlaceAutocomplete
          kind="destination"
          label="Destination"
          placeholder="City or region"
          value={form.destination.name}
          onSelect={(destination) => set({ destination })}
        />
        {errors.destination ? (
          <p role="alert" className="mt-1.5 text-caption font-medium text-danger">
            {errors.destination}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-4">
        <Field label="Start date" error={errors.startDate} className="min-w-44 flex-1">
          <DateInput value={form.startDate} onValueChange={(startDate) => set({ startDate })} />
        </Field>
        <Stepper label="Days" min={1} max={30} value={form.days} onValueChange={(days) => set({ days })} />
        <Stepper
          label="Travelers"
          min={1}
          max={50}
          value={form.travelers}
          onValueChange={(travelers) => set({ travelers })}
        />
      </div>
      <div className="flex gap-3">
        <Field
          label="Budget for everyone"
          hint="Leave empty to get a suggestion."
          error={errors.budget}
          className="flex-1"
        >
          <Input
            inputMode="decimal"
            value={form.budget}
            onChange={(event) => set({ budget: event.target.value })}
          />
        </Field>
        <Field label="Currency" className="w-28">
          <Select
            value={form.currency}
            onValueChange={(currency) => set({ currency })}
            options={currencies.map((code) => ({ value: code, label: code }))}
          />
        </Field>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-semibold">Interests</legend>
        <div className="flex flex-wrap gap-2">
          {INTEREST_OPTIONS.map((interest) => (
            <ToggleChip
              key={interest.id}
              selected={form.interests.includes(interest.id)}
              onSelectedChange={(on) =>
                set({
                  interests: on
                    ? [...form.interests, interest.id]
                    : form.interests.filter((id) => id !== interest.id),
                })
              }
            >
              {interest.label}
            </ToggleChip>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-semibold" aria-hidden="true">
          Pace
        </p>
        <SegmentedControl<Pace>
          label="Pace"
          value={form.pace}
          onValueChange={(pace) => set({ pace })}
          options={[
            { value: 'relaxed', label: 'Relaxed' },
            { value: 'balanced', label: 'Balanced' },
            { value: 'packed', label: 'Packed' },
          ]}
        />
      </div>
      <Field label="Anything else" optional>
        <Textarea
          rows={3}
          maxLength={2000}
          value={form.notes}
          onChange={(event) => set({ notes: event.target.value })}
        />
      </Field>
      {unavailable ? (
        <Callout tone="info">Planning needs a language model, which this server does not have.</Callout>
      ) : null}
      {!online ? <Callout tone="warning">You are offline. Planning needs a connection.</Callout> : null}
      <Button type="submit" size="lg" disabled={unavailable || !online}>
        Plan my trip
      </Button>
    </form>
  );
}
