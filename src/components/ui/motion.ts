/** Motion tokens for `motion/react`, matching the CSS duration and easing tokens. */
export const EASE_STANDARD = [0.2, 0, 0, 1] as const;
export const EASE_EMPHASIZED = [0.22, 1, 0.36, 1] as const;

export const transitions = {
  fast: { duration: 0.12, ease: EASE_STANDARD },
  base: { duration: 0.2, ease: EASE_STANDARD },
  enter: { duration: 0.28, ease: EASE_EMPHASIZED },
} as const;
