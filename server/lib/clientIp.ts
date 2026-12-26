/** Azure's gateway, for one, writes the port as well, and that is another one for every connection. */
const withoutPort = (entry: string) =>
  entry.replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1').replace(/^\[(.+)\](?::\d+)?$/, '$1');

/**
 * The address that identifies a client for rate limiting.
 *
 * Forwarding headers are written by whoever sends the request, so they count only when proxies we
 * run sit in front of the server: with `trustedHops` such proxies, the entry that many places from
 * the right of `X-Forwarded-For` is the address our outermost proxy observed. Anything further left
 * is client-supplied and ignored.
 */
export function resolveClientIp(opts: {
  forwardedFor?: string | null;
  socketAddress?: string;
  trustedHops: number;
}): string {
  const { forwardedFor, socketAddress, trustedHops } = opts;
  if (trustedHops > 0 && forwardedFor) {
    const chain = forwardedFor
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    // a chain shorter than the number of proxies did not come through them: use the socket
    const observed = chain.length >= trustedHops ? chain[chain.length - trustedHops] : undefined;
    if (observed) return withoutPort(observed).slice(0, 64);
  }
  return (socketAddress || 'unknown').slice(0, 64);
}

/** `TRUST_PROXY`: unset/0 = directly exposed, `1`/`true` = one reverse proxy, `n` = n proxies. */
export function parseTrustedHops(raw: string | undefined): number {
  const value = raw?.trim().toLowerCase();
  if (!value) return 0;
  if (['true', 'yes', 'on'].includes(value)) return 1;
  const hops = Number(value);
  return Number.isInteger(hops) && hops > 0 ? Math.min(hops, 5) : 0;
}
