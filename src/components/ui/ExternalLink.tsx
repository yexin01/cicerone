import { ArrowUpRight } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn.ts';
import { displayHost, safeExternalUrl } from './url.ts';

export interface ExternalLinkProps extends Omit<ComponentProps<'a'>, 'href' | 'target' | 'rel'> {
  /** Anything but an absolute http(s) URL renders the children as plain text. */
  href: string | null | undefined;
  /** Show the host after the label, so people know where they are going. */
  showHost?: boolean;
  /** Hide the arrow icon. */
  plain?: boolean;
  children?: ReactNode;
}

export function ExternalLink({
  href,
  showHost = true,
  plain,
  className,
  children,
  ...props
}: ExternalLinkProps) {
  const url = safeExternalUrl(href);
  if (!url) return <span className={className}>{children ?? href}</span>;
  const host = displayHost(url);
  return (
    <a
      {...props}
      href={url.href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={cn('rounded-sm break-words text-primary underline', className)}
    >
      {children ?? host}
      {showHost && children ? <span className="text-muted-foreground"> ({host})</span> : null}
      {plain ? null : (
        <ArrowUpRight aria-hidden="true" className="ml-0.5 inline size-[1em] align-[-0.125em]" />
      )}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
