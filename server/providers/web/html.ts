/**
 * Rewrites untrusted HTML into a small, well-formed document before any DOM is built.
 *
 * DOM parsing and Readability run synchronously, so no timeout can stop them: a 55 kB page of nested
 * `<div>`s keeps Readability busy for minutes. This single linear pass bounds depth, element count
 * and text size, and drops scripts, styles, comments, menus and elements hidden from a reader.
 */

export interface NormalizedHtml {
  html: string;
  /** Raw contents of the `application/ld+json` scripts. */
  jsonLd: string[];
  /** True when the page was longer than what is kept. */
  truncated: boolean;
}

const MAX_DEPTH = 40;
const MAX_ELEMENTS = 8_000;
const MAX_TEXT = 300_000;
const MAX_HEAD_TAGS = 150;
const MAX_JSONLD_BLOCKS = 20;
const MAX_JSONLD_LENGTH = 200_000;

const words = (list: string) => new Set(list.split(' '));

const byName = <T>(entries: Record<string, T>) => new Map(Object.entries(entries));

const VOID = words('area base br col embed hr img input keygen link meta param source track wbr');
const RAW = words('script style textarea title xmp iframe noembed noframes noscript');
/** Removed together with everything inside. */
const DROP = words(
  'svg math object applet canvas video audio select datalist template map nav footer aside button',
);
/** Emitted; any other element is unwrapped (its content stays). */
const KEEP = words(
  'main article section div p span a ul ol li dl dt dd h1 h2 h3 h4 h5 h6 table thead tbody tfoot tr td th ' +
    'caption blockquote figure figcaption em strong b i u small br hr time address abbr cite q sup sub ' +
    'mark code pre header summary details center label',
);
const BLOCK = words(
  'address article aside blockquote caption center dd details div dl dt fieldset figcaption figure footer ' +
    'form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul',
);
const INLINE = words('a abbr b cite code em i label mark q small span strong sub sup time u');
const CONTAINERS = words('ul ol menu dl table');

/** Elements whose end tag may be left out: what closes them. */
const IMPLIED = byName<{ closes: Set<string>; within: Set<string> }>({
  li: { closes: words('li'), within: words('ul ol menu') },
  dt: { closes: words('dt dd'), within: words('dl') },
  dd: { closes: words('dt dd'), within: words('dl') },
  tr: { closes: words('tr'), within: words('table thead tbody tfoot') },
  td: { closes: words('td th'), within: words('tr table') },
  th: { closes: words('td th'), within: words('tr table') },
  thead: { closes: words('thead tbody tfoot'), within: words('table') },
  tbody: { closes: words('thead tbody tfoot'), within: words('table') },
  tfoot: { closes: words('thead tbody tfoot'), within: words('table') },
});
const PARENT_ENDS = byName<Set<string>>({
  li: words('ul ol menu'),
  dt: words('dl'),
  dd: words('dl'),
  tr: words('table thead tbody tfoot'),
  td: words('tr table thead tbody tfoot'),
  th: words('tr table thead tbody tfoot'),
  p: words('div section article main body td li blockquote'),
});

const WANTED = words('hidden aria-hidden style class id type name property content itemprop open');

