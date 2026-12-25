import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Without this, tailwind-merge takes our semantic sizes (text-title, ...) for text colours and
// drops one of the two when both are passed.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['display', 'title', 'heading', 'subheading', 'caption'],
      ease: ['standard', 'emphasized'],
    },
  },
});

/** Joins class names (clsx) and lets later Tailwind utilities win over earlier ones. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
