/** Which IP addresses the page fetcher may connect to: public unicast only. */
import { BlockList, isIP } from 'node:net';

const blockedV4 = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT, includes some cloud metadata services
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link local, includes 169.254.169.254
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedV4.addSubnet(network, bits, 'ipv4');
}
// the Azure platform address sits in an otherwise public range
blockedV4.addAddress('168.63.129.16', 'ipv4');

// IPv6 is allow-listed: global unicast only, minus the special blocks inside it. Loopback, link local,
// unique local, IPv4-mapped and NAT64 addresses all fall outside 2000::/3.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const specialV6 = new BlockList();
for (const [network, bits] of [
  ['2001::', 23], // includes Teredo and benchmarking
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4 embeds an arbitrary IPv4 address
  ['3fff::', 20],
] as const) {
  specialV6.addSubnet(network, bits, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  // a zone id ("fe80::1%eth0") only ever names a local interface
  if (address.includes('%')) return false;
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !specialV6.check(address, 'ipv6');
  return false;
}
