import { BlockList, isIP } from 'node:net';

/**
 * The hosts that mean "this machine". A credential, or a request over plain http, is allowed only to
 * https or to one of these: nothing between the extension and the server can read it on the way.
 */
export const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether an address is https, or http to this machine: the only two a credential is sent over. */
export function isSecureOrLocal(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
}

/**
 * Where an address is, for deciding where a redirect may lead: this machine, a private network (the
 * private, shared, benchmarking, unique-local, site-local and link-local ranges, where a router's
 * page, a VPN's peers or a cloud metadata service answer), or elsewhere.
 */
export type AddressPlace = 'thisMachine' | 'privateNetwork' | 'elsewhere';

const NEARNESS: Readonly<Record<AddressPlace, number>> = {
  elsewhere: 2,
  privateNetwork: 1,
  thisMachine: 0,
};

/** IPv4-mapped IPv6 addresses (`::ffff:127.0.0.1`) are matched against the IPv4 ranges too. */
const THIS_MACHINE = new BlockList();
THIS_MACHINE.addSubnet('127.0.0.0', 8, 'ipv4');
THIS_MACHINE.addAddress('0.0.0.0', 'ipv4');
THIS_MACHINE.addAddress('::1', 'ipv6');
THIS_MACHINE.addAddress('::', 'ipv6');
// The deprecated IPv4-compatible form, `::127.0.0.1`.
THIS_MACHINE.addSubnet('::7f00:0', 104, 'ipv6');

const PRIVATE_NETWORK = new BlockList();
PRIVATE_NETWORK.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_NETWORK.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_NETWORK.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_NETWORK.addSubnet('169.254.0.0', 16, 'ipv4');
// Shared address space: carrier-grade NAT, Tailscale's peers, and one cloud's metadata service
// (100.100.100.200) are here.
PRIVATE_NETWORK.addSubnet('100.64.0.0', 10, 'ipv4');
// Benchmarking, which some networks use as private space.
PRIVATE_NETWORK.addSubnet('198.18.0.0', 15, 'ipv4');
PRIVATE_NETWORK.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_NETWORK.addSubnet('fe80::', 10, 'ipv6');
// Site-local, deprecated but still routed by some stacks.
PRIVATE_NETWORK.addSubnet('fec0::', 10, 'ipv6');
// NAT64 for local use only (RFC 8215), whose IPv4 part can sit anywhere in the address.
PRIVATE_NETWORK.addSubnet('64:ff9b:1::', 48, 'ipv6');

/** Where an IP address, as a resolver or a socket gives it (no brackets), is. */
export function placeOfAddress(address: string): AddressPlace {
  const bare = address.replace(/%.*$/u, '');
  const family = isIP(bare) === 6 ? 'ipv6' : 'ipv4';

  if (THIS_MACHINE.check(bare, family)) {
    return 'thisMachine';
  }

  if (PRIVATE_NETWORK.check(bare, family)) {
    return 'privateNetwork';
  }

  const embedded = family === 'ipv6' ? embeddedIpv4(bare) : undefined;

  return embedded === undefined ? 'elsewhere' : placeOfAddress(embedded);
}

/**
 * The IPv4 address that NAT64 (`64:ff9b::/96`) or 6to4 (`2002::/16`) carries inside an IPv6 one,
 * where the packet ends up: `64:ff9b::a00:1` reaches 10.0.0.1.
 */
function embeddedIpv4(address: string): string | undefined {
  const words = ipv6Words(address);

  if (words === undefined) {
    return undefined;
  }

  const isNat64 = words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((w) => !w);
  const at = isNat64 ? 6 : words[0] === 0x2002 ? 1 : undefined;

  if (at === undefined) {
    return undefined;
  }

  const [high = 0, low = 0] = words.slice(at, at + 2);

  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

/** The eight 16-bit words of a valid IPv6 address, a trailing dotted IPv4 part included. */
function ipv6Words(address: string): number[] | undefined {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/u.exec(address);
  const hex = dotted
    ? address.slice(0, dotted.index) +
      [(Number(dotted[1]) << 8) | Number(dotted[2]), (Number(dotted[3]) << 8) | Number(dotted[4])]
        .map((word) => word.toString(16))
        .join(':')
    : address;
  const [head = '', tail] = hex.split('::');
  const part = (text: string): number[] =>
    text === '' ? [] : text.split(':').map((word) => parseInt(word, 16));
  const start = part(head);
  const end = tail === undefined ? [] : part(tail);
  const words = [...start, ...Array<number>(8 - start.length - end.length).fill(0), ...end];

  return words.length === 8 && words.every((word) => Number.isInteger(word)) ? words : undefined;
}

/**
 * Where a URL's host is, when that can be told without resolving it: an IP address in any spelling
 * the URL parser accepts (it writes them all one way), or `localhost` and the names under it, which
 * RFC 6761 reserves for this machine. Any other name is not known until it is resolved.
 */
export function placeOfHost(hostname: string): AddressPlace | undefined {
  const host = hostname
    .replace(/^\[(.*)\]$/u, '$1')
    .replace(/\.$/u, '')
    .toLowerCase();

  if (host === 'localhost' || host.endsWith('.localhost')) {
    return 'thisMachine';
  }

  return isIP(host) === 0 ? undefined : placeOfAddress(host);
}

/**
 * Whether a redirect from a chain bound to `bound` may lead to an address in `next`: never nearer.
 * A registry elsewhere could otherwise have the host send a GET to any port and path of the user's
 * machine, dev container or private network, which a registry the user runs there never needs; one
 * on this machine or a private network may lead anywhere.
 */
export function mayLeadTo(bound: AddressPlace, next: AddressPlace): boolean {
  return NEARNESS[next] >= NEARNESS[bound];
}

/**
 * What a chain is bound to once it has reached `next`: the farther of the two. A chain that has
 * left for elsewhere never comes back nearer, so a registry on a private network that hands the
 * request to a host elsewhere has not handed that host its network.
 */
export function farther(bound: AddressPlace | undefined, next: AddressPlace): AddressPlace;
export function farther(
  bound: AddressPlace | undefined,
  next: AddressPlace | undefined,
): AddressPlace | undefined;
export function farther(
  bound: AddressPlace | undefined,
  next: AddressPlace | undefined,
): AddressPlace | undefined {
  if (bound === undefined || next === undefined) {
    return next ?? bound;
  }

  return NEARNESS[next] > NEARNESS[bound] ? next : bound;
}
