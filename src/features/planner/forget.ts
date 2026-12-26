/** For "delete everything": the trip being filled in, and the last request with its profile. */

import { useGenerationStore } from '../../lib/stores/generation.ts';
import { clearDraft, loadDraft, saveDraft } from './draft.ts';
import { isBlank } from './model.ts';

/** Returns the way back. A plan being written goes on: the trip it makes is the traveler's. */
export function clearPlannerData(): () => void {
  const draft = loadDraft();
  const { generation, dismiss } = useGenerationStore.getState();
  clearDraft();
  dismiss();
  return () => {
    // what was typed or planned since stays
    if (isBlank(loadDraft())) saveDraft(draft);
    if (!useGenerationStore.getState().generation) useGenerationStore.setState({ generation });
  };
}
