/** What was asked for under "Get inspired", kept while the traveler looks around the app. */

import { create } from 'zustand';
import type { InspireRequest } from '../../../shared/api.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import { getProfileForRequest } from '../../lib/stores/profile.ts';
import { parseAmount } from '../planner/amount.ts';
import { homeCurrencyOf } from '../planner/model.ts';

export interface InspireForm {
  vibes: string[];
  /** `YYYY-MM`, or "" for any time. */
  month: string;
  days: number;
  budget: string;
  /** `null` = the profile's home currency. */
  currency: string | null;
}

interface InspireState {
  form: InspireForm;
  /** The question whose ideas are on show, and the form as it was then. */
  asked: { request: InspireRequest; form: InspireForm } | null;
  setForm: (patch: Partial<InspireForm>) => void;
  /** Asks for ideas other than the ones in `exclude`, for the traveler as the profile has them now. */
  ask: (form: InspireForm, exclude?: string[]) => void;
}

/** What the traveler said amounts are in: by choosing it, or by giving a budget next to it. */
export const currencyFor = (form: InspireForm, profile: TravelerProfile): string | undefined =>
  form.currency ?? (form.budget.trim() ? homeCurrencyOf(profile) : undefined);

function requestFor(form: InspireForm, exclude: string[]): InspireRequest {
  const profile = getProfileForRequest();
  const amount = parseAmount(form.budget);
  // estimates come back in it, so it counts without a budget too
  const currency = currencyFor(form, profile);
  return {
    ...(form.vibes.length > 0 ? { vibe: form.vibes.join(', ') } : {}),
    ...(form.month ? { when: form.month } : {}),
    durationDays: form.days,
    ...(amount === null ? {} : { budgetAmount: amount }),
    ...(currency ? { currency } : {}),
    ...(profile.homeCity ? { origin: profile.homeCity } : {}),
    ...(profile.interests.length > 0 ? { interests: profile.interests.slice(0, 20) } : {}),
    profile,
    ...(exclude.length > 0 ? { exclude } : {}),
  };
}

const EMPTY: InspireForm = { vibes: [], month: '', days: 4, budget: '', currency: null };

export const useInspireStore = create<InspireState>()((set) => ({
  form: EMPTY,
  asked: null,
  setForm: (patch) => set((state) => ({ form: { ...state.form, ...patch } })),
  ask: (form, exclude = []) => set({ asked: { form, request: requestFor(form, exclude) } }),
}));

/** For tests. */
export const resetInspireStore = (): void => useInspireStore.setState({ form: EMPTY, asked: null });
