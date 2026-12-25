import { useMemo } from 'react';
import { cn } from './cn.ts';
import { buildSandboxDocument, type SandboxColors } from './sandboxDocument.ts';
import { useTheme } from './theme.ts';

export interface SandboxedHtmlProps {
  /** Third-party markup, shown as provided. Its scripts never run. */
  html: string;
  /** Accessible name of the frame. */
  title: string;
  /** Height of the frame in pixels: without scripts it cannot size itself. */
  minHeight?: number;
  /** Token to paint behind the content. */
  surface?: 'background' | 'surface' | 'surface-raised' | 'muted';
  className?: string;
}

/**
 * Renders provider HTML (search-suggestion chips) in an iframe with an opaque origin and no
 * scripts. Links may open new tabs; nothing else can reach the app.
 */
export function SandboxedHtml({
  html,
  title,
  minHeight = 56,
  surface = 'surface',
  className,
}: SandboxedHtmlProps) {
  const { resolved } = useTheme();
  const srcDoc = useMemo(() => {
    const style = getComputedStyle(document.documentElement);
    const token = (name: string) => style.getPropertyValue(name);
    const colors: SandboxColors = {
      background: token(`--${surface}`),
      foreground: token('--foreground'),
      link: token('--primary'),
    };
    return buildSandboxDocument(html, resolved, colors);
  }, [html, resolved, surface]);

  return (
    <iframe
      title={title}
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      // the frame's colour scheme follows the element's, so its dark-mode media queries match ours
      style={{ height: minHeight, colorScheme: resolved }}
      className={cn('block w-full min-w-0 border-0', className)}
    />
  );
}
