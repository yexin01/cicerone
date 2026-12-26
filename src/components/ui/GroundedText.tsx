import { MarkdownText, PlainText } from './MarkdownText.tsx';

/**
 * Markdown would drop or rewrite these (tags, pictures, the addresses of links, reference lines, and
 * tildes in pairs, which it strikes through), so such an answer is shown as plain text.
 */
const NOT_JUST_TYPOGRAPHY = /<[a-z!/?]|!\[|\]\(|^ {0,3}\[[^\]]+\]:|~[^~]*~/im;

/** The words of a grounded web answer as they came back: Markdown as typography, never as HTML. */
export function GroundedText({ text }: { text: string }) {
  return NOT_JUST_TYPOGRAPHY.test(text) ? <PlainText>{text}</PlainText> : <MarkdownText>{text}</MarkdownText>;
}