/** Not `opacity:0`: page builders write it on every section that fades in while the visitor scrolls. */
const HIDDEN_STYLE =
  /display:none|visibility:(?:hidden|collapse)|font-size:0(?:\.0*)?(?![.\d])|(?:left|top|right|bottom|text-indent|margin-left|margin-top):-\d{4,}|clip:rect\(0|clip-path:inset\((?:50|100)%|color:transparent/;
const HIDDEN_CLASS = /(?:^|\s)(?:sr-only|visually-hidden|visuallyhidden|screen-reader-text)(?:\s|$)/;

function isHidden(name: string, attrs: Map<string, string>): boolean {
  const hidden = attrs.get('hidden');
  if (hidden !== undefined && hidden.toLowerCase() !== 'until-found') return true;
  if (attrs.get('aria-hidden')?.trim().toLowerCase() === 'true') return true;
  if (name === 'dialog' && !attrs.has('open')) return true;
  const style = attrs.get('style')?.slice(0, 2000).replace(/\s+/g, '').toLowerCase();
  if (
    style &&
    (HIDDEN_STYLE.test(style) ||
      (/(?:^|;)(?:max-)?height:0(?:px)?(?:;|!|$)/.test(style) && style.includes('overflow:hidden')))
  ) {
    return true;
  }
  return HIDDEN_CLASS.test(attrs.get('class')?.slice(0, 500) ?? '');
}

interface Tag {
  name: string;
  attrs: Map<string, string>;
  selfClosing: boolean;
  end: number;
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\n' || c === '\t' || c === '\f' || c === '\r';

/** Reads `name attr="..." ...>` starting at the tag name. Undefined when the tag never ends. */
function readTag(source: string, from: number): Tag | undefined {
  const n = source.length;
  let i = from;
  const until = (stop: (c: string) => boolean) => {
    while (i < n && !stop(source[i] as string)) i++;
  };
  const skipSpace = () => {
    while (i < n && isSpace(source[i])) i++;
  };

  until((c) => isSpace(c) || c === '/' || c === '>');
  const name = source.slice(from, i).toLowerCase();
  const attrs = new Map<string, string>();
  let selfClosing = false;

  while (i < n) {
    skipSpace();
    const c = source[i];
    if (c === '>') return { name, attrs, selfClosing, end: i + 1 };
    if (c === '/') {
      selfClosing = source[i + 1] === '>';
      i++;
      continue;
    }
    if (i >= n) break;
    const start = i++;
    until((ch) => isSpace(ch) || ch === '/' || ch === '>' || ch === '=');
    const attr = source.slice(start, Math.min(i, start + 40)).toLowerCase();
    skipSpace();
    let value = '';
    if (source[i] === '=') {
      i++;
      skipSpace();
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        const close = source.indexOf(quote, i + 1);
        if (close < 0) return undefined;
        value = source.slice(i + 1, Math.min(close, i + 1 + 4000));
        i = close + 1;
      } else {
        const valueStart = i;
        until((ch) => isSpace(ch) || ch === '>');
        value = source.slice(valueStart, Math.min(i, valueStart + 4000));
      }
    }
    if (WANTED.has(attr) && !attrs.has(attr)) attrs.set(attr, value);
  }
  return undefined;
}

// An `&` that is not a complete reference is escaped: the parser's handling of those is quadratic.
const escapeText = (text: string) =>
  text
    .replace(/&(?!(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
const escapeAttr = (value: string) => escapeText(value).replace(/"/g, '&quot;');

const attribute = (attrs: Map<string, string>, name: string, max: number) => {
  const value = attrs.get(name);
  return value ? ` ${name}="${escapeAttr(value.slice(0, max))}"` : '';
};

interface Skip {
  name: string;
  depth: number;
  /** Lists and tables opened inside the skipped element. */
  nested: number;
}

export function normalizeHtml(input: string): NormalizedHtml {
  const source = input.replaceAll('\0', '');
  const head: string[] = [];
  const body: string[] = [];
  const jsonLd: string[] = [];
  const stack: string[] = [];
  let skip: Skip | undefined;
  let elements = 0;
  let textLength = 0;
  let titled = false;
  let truncated = false;

  const popTo = (index: number) => {
    while (stack.length > index) body.push(`</${stack.pop()}>`);
  };

  const closeImplied = (name: string) => {
    if (BLOCK.has(name)) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i] === 'p') {
          popTo(i);
          break;
        }
        if (!INLINE.has(stack[i] as string)) break;
      }
    }
    const rule = IMPLIED.get(name);
    if (!rule) return;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (rule.closes.has(stack[i] as string)) {
        popTo(i);
        break;
      }
      if (rule.within.has(stack[i] as string)) break;
    }
  };

  const text = (raw: string) => {
    if (skip || !raw) return;
    const room = MAX_TEXT - textLength;
    if (room <= 0) {
      truncated = true;
      return;
    }
    if (raw.length > room) truncated = true;
    const escaped = escapeText(raw.slice(0, room));
    // the escaped length is what the parser will have to work through
    textLength += escaped.length;
    body.push(escaped);
  };

  const lineBreak = () => {
    if (textLength < MAX_TEXT) text('\n');
  };

  const open = (tag: Tag) => {
    const { name, attrs } = tag;
    if (skip) {
      const closedByThis =
        skip.nested === 0 &&
        ((skip.name === 'p' && BLOCK.has(name)) || (IMPLIED.get(skip.name)?.closes.has(name) ?? false));
      if (!closedByThis) {
        if (CONTAINERS.has(name)) skip.nested++;
        if (name === skip.name) skip.depth++;
        return;
      }
      skip = undefined;
    }
    if (name === 'meta') {
      if (head.length < MAX_HEAD_TAGS) {
        head.push(
          `<meta${attribute(attrs, 'name', 80)}${attribute(attrs, 'property', 80)}${attribute(attrs, 'itemprop', 80)}${attribute(attrs, 'content', 2000)}>`,
        );
      }
      return;
    }
    if (name !== 'html' && name !== 'body' && (DROP.has(name) || isHidden(name, attrs))) {
      // only foreign content can close itself
      const empty = VOID.has(name) || (tag.selfClosing && (name === 'svg' || name === 'math'));
      if (!empty) {
        closeImplied(name);
        skip = { name, depth: 1, nested: 0 };
      }
      return;
    }
    closeImplied(name);
    if (name === 'br' || name === 'hr') {
      lineBreak();
    } else if (KEEP.has(name) && stack.length < MAX_DEPTH && elements < MAX_ELEMENTS) {
      elements++;
      stack.push(name);
      body.push(`<${name}${attribute(attrs, 'class', 100)}${attribute(attrs, 'id', 100)}>`);
    } else if (BLOCK.has(name)) {
      lineBreak();
    }
  };

  const close = (name: string) => {
    if (skip) {
      if (CONTAINERS.has(name) && skip.nested > 0) {
        skip.nested--;
        if (name !== skip.name) return;
      }
      if (name === skip.name) {
        if (--skip.depth === 0) skip = undefined;
        return;
      }
      if (skip.nested > 0 || skip.depth > 1 || !PARENT_ENDS.get(skip.name)?.has(name)) return;
      skip = undefined;
    }
    const index = stack.lastIndexOf(name);
    if (index >= 0) popTo(index);
    else if (BLOCK.has(name)) lineBreak();
  };

  const n = source.length;
  let i = 0;
  const skipPast = (needle: string, from: number) => {
    const at = source.indexOf(needle, from);
    return at < 0 ? n : at + needle.length;
  };

  while (i < n) {
    const lt = source.indexOf('<', i);
    if (lt < 0) {
      text(source.slice(i));
      break;
    }
    if (lt > i) text(source.slice(i, lt));
    const next = source[lt + 1] ?? '';
    if (source.startsWith('<!--', lt)) {
      i = skipPast('-->', lt + 4);
    } else if (next === '!' || next === '?') {
      i = skipPast('>', lt + 2);
    } else if (next === '/') {
      if (/[a-zA-Z]/.test(source[lt + 2] ?? '')) {
        const tag = readTag(source, lt + 2);
        // as for a start tag below; reading on from the next `>` would rescan the page every time
        if (!tag) break;
        close(tag.name);
        i = tag.end;
      } else {
        i = skipPast('>', lt + 2);
      }
    } else if (/[a-zA-Z]/.test(next)) {
      const tag = readTag(source, lt + 1);
      // a tag that never ends swallows the rest of the page
      if (!tag) break;
      i = tag.end;
      if (tag.name === 'plaintext') break;
      if (!RAW.has(tag.name)) {
        open(tag);
        continue;
      }
      const end = new RegExp(`</${tag.name}(?=[\\s/>])`, 'gi');
      end.lastIndex = i;
      const found = end.exec(source);
      const content = source.slice(i, found ? found.index : n);
      i = found ? skipPast('>', found.index) : n;
      if (tag.name === 'script' && tag.attrs.get('type')?.trim().toLowerCase() === 'application/ld+json') {
        if (jsonLd.length < MAX_JSONLD_BLOCKS && content.length <= MAX_JSONLD_LENGTH) jsonLd.push(content);
      } else if (tag.name === 'title' && !titled && !skip) {
        titled = true;
        head.push(`<title>${escapeText(content.slice(0, 500))}</title>`);
      }
    } else {
      text('<');
      i = lt + 1;
    }
  }
  popTo(0);
  return {
    html: `<!DOCTYPE html><html><head>${head.join('')}</head><body>${body.join('')}</body></html>`,
    jsonLd,
    truncated,
  };
}
