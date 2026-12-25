/**
 * Text fields that save themselves: a moment after typing stops, on leaving the field, and when the
 * page is left. While someone types, the box holds their words as typed; otherwise it shows what is
 * stored, including changes made in another tab.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { toast } from '../../components/ui/index.ts';
import { useProfileStore, type ProfilePatch } from '../../lib/stores/profile.ts';

/** How many fields hold something not saved yet. */
export const useUnsaved = create<{ fields: number }>()(() => ({ fields: 0 }));

const SAVE_AFTER_MS = 600;

export interface TextDraft {
  value: string;
  change: (text: string) => void;
  /** Save now and show the stored value again. */
  blur: () => void;
  /** Save now. */
  flush: () => void;
}

export function useTextDraft(stored: string | undefined, save: (text: string) => void): TextDraft {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(save);
  useLayoutEffect(() => {
    latest.current = save;
  });

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const text = pending.current;
    if (text === null) return;
    pending.current = null;
    useUnsaved.setState(({ fields }) => ({ fields: fields - 1 }));
    latest.current(text);
  }, []);

  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  const change = (text: string) => {
    if (pending.current === null) useUnsaved.setState(({ fields }) => ({ fields: fields + 1 }));
    pending.current = text;
    setDraft(text);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_AFTER_MS);
  };
  const blur = () => {
    flush();
    setDraft(null);
  };

  return { value: draft ?? stored ?? '', change, blur, flush };
}

/** Every field on the page saves through here, so a refused value is never silent. */
export function saveProfile(patch: ProfilePatch): void {
  if (!useProfileStore.getState().updateProfile(patch)) toast.error('That value could not be saved.');
}
