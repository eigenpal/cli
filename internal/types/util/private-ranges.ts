/**
 * Address ranges no code step, webhook or outbound call may reach: not a
 * single public receiver (loopback, private, link-local and cloud metadata,
 * carrier-grade NAT, IETF protocol assignments, benchmarking, documentation,
 * multicast and reserved), and IPv6 forms that carry an IPv4 destination
 * (NAT64, 6to4). One list, as `[network, prefix]`, for every place that
 * enforces it: the worker's E2B rules, the egress proxy (a copy, checked
 * against this one by a test), the Helm NetworkPolicy (checked by a test).
 *
 * Plain data, no `node:net`: safe in any bundle. Match addresses with
 * `net.BlockList` (`addSubnet(network, prefix, 'ipv4' | 'ipv6')`). An
 * IPv4-mapped IPv6 address (`::ffff:10.0.0.1`) is not listed as a range
 * (BlockList would then match every IPv4 address): check the IPv4 address
 * it carries.
 */
export const PRIVATE_IPV4_RANGES: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT, used by some VPCs
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, including cloud instance metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and broadcast
];

export const PRIVATE_IPV6_RANGES: ReadonlyArray<readonly [string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments (Teredo, ORCHID)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['3fff::', 20], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
];

/** The IPv4 ranges as CIDR strings (`10.0.0.0/8`). */
export const PRIVATE_IPV4_CIDRS: readonly string[] = PRIVATE_IPV4_RANGES.map(
  ([network, prefix]) => `${network}/${prefix}`
);
