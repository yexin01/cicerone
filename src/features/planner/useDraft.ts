import { useRef, useState } from 'react';
import { loadDraft, saveDraft } from './draft.ts';
import type { PlannerDraft } from './model.ts';

/** A question the traveler has now answered is no longer open. */
function answered(intake: PlannerDraft['intake'], patch: Partial<PlannerDraft>): PlannerDraft['intake'] {
  if (!intake) return intake;
  const touched = new Set<string>([
    ...('destination' in patch ? ['destination'] : []),
    ...('startDate' in patch || 'month' in patch || 'dateMode' in patch ? ['startDate'] : []),
    ...('days' in patch ? ['durationDays'] : []),
    ...('travelers' in patch ? ['travelers'] : []),
  ]);
  return { ...intake, open: intake.open.filter(({ field }) => !touched.has(field)) };
}

/** The draft as state, written to storage with every change so that nothing typed can be lost. */
export function useDraft() {
  const [draft, setDraft] = useState(loadDraft);
  // Several changes can arrive in one event, before a render.
  const latest = useRef(draft);

  const replace = (next: PlannerDraft) => {
    // what was sent off is another draft from here on
    latest.current = { ...next, revision: latest.current.revision + 1, submitted: undefined };
    saveDraft(latest.current);
    setDraft(latest.current);
  };

  return {
    draft,
    latest,
    replace,
    change: (patch: Partial<PlannerDraft>) =>
      replace({ ...latest.current, intake: answered(latest.current.intake, patch), ...patch }),
  };
}
