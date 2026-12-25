import type { ComponentProps } from 'react';

/** Content for screen readers only. */
export function VisuallyHidden({
  as = 'span',
  ...props
}: ComponentProps<'span'> & { as?: 'span' | 'div' | 'h1' | 'h2' | 'h3' }) {
  const Element = as as 'span';
  return <Element {...props} className="sr-only" />;
}
