import type { TravelerProfile } from '../../../../shared/profile.ts';
import type { Effective, FormErrors, Overrides, PlannerDraft, ProfileField } from '../model.ts';

/** What every part of the form reads and writes. */
export interface FormApi {
  draft: PlannerDraft;
  value: Effective;
  profile: TravelerProfile;
  today: string;
  errors: FormErrors;
  change: (patch: Partial<PlannerDraft>) => void;
  /** Sets a preference for this trip only; `undefined` goes back to the profile. */
  override: <K extends ProfileField>(field: K, value: Overrides[K] | undefined) => void;
}
