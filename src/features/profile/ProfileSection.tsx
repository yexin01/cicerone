import type { ReactNode } from 'react';
import { Section } from '../../app/layout/Page.tsx';

/** A section of the profile that can be linked to (`/profile#id`) and jumped to. */
export function ProfileSection({
  id,
  title,
  description,
  actions,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Section
      id={id}
      title={title}
      description={description}
      actions={actions}
      tabIndex={-1}
      className="scroll-mt-[calc(var(--header-height)+1rem)] outline-hidden"
    >
      {children}
    </Section>
  );
}
