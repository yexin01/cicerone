/*
 * What jsdom lacks and the kit needs, plus controls for tests. `src/test/setup.ts` installs it for
 * every web test and resets it afterwards; tests import the controls from here.
 */

interface Device {
  width: number;
  height: number;
  colorScheme: 'light' | 'dark';
  reducedMotion: boolean;
  pointer: 'fine' | 'coarse';
}

const defaults: Device = {
  width: 1024,
  height: 768,
  colorScheme: 'light',
  reducedMotion: false,
  pointer: 'fine',
};
const device: Device = { ...defaults };

function evaluateFeature(feature: string): boolean {
  const [rawName = '', rawValue = ''] = feature.replace(/[()]/g, '').split(':');
  const name = rawName.trim();
  const value = rawValue.trim();
  const pixels = () => parseFloat(value) * (value.endsWith('em') ? 16 : 1);
  switch (name) {
    case 'min-width':
      return device.width >= pixels();
    case 'max-width':
      return device.width <= pixels();
    case 'min-height':
      return device.height >= pixels();
    case 'max-height':
      return device.height <= pixels();
    case 'orientation':
      return value === (device.width > device.height ? 'landscape' : 'portrait');
    case 'prefers-color-scheme':
      return value === device.colorScheme;
    case 'prefers-reduced-motion':
      return (value === 'reduce') === device.reducedMotion;
    case 'pointer':
      return value === device.pointer;
    case 'hover':
      return (value === 'hover') === (device.pointer === 'fine');
    default:
      return false;
  }
}

function evaluate(query: string): boolean {
  return query
    .split(',')
    .some((part) => (part.match(/\([^)]*\)/g) ?? []).every((feature) => evaluateFeature(feature)));
}

const mediaLists = new Set<MediaList>();

class MediaList extends EventTarget {
  readonly media: string;
  onchange: ((event: Event) => void) | null = null;
  private last: boolean;
  constructor(media: string) {
    super();
    this.media = media;
    this.last = evaluate(media);
  }
  get matches(): boolean {
    return evaluate(this.media);
  }
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    mediaLists.add(this);
    super.addEventListener(type, listener);
  }
  addListener(listener: () => void): void {
    this.addEventListener('change', listener);
  }
  removeListener(listener: () => void): void {
    this.removeEventListener('change', listener);
  }
  refresh(): void {
    const next = evaluate(this.media);
    if (next === this.last) return;
    this.last = next;
    const event = Object.assign(new Event('change'), { matches: next, media: this.media });
    this.onchange?.(event);
    this.dispatchEvent(event);
  }
}

function update(patch: Partial<Device>): void {
  Object.assign(device, patch);
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: device.width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: device.height });
  for (const list of mediaLists) list.refresh();
}

/** Resize the window: media queries, `resize` listeners and `innerWidth` follow. Wrap in `act`. */
export function setViewport(width: number, height = device.height): void {
  update({ width, height });
  window.dispatchEvent(new Event('resize'));
}

export function setColorScheme(colorScheme: 'light' | 'dark'): void {
  update({ colorScheme });
}

export function setReducedMotion(reducedMotion: boolean): void {
  update({ reducedMotion });
}

export function setPointer(pointer: 'fine' | 'coarse'): void {
  update({ pointer });
}

const resizeObservers = new Set<StubResizeObserver>();

class StubResizeObserver implements ResizeObserver {
  readonly targets = new Set<Element>();
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element): void {
    this.targets.add(target);
    resizeObservers.add(this);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.targets.clear();
    resizeObservers.delete(this);
  }
  report(target: Element, width: number, height: number): void {
    const box = [{ inlineSize: width, blockSize: height }];
    const entry: ResizeObserverEntry = {
      target,
      contentRect: new DOMRect(0, 0, width, height),
      borderBoxSize: box,
      contentBoxSize: box,
      devicePixelContentBoxSize: box,
    };
    this.callback([entry], this);
  }
}

/** Tells every `ResizeObserver` watching `target` that it now has this size. Wrap in `act`. */
export function resizeElement(target: Element, width: number, height: number): void {
  for (const observer of resizeObservers) {
    if (observer.targets.has(target)) observer.report(target, width, height);
  }
}

const intersectionObservers = new Set<StubIntersectionObserver>();

class StubIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = '0px';
  readonly scrollMargin = '0px';
  readonly thresholds = [0];
  readonly targets = new Set<Element>();
  private readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element): void {
    this.targets.add(target);
    intersectionObservers.add(this);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.targets.clear();
    intersectionObservers.delete(this);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  report(target: Element, isIntersecting: boolean): void {
    const rect = target.getBoundingClientRect();
    this.callback(
      [
        {
          target,
          isIntersecting,
          intersectionRatio: isIntersecting ? 1 : 0,
          boundingClientRect: rect,
          intersectionRect: rect,
          rootBounds: null,
          time: 0,
        },
      ],
      this,
    );
  }
}

/** Scrolls `target` into or out of view as far as `IntersectionObserver` is concerned. */
export function intersectElement(target: Element, isIntersecting: boolean): void {
  for (const observer of intersectionObservers) {
    if (observer.targets.has(target)) observer.report(target, isIntersecting);
  }
}

function define(target: object, name: string, value: unknown): void {
  if (name in target) return;
  Object.defineProperty(target, name, { configurable: true, writable: true, value });
}

/** Safe to call more than once. */
export function installDomEnvironment(): void {
  if (typeof window === 'undefined') return;
  // jsdom's own matchMedia cannot be steered, so it is replaced
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => new MediaList(query),
  });
  define(window, 'ResizeObserver', StubResizeObserver);
  define(window, 'IntersectionObserver', StubIntersectionObserver);
  // jsdom defines this one only to log "not implemented"
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: () => undefined });
  define(Element.prototype, 'scrollIntoView', () => undefined);
  define(Element.prototype, 'scrollTo', () => undefined);

  const dialog = window.HTMLDialogElement.prototype;
  define(dialog, 'show', function show(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  define(dialog, 'showModal', function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  define(dialog, 'close', function close(this: HTMLDialogElement, returnValue?: string) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    if (returnValue !== undefined) this.returnValue = returnValue;
    queueMicrotask(() => this.dispatchEvent(new Event('close')));
  });

  // jsdom hides `[popover]` elements, so showing one has to override that for role queries to see it
  define(HTMLElement.prototype, 'showPopover', function showPopover(this: HTMLElement) {
    this.style.display = 'block';
  });
  define(HTMLElement.prototype, 'hidePopover', function hidePopover(this: HTMLElement) {
    this.style.removeProperty('display');
  });
}

/** Back to a 1024x768, light, motion-friendly device with no observers. */
export function resetDomEnvironment(): void {
  if (typeof window === 'undefined') return;
  update(defaults);
  mediaLists.clear();
  resizeObservers.clear();
  intersectionObservers.clear();
}
