/** What was asked for under "Get inspired", kept while the traveler looks around the app. */

import { create } from 'zustand';
import type { InspireRequest } from '../../../shared/api.ts';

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
  ask: (asked: InspireState['asked']) => void;
}

const EMPTY: InspireForm = { vibes: [], month: '', days: 4, budget: '', currency: null };

export const useInspireStore = create<InspireState>()((set) => ({
  form: EMPTY,
  asked: null,
  setForm: (patch) => set((state) => ({ form: { ...state.form, ...patch } })),
  ask: (asked) => set({ asked }),
}));

/** For tests. */
export const resetInspireStore = (): void => useInspireStore.setState({ form: EMPTY, asked: null });
