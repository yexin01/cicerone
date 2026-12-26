/**
 * What happens when a run ends, wherever the traveler is by then: the report for the trip page is
 * kept, the draft it came from is cleared, and someone who wandered off is told.
 */

import { create } from 'zustand';
import { navigate } from 'wouter/use-browser-location';
import { toast } from '../../components/ui/index.ts';
import { useGenerationStore, type GenerateInput, type PlanRun } from '../../lib/stores/generation.ts';
import type { GroundingInfo } from '../../../shared/api.ts';
import { getProfileForRequest } from '../../lib/stores/profile.ts';
import { clearDraft, loadDraft, saveDraft } from './draft.ts';
import { effective, profileForRequest, toTripInput, type PlannerDraft } from './model.ts';
import { holdWhilePlanning } from './otherTab.ts';
import type { WishlistItem } from '../../../shared/schemas.ts';

export interface PlanReport {
  changeSummary: string | null;
  grounding: GroundingInfo | null;
}

interface ReportsState {
  /** By trip id. Memory only: grounding results are not to be kept. */
  reports: Record<string, PlanReport>;
  forget: (tripId: string) => void;
}

export const usePlanReports = create<ReportsState>()((set) => ({
  reports: {},
  forget: (tripId) =>
    set((state) => {
      const reports = { ...state.reports };
      delete reports[tripId];
      return { reports };
    }),
}));

function settle(run: PlanRun<GenerateInput>): void {
  const draft = loadDraft();
  // Whatever was filled in while the plan was being written, here or in another tab, is the start of
  // the next one and does not say that it was sent off.
  if (draft.submitted === requested) {
    if (run.status === 'succeeded') clearDraft();
    else saveDraft({ ...draft, submitted: undefined });
  }

  const path = window.location.pathname;
  if (run.status === 'failed' && path !== '/plan') {
    toast.error(`Planning ${run.request.input.destination} did not work`, {
      action: { label: 'See why', onClick: () => navigate('/plan') },
    });
  }

  const { tripId } = run;
  if (run.status !== 'succeeded' || !tripId) return;
  usePlanReports.setState((state) => ({
    reports: {
      ...state.reports,
      [tripId]: { changeSummary: run.changeSummary, grounding: run.grounding },
    },
  }));
  if (path !== '/plan' && path !== `/trip/${tripId}`) {
    toast.success('Your trip is ready', {
      action: { label: 'Open', onClick: () => navigate(`/trip/${tripId}`) },
    });
  }
}

let watching = false;
/** The revision of the draft that was last sent off. */
let requested: number | undefined;

function watch(): void {
  if (watching) return;
  watching = true;
  // Runs inside the store's update, so it is done before any screen reacts to the result.
  useGenerationStore.subscribe(({ generation }, { generation: before }) => {
    if (!generation || generation.status === before?.status) return;
    if (generation.status === 'running') {
      holdWhilePlanning();
      // also when it is tried again: without an outcome, the next page load says it was cut off
      const draft = loadDraft();
      if (draft.revision === requested) saveDraft({ ...draft, submitted: requested });
    } else if (before?.status === 'running') settle(generation);
  });
}

/** Starts planning the draft. The run itself keeps the outcome, including a failure. */
export function startPlanning(draft: PlannerDraft, today: string, wishlist: WishlistItem[]): void {
  watch();
  requested = draft.revision;
  const profile = getProfileForRequest();
  const value = effective(draft, profile, today);
  saveDraft({ ...draft, intake: undefined });
  useGenerationStore
    .getState()
    .startGeneration({
      input: toTripInput(draft, value, wishlist),
      profile: profileForRequest(profile, value),
    })
    .catch(() => {});
}
