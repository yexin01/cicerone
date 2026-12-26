import { lazy, Suspense } from 'react';

const Markdown = lazy(() => import('./Markdown.tsx').then((m) => ({ default: m.Markdown })));

/**
 * Markdown would drop or rewrite these (tags, pictures, the addresses of links, reference lines, and
 * tildes in pairs, which it strikes through), so such an answer is shown as plain text.
 */
const NOT_JUST_TYPOGRAPHY = /<[a-z!/?]|!\[|\]\(|^ {0,3}\[[^\]]+\]:|~[^~]*~/im;

/** The words of a grounded web answer as they came back: Markdown as typography, never as HTML. */
export function GroundedText({ text }: { text: string }) {
  const plain = <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{text}</p>;
  if (NOT_JUST_TYPOGRAPHY.test(text)) return plain;
  return (
    <Suspense fallback={plain}>
      <Markdown>{text}</Markdown>
    </Suspense>
  );
}
