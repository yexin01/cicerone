import { onDemand } from './onDemand.tsx';

/** Text as it was written. */
export function PlainText({ children }: { children: string }) {
  return <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{children}</p>;
}

/** Text with its Markdown as typography; as it was written until, or unless, the parser is there. */
export const MarkdownText = onDemand<{ children: string }>(
  () => import('./Markdown.tsx').then((m) => m.Markdown),
  { Loading: PlainText, Unavailable: PlainText },
);
