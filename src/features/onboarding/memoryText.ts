/** How memories are named on screen and in exports. */

import type { MemoryKind, MemorySource } from '../../../shared/profile.ts';

export const KIND_LABELS: Record<MemoryKind, string> = {
  constraint: 'Needs and limits',
  like: 'Likes',
  dislike: 'Dislikes',
  fact: 'About you',
};

/** Most binding first. */
export const KIND_ORDER: readonly MemoryKind[] = ['constraint', 'like', 'dislike', 'fact'];

export const KIND_OPTIONS = [
  { value: 'like', label: 'Something I like' },
  { value: 'dislike', label: 'Something I dislike' },
  { value: 'constraint', label: 'A need or limit' },
  { value: 'fact', label: 'A fact about me' },
] satisfies ReadonlyArray<{ value: MemoryKind; label: string }>;

export const SOURCE_LABELS: Record<MemorySource, string> = {
  chat: 'Told in chat',
  feedback: 'Learned from your edits and ratings',
  manual: 'Added by you',
  import: 'From an import',
  onboarding: 'From your first answers',
};
