/**
 * How fast an open map server may be asked. The public ones allow a whole application about one
 * request per second; a server that the owner runs or pays for has no such rule.
 */
export interface Pace {
  concurrency: number;
  minIntervalMs: number;
  /** Beyond this many waiting requests an answer would come too late to matter. */
  maxWaiting: number;
}

/** Whose servers are public, with all hosts below these names. */
const PUBLIC_SERVERS =
  'komoot.io openstreetmap.org openstreetmap.de openstreetmap.fr overpass-api.de kumi.systems private.coffee project-osrm.org'.split(
    ' ',
  );

const OWN_SERVER: Pace = { concurrency: 8, minIntervalMs: 0, maxWaiting: 200 };

/** `polite` for a public server, wherever its address comes from; no waiting for any other. */
export function paceFor(url: string, polite: Pace): Pace {
  const host = URL.canParse(url) ? new URL(url).hostname : '';
  return PUBLIC_SERVERS.some((name) => host === name || host.endsWith(`.${name}`)) ? polite : OWN_SERVER;
}
