// Walking-skeleton version: the profile workstream (U4) replaces this file and keeps the props.
import { Trash2 } from 'lucide-react';
import { Page, PageHeader, Section } from '../../app/layout/Page.tsx';
import {
  Callout,
  IconButton,
  RadioGroup,
  SegmentedControl,
  ToggleChip,
  toast,
} from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { INTEREST_OPTIONS } from '../../../shared/profile.ts';
import type { TravelPreferences } from '../../../shared/schemas.ts';
import { MemorySuggestions } from '../onboarding/index.ts';

type Pace = NonNullable<TravelPreferences['pace']>;
type BudgetStyle = NonNullable<TravelPreferences['budgetStyle']>;

export function ProfilePage() {
  const profile = useProfileStore((s) => s.profile);
  const error = useProfileStore((s) => s.persistError);
  const update = useProfileStore((s) => s.updateProfile);
  const { pace = 'balanced', budgetStyle = 'mid' } = profile.preferences;

  return (
    <Page width="narrow">
      <PageHeader
        title="Your travel profile"
        description="Used to shape new plans and the assistant's answers. It is stored in this browser."
      />
      {error ? (
        <Callout tone="warning" live>
          {error.message}
        </Callout>
      ) : null}

      <Section title="Travel style">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <p className="text-sm font-semibold" aria-hidden="true">
              Pace
            </p>
            <SegmentedControl<Pace>
              label="Pace"
              value={pace}
              onValueChange={(value) => update({ preferences: { pace: value } })}
              options={[
                { value: 'relaxed', label: 'Relaxed' },
                { value: 'balanced', label: 'Balanced' },
                { value: 'packed', label: 'Packed' },
              ]}
            />
          </div>
          <RadioGroup<BudgetStyle>
            label="Budget style"
            value={budgetStyle}
            onValueChange={(value) => update({ preferences: { budgetStyle: value } })}
            orientation="horizontal"
            options={[
              { value: 'budget', label: 'Budget' },
              { value: 'mid', label: 'Mid-range' },
              { value: 'premium', label: 'Premium' },
              { value: 'luxury', label: 'Luxury' },
            ]}
          />
        </div>
      </Section>

      <Section title="Interests" description="Cicerone favours places that match these.">
        <div role="group" aria-label="Interests" className="flex flex-wrap gap-2">
          {INTEREST_OPTIONS.map((interest) => (
            <ToggleChip
              key={interest.id}
              selected={profile.interests.includes(interest.id)}
              onSelectedChange={(on) =>
                update({
                  interests: on
                    ? [...profile.interests, interest.id]
                    : profile.interests.filter((id) => id !== interest.id),
                })
              }
            >
              {interest.label}
            </ToggleChip>
          ))}
        </div>
      </Section>

      <MemorySuggestions />

      <Section title="What Cicerone remembers">
        {profile.memories.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing yet. Nothing is saved without asking you.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {profile.memories.map((memory) => (
              <li key={memory.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>{memory.text}</span>
                <IconButton
                  label={`Forget: ${memory.text}`}
                  onClick={() => {
                    useProfileStore.getState().removeMemory(memory.id);
                    toast.success('Forgotten');
                  }}
                >
                  <Trash2 aria-hidden="true" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </Page>
  );
}
