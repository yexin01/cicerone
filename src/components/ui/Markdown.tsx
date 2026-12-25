import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from './cn.ts';
import { safeExternalUrl } from './url.ts';

export interface MarkdownProps {
  children: string;
  /** Off by default: a remote image in model or imported text is a tracking pixel. */
  allowImages?: boolean;
  className?: string;
}

const heading = 'font-semibold text-balance';

// Headings are shifted down so that rendered text never competes with the page's own h1 and h2.
const components: Components = {
  h1: ({ children }) => <h3 className={cn(heading, 'text-base')}>{children}</h3>,
  h2: ({ children }) => <h3 className={cn(heading, 'text-base')}>{children}</h3>,
  h3: ({ children }) => <h4 className={cn(heading, 'text-sm')}>{children}</h4>,
  h4: ({ children }) => <h5 className={cn(heading, 'text-sm')}>{children}</h5>,
  h5: ({ children }) => <h5 className={cn(heading, 'text-sm')}>{children}</h5>,
  h6: ({ children }) => <h6 className={cn(heading, 'text-sm')}>{children}</h6>,
  a: ({ href, children }) => {
    const url = safeExternalUrl(href);
    if (!url) return <span>{children}</span>;
    return (
      <a
        href={url.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="rounded-sm font-medium break-words text-primary underline"
      >
        {children}
      </a>
    );
  },
  ul: ({ children }) => <ul className="flex list-disc flex-col gap-1 pl-5">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="flex list-decimal flex-col gap-1 pl-5">
      {children}
    </ol>
  ),
  // a task item's checkbox takes the place of its bullet; ordinary items in the same list keep theirs
  li: ({ children, className }) => (
    <li
      className={cn(
        'pl-0.5 marker:text-muted-foreground',
        className?.includes('task-list-item') && '-ml-4 list-none [&>input]:mr-2 [&>input]:align-[-0.1em]',
      )}
    >
      {children}
    </li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-2 border-l-2 border-border-strong pl-3 text-muted-foreground">
      {children}
    </blockquote>
  ),
  code: ({ children, className }) => (
    <code className={cn('rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.85em] break-words', className)}>
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-md bg-muted p-3 text-[0.85em] [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th style={style} className="border-b border-border-strong px-2 py-1.5 font-semibold">
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border-b border-border px-2 py-1.5 align-top">
      {children}
    </td>
  ),
  hr: () => <hr className="border-border" />,
};

const textImage: Components['img'] = ({ alt }) => (alt ? <span>{alt}</span> : null);

const realImage: Components['img'] = ({ alt, src }) => {
  const url = safeExternalUrl(src);
  if (!url) return alt ? <span>{alt}</span> : null;
  return (
    <img
      src={url.href}
      alt={alt ?? ''}
      loading="lazy"
      referrerPolicy="no-referrer"
      className="max-h-80 max-w-full rounded-md"
    />
  );
};

/** Compact, safe Markdown for chat answers and briefings: no raw HTML, http(s) links only. */
export function Markdown({ children, allowImages = false, className }: MarkdownProps) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-2.5 text-sm leading-relaxed break-words', className)}>
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{ ...components, img: allowImages ? realImage : textImage }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
