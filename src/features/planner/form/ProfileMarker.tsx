import { UserRound } from 'lucide-react';
import { originOf, type ProfileField } from '../model.ts';
import type { FormApi } from './formApi.ts';

/** Says when a value comes from the traveler's profile, and offers the way back after a change. */
export function ProfileMarker({ form, field, name }: { form: FormApi; field: ProfileField; name: string }) {
  const origin = originOf(form.draft, form.profile, field);
  if (origin === 'none') return null;
  // the usual company, left out because it is not this many travelers
  if (origin === 'profile' && field === 'companions' && !form.value.preferences.companions) return null;
  if (origin === 'profile') {
    return (
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <UserRound aria-hidden="true" className="size-3 shrink-0" />
        From your profile
      </p>
    );
  }
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      Changed for this trip.
      <button
        type="button"
        aria-label={`Use my profile: ${name}`}
        onClick={() => form.override(field, undefined)}
        className="min-h-6 rounded-sm font-semibold text-primary underline pointer-coarse:min-h-11"
      >
        Use my profile
      </button>
    </p>
  );
}
