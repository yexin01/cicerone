/** HTML to title, metadata, travel-related JSON-LD and readable text. Never returns markup. */
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { clip } from '../../lib/prompt.ts';
import { normalizeHtml } from './html.ts';
import { cleanText, oneLine } from './text.ts';
import { publicHttpUrl } from './urlGuard.ts';

/** A "50 things to see" article runs to about twice this; its first places are what matters most. */
export const MAX_PAGE_TEXT = 40_000;

export interface ExtractedPage {
  title?: string;
  description?: string;
  siteName?: string;
  author?: string;
  imageUrl?: string;
  structured: Array<Record<string, unknown>>;
  text: string;
  /** The page had more text than what is kept. */
  truncated: boolean;
}

/** The part of the DOM used here; the server project has no DOM types. */
interface DomNode {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<DomNode>;
}
interface DomElement extends DomNode {
  getAttribute(name: string): string | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): Iterable<DomElement>;
}
interface DomDocument extends DomElement {
  body: DomElement;
  documentElement: { normalize(): void };
}

const BLOCKS = new Set(
  'ADDRESS ARTICLE BLOCKQUOTE BR CAPTION DD DETAILS DIV DL DT FIGCAPTION FIGURE H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN OL P PRE SECTION SUMMARY TABLE TD TH TR UL'.split(
    ' ',
  ),
);

/** Text of a subtree with line breaks between blocks. Iterative, so depth cannot overflow. */
function textOf(root: DomNode): string {
  const out: string[] = [];
  const todo: (DomNode | string)[] = [root];
  for (let node = todo.pop(); node !== undefined; node = todo.pop()) {
    if (typeof node === 'string') out.push(node);
    else if (node.nodeType === 3) out.push(node.textContent ?? '');
    else if (node.nodeType === 1) {
      if (BLOCKS.has(node.nodeName.toUpperCase())) {
        out.push('\n');
        todo.push('\n');
      }
      // the DOM library rebuilds this list on every access: read it once
      const children = node.childNodes;
      for (let i = children.length - 1; i >= 0; i--) todo.push(children[i] as DomNode);
    }
  }
  return cleanText(out.join(''));
}

/* JSON-LD --------------------------------------------------------------------------------------- */

const RELEVANT =
  /^(?:Place|TouristAttraction|TouristDestination|LandmarksOrHistoricalBuildings|Beach|Park|Hotel|Hostel|BedAndBreakfast|Resort|VacationRental|Bakery|Winery|Brewery|BarOrPub|CafeOrCoffeeShop|FoodEstablishment|ItemList|Article|NewsArticle|BlogPosting|[A-Za-z]{0,40}(?:Business|Store|Restaurant|Museum|Gallery|Event))$/;
const CHILDREN = ['@graph', 'itemListElement', 'item', 'mainEntity', 'about', 'location', 'containsPlace'];
const SKIPPED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'articleBody',
  'review',
  'reviews',
  'comment',
]);
const MAX_NODES = 30;
const MAX_STRUCTURED_CHARS = 30_000;

/** A bounded, cleaned copy of a JSON value. `budget` is shared by the whole page. */
function copy(value: unknown, depth: number, budget: { chars: number }): unknown {
  if (budget.chars <= 0 || depth > 4) return undefined;
  if (typeof value === 'string') {
    const text = clip(cleanText(clip(value, 2000)), 500);
    budget.chars -= text.length;
    return text;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    budget.chars -= 8;
    return value;
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => copy(v, depth + 1, budget));
  if (typeof value !== 'object' || value === null) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value).slice(0, 30)) {
    if (SKIPPED_KEYS.has(key) || key.length > 60) continue;
    budget.chars -= key.length;
    out[key] = copy(child, depth + 1, budget);
  }
  return out;
}

