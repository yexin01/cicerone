/**
 * What can honestly be read from a link, by where it points. Said before the traveler sends it, so
 * that nobody expects a post behind a login wall to have been read.
 */

export interface PlatformNote {
  platform: string;
  /** `login_wall`: only a link preview is public, so the caption or a screenshot is what works. */
  kind: 'login_wall' | 'partial' | 'maps_export';
  message: string;
}

const LOGIN_WALLS: ReadonlyArray<[host: RegExp, name: string]> = [
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.watch)$/, 'Facebook'],
  [/(^|\.)threads\.(net|com)$/, 'Threads'],
  [/(^|\.)linkedin\.com$/, 'LinkedIn'],
];

const PARTIAL: ReadonlyArray<[host: RegExp, name: string, message: string]> = [
  [
    /(^|\.)tiktok\.com$/,
    'TikTok',
    'Only the caption and title of a TikTok are read, not the video. For places shown on screen, add screenshots too.',
  ],
  [
    /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/,
    'YouTube',
    'The AI may watch the video. If it cannot, only the title and description are read.',
  ],
  [
    /(^|\.)(reddit\.com|redd\.it)$/,
    'Reddit',
    'Reddit shares only the post title, not the comments. Paste the comments you want read.',
  ],
  [/(^|\.)(x\.com|twitter\.com)$/, 'X', 'Only the text of the post is read.'],
  [/(^|\.)booking\.com$/, 'Booking.com', blockedListing('Booking.com')],
  [
    /(^|\.)airbnb\.[a-z.]{2,8}$/,
    'Airbnb',
    'Airbnb often blocks automated reading, and its links do not name the place. A screenshot of the listing works better.',
  ],
  [/(^|\.)tripadvisor\.[a-z.]{2,8}$/, 'Tripadvisor', blockedListing('Tripadvisor')],
  [/(^|\.)getyourguide\.[a-z.]{2,8}$/, 'GetYourGuide', blockedListing('GetYourGuide')],
  [/(^|\.)viator\.com$/, 'Viator', blockedListing('Viator')],
];

function blockedListing(name: string): string {
  return `${name} often blocks automated reading, so only the name in the link may be picked up.`;
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

const MAPS_LIST = /\/placelists\/|!11m\d!2s/;
/** One place opened from a list: its link holds the list too, and reads like any other place. */
const MAPS_PLACE = /\/maps\/place\/[^@/]/;
const CUSTOM_MAP = /^\/maps\/d\//;

export function platformNote(url: string): PlatformNote | null {
  const parsed = parse(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (/(^|\.)google\./.test(host)) {
    if (CUSTOM_MAP.test(parsed.pathname)) {
      return {
        platform: 'Google My Maps',
        kind: 'maps_export',
        message:
          'Custom maps cannot be read from a link. Download the map from its menu (tick “Export as KML”) and add the file here, or paste the names.',
      };
    }
    if (MAPS_LIST.test(url) && !MAPS_PLACE.test(parsed.pathname)) {
      return {
        platform: 'Google Maps',
        kind: 'maps_export',
        message:
          'Saved lists cannot be read from a link. Export them with Google Takeout and add the file here, or paste the names.',
      };
    }
  }
  const wall = LOGIN_WALLS.find(([pattern]) => pattern.test(host));
  if (wall) {
    return {
      platform: wall[1],
      kind: 'login_wall',
      message: `${wall[1]} shows apps like this one only a preview of a post. For every place in it, paste the caption or add a screenshot.`,
    };
  }
  const partial = PARTIAL.find(([pattern]) => pattern.test(host));
  return partial ? { platform: partial[1], kind: 'partial', message: partial[2] } : null;
}

/**
 * The limit to repeat on a result. A sign-in wall has its own callout there, and for a video the
 * server says whether it could watch it.
 */
export function readLimit(url: string): string | undefined {
  const note = platformNote(url);
  if (!note || note.kind === 'login_wall' || note.platform === 'YouTube') return undefined;
  return note.message;
}

/** A Google Maps link, short or long. The server finds the place in it, and reads any number at once. */
export function isMapsLink(url: string): boolean {
  const { hostname = '', pathname = '' } = parse(url) ?? {};
  if (/^(?:maps\.app\.goo\.gl|share\.google)$/.test(hostname)) return true;
  if (/^goo\.gl\/maps\/|^g\.co\/kgs\//.test(`${hostname}${pathname}`)) return true;
  return (
    /^maps\.google\./.test(hostname) || (/^(?:www\.)?google\./.test(hostname) && /^\/maps\b/.test(pathname))
  );
}

export const isLoginWalled = (url: string): boolean => platformNote(url)?.kind === 'login_wall';
