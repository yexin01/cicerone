/** For "Undo": the store has no operation that puts something back exactly where it was. */

import type { MemoryItem } from '../../../shared/profile.ts';
import { toast } from '../../components/ui/index.ts';
import { useProfileStore, type ProfileState } from '../../lib/stores/profile.ts';

export function restoreProfileData(recipe: (state: ProfileState) => Partial<ProfileState>): void {
  // what another tab wrote in the meantime stays
  useProfileStore.getState().syncFromStorage();
  useProfileStore.setState(recipe(useProfileStore.getState()));
  // an empty change saves what was just put back, under a new revision
  useProfileStore.getState().updateProfile({});
}

/** Deletes a memory, with the way back. */
export function forgetMemory(memory: MemoryItem): void {
  const store = useProfileStore.getState();
  store.syncFromStorage();
  const { profile, rejected, contradicted } = useProfileStore.getState();
  const index = profile.memories.findIndex((m) => m.id === memory.id);
  if (index < 0) return;
  const questioned = contradicted.includes(memory.id);
  const before = new Set(rejected);
  store.removeMemory(memory.id);
  const added = new Set(useProfileStore.getState().rejected.filter((key) => !before.has(key)));
  toast.info('Forgotten. Cicerone won’t suggest it again.', {
    action: {
      label: 'Undo',
      onClick: () =>
        restoreProfileData((state) => {
          const others = state.profile.memories.filter((m) => m.id !== memory.id);
          return {
            profile: { ...state.profile, memories: others.toSpliced(index, 0, memory) },
            rejected: state.rejected.filter((key) => !added.has(key)),
            contradicted: questioned ? [...new Set([...state.contradicted, memory.id])] : state.contradicted,
          };
        }),
    },
  });
}