function collect(
  node: unknown,
  depth: number,
  budget: { chars: number; visits: number },
  out: Array<Record<string, unknown>>,
): void {
  if (depth > 8 || out.length >= MAX_NODES || budget.visits-- <= 0) return;
  if (Array.isArray(node)) {
    for (const child of node.slice(0, 100)) collect(child, depth + 1, budget, out);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const record = node as Record<string, unknown>;
  const types = ([] as unknown[]).concat(record['@type'] ?? []);
  if (types.some((t) => typeof t === 'string' && RELEVANT.test(t)) && budget.chars > 0) {
    out.push(copy(record, 0, budget) as Record<string, unknown>);
  }
  for (const key of CHILDREN) {
    if (Object.hasOwn(record, key)) collect(record[key], depth + 1, budget, out);
  }
}

export function structuredData(blocks: readonly string[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const budget = { chars: MAX_STRUCTURED_CHARS, visits: 2000 };
  for (const block of blocks) {
    try {
      collect(JSON.parse(block), 0, budget, out);
    } catch {
      // a broken block is common and says nothing about the others
    }
  }
  return out;
}

const stringAt = (value: unknown): string | undefined => {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  if (typeof first === 'string') return first;
  if (typeof first !== 'object' || first === null) return undefined;
  const record = first as Record<string, unknown>;
  return stringAt(typeof record.url === 'string' ? record.url : record.name);
};

/* Page ------------------------------------------------------------------------------------------ */

function readable(document: DomDocument): { text: string; byline?: string } {
  const body = textOf(document.body);
  try {
    // Readability rearranges the document, so everything else is read before this
    const article = new Readability(document, {
      serializer: (element) => element as unknown,
      disableJSONLD: true,
      charThreshold: 200,
      maxElemsToParse: 20_000,
    }).parse();
    const main = article?.content ? textOf(article.content as DomNode) : '';
    const byline = typeof article?.byline === 'string' ? article.byline : undefined;
    // on list pages Readability can settle on a single entry: then the whole body is better
    const useful = main.length >= 250 && main.length >= body.length * 0.25;
    return { text: useful ? main : body, byline };
  } catch {
    return { text: body };
  }
}

export function extractPage(html: string, url: string): ExtractedPage {
  const normalized = normalizeHtml(html);
  const { document } = parseHTML(normalized.html) as unknown as { document: DomDocument };
  // the parser makes one text node per entity, which turns any walk over them quadratic
  document.documentElement.normalize();

  const meta = new Map<string, string>();
  for (const tag of document.querySelectorAll('meta')) {
    const key = (tag.getAttribute('property') ?? tag.getAttribute('name') ?? tag.getAttribute('itemprop'))
      ?.trim()
      .toLowerCase();
    const content = tag.getAttribute('content')?.trim();
    if (key && content && !meta.has(key)) meta.set(key, content);
  }
  const first = (...keys: string[]) => keys.map((k) => meta.get(k)).find(Boolean);
  const structured = structuredData(normalized.jsonLd);
  const fromData = (key: string) => structured.map((s) => stringAt(s[key])).find(Boolean);
  const pageTitle = document.querySelector('title')?.textContent ?? undefined;
  const { text, byline } = readable(document);

  const author = [
    meta.get('author'),
    meta.get('article:author'),
    fromData('author'),
    byline,
    meta.get('twitter:creator'),
  ]
    // some sites put a profile address where the name belongs
    .find((a) => a && !/^https?:/i.test(a));
  const image = first('og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src', 'image');

  return {
    title: oneLine(first('og:title', 'twitter:title') ?? fromData('headline') ?? pageTitle, 300),
    description: oneLine(first('og:description', 'twitter:description', 'description'), 600),
    siteName: oneLine(first('og:site_name', 'application-name'), 100),
    author: oneLine(author, 120),
    imageUrl: publicHttpUrl(image ?? fromData('image'), url),
    structured,
    text: clip(text, MAX_PAGE_TEXT),
    truncated: normalized.truncated || text.length > MAX_PAGE_TEXT,
  };
}
