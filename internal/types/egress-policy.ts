import { z } from 'zod';
import { PRIVATE_IPV4_RANGES } from './util/private-ranges';

/**
 * Where an organization's hosted workflow code may connect: code steps
 * (`createStep`) and agent sandboxes. Private, loopback, link-local (cloud
 * instance metadata) and the other non-public ranges are always denied,
 * whatever the policy says; the policy only decides which public
 * destinations are reachable.
 *
 * - `public`: any public destination. An explicit, deliberately selected
 *   mode, not the absence of a policy.
 * - `allowlist`: only the listed exact hosts (`api.example.com`), public
 *   IPv4 addresses and CIDRs. An empty list allows no destination. DNS is
 *   sealed: sandboxes reach no resolver, and each listed host is pinned in
 *   the sandbox's `/etc/hosts`, so wildcards (`*.example.com`), which cannot
 *   be pinned, are refused.
 *
 * Project builds (installing packages for a release) are not workflow runs
 * and use the deployment's own rules. Plain data: safe in any bundle.
 */
export const EGRESS_MODES = ['public', 'allowlist'] as const;
export type EgressMode = (typeof EGRESS_MODES)[number];

export const EGRESS_ALLOW_MAX_ENTRIES = 100;

export interface EgressPolicy {
  mode: EgressMode;
  allow: string[];
}

/** What every organization had before policies existed, and what a new one starts with. */
export const PUBLIC_EGRESS_POLICY: Readonly<EgressPolicy> = { mode: 'public', allow: [] };

function parseIpv4(text: string): number | undefined {
  const parts = text.split('.');
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    // No leading zeros: `010` is octal 8 to some parsers and decimal 10 to others.
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255) return undefined;
    value = value * 256 + Number(part);
  }
  return value;
}

/** `[lowest, highest]` address of an IPv4 address or CIDR, or undefined when it is not one. */
function ipv4Span(entry: string): [number, number] | undefined {
  const [address = '', bitsText, extra] = entry.split('/');
  if (extra !== undefined) return undefined;
  const start = parseIpv4(address);
  if (start === undefined) return undefined;
  if (bitsText !== undefined && !/^\d{1,2}$/.test(bitsText)) return undefined;
  const bits = bitsText === undefined ? 32 : Number(bitsText);
  if (bits > 32) return undefined;
  const size = 2 ** (32 - bits);
  const lo = start - (start % size);
  return [lo, lo + size - 1];
}

const PRIVATE_SPANS = PRIVATE_IPV4_RANGES.map(
  ([network, prefix]) => ipv4Span(`${network}/${prefix}`)!
);

/** True when an IPv4 address or CIDR reaches any private, loopback, link-local or reserved address. */
export function ipv4EntryOverlapsPrivateRange(entry: string): boolean {
  const span = ipv4Span(entry);
  if (!span) return false;
  return PRIVATE_SPANS.some(([lo, hi]) => span[0] <= hi && lo <= span[1]);
}

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST_PATTERN = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);
/** Names that only ever mean an internal service: never a public destination. */
const INTERNAL_SUFFIXES = ['localhost', 'local', 'internal', 'intranet', 'lan', 'home.arpa'];

/**
 * Why an allowlist entry is refused, or undefined when it is valid. Entries
 * are exact host names (`api.example.com`), public IPv4 addresses and public
 * IPv4 CIDRs. No wildcard, scheme, port, path, IPv6 or private address.
 */
export function egressEntryProblem(entry: string): string | undefined {
  if (entry.length === 0) return 'is empty';
  if (entry.length > 253) return 'is longer than 253 characters';
  if (/[/:]/.test(entry) && !/^[\d.]+\/\d{1,2}$/.test(entry)) {
    return entry.includes(':')
      ? 'must be a host name, IPv4 address or CIDR, without a scheme, port or IPv6 address'
      : 'must be a host name, IPv4 address or CIDR, without a path';
  }
  if (/^[\d./]+$/.test(entry)) {
    if (!ipv4Span(entry)) return 'is not a valid IPv4 address or CIDR';
    if (ipv4EntryOverlapsPrivateRange(entry))
      return 'reaches private, loopback, link-local or metadata addresses, which hosted code never reaches';
    return undefined;
  }
  if (entry.includes('*'))
    return 'is a wildcard; list each host exactly (api.example.com). Sandboxes reach no DNS resolver, so every allowed host is pinned by name, and a wildcard cannot be';
  if (!HOST_PATTERN.test(entry))
    return 'is not a host name (letters, digits and dashes, separated by dots)';
  if (INTERNAL_SUFFIXES.some((suffix) => entry === suffix || entry.endsWith(`.${suffix}`)))
    return 'names an internal host, which hosted code never reaches';
  return undefined;
}

const EgressEntrySchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/\.$/, ''))
  .superRefine((value, ctx) => {
    const problem = egressEntryProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: `"${value}" ${problem}` });
  });

export const EgressPolicySchema = z
  .object({
    mode: z.enum(EGRESS_MODES),
    allow: z.array(EgressEntrySchema).max(EGRESS_ALLOW_MAX_ENTRIES).default([]),
  })
  .strict()
  .transform((policy) => normalizeEgressPolicy(policy));

/** Lowercased, deduplicated, in the order given. Public mode keeps its list, so switching back restores it. */
export function normalizeEgressPolicy(policy: EgressPolicy): EgressPolicy {
  const allow = [
    ...new Set(policy.allow.map((entry) => entry.trim().toLowerCase().replace(/\.$/, ''))),
  ].filter(Boolean);
  return { mode: policy.mode, allow };
}

type EgressPolicyRow = { egressMode?: string | null; egressAllow?: string[] | null };

/**
 * A stored policy, read defensively and failing closed: only an exact
 * `public` opens the public internet. Any other stored mode (unknown, empty,
 * or a missing row) reads as an allowlist with no destinations, so a bad row
 * can only narrow a sandbox. An entry the schema would refuse (written to the
 * row some other way, or a wildcard saved before they were refused) is
 * dropped and returned in `dropped` for the caller to log, so it can never
 * widen a sandbox's rules: E2B lets allowed entries win over denied ones.
 */
export function readEgressPolicyRow(row: EgressPolicyRow | null | undefined): {
  policy: EgressPolicy;
  dropped: string[];
} {
  const mode = row?.egressMode;
  if (mode !== 'public' && mode !== 'allowlist')
    return { policy: { mode: 'allowlist', allow: [] }, dropped: [] };
  const { allow } = normalizeEgressPolicy({ mode, allow: row?.egressAllow ?? [] });
  return {
    policy: { mode, allow: allow.filter((entry) => !egressEntryProblem(entry)) },
    dropped: allow.filter((entry) => egressEntryProblem(entry)),
  };
}

/** `readEgressPolicyRow` without the dropped entries. */
export function readEgressPolicy(row: EgressPolicyRow | null | undefined): EgressPolicy {
  return readEgressPolicyRow(row).policy;
}

export type EgressPolicyField = keyof EgressPolicy;

/** Field names (never values) that differ, for the audit event. */
export function changedEgressPolicyFields(
  before: EgressPolicy,
  after: EgressPolicy
): EgressPolicyField[] {
  const changed: EgressPolicyField[] = [];
  if (before.mode !== after.mode) changed.push('mode');
  if (before.allow.join('\n') !== after.allow.join('\n')) changed.push('allow');
  return changed;
}

/** Whether `host` (a lowercase name or IPv4 address) matches one allowlist entry. */
export function egressEntryMatches(host: string, entry: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  if (entry.startsWith('*.')) return name.endsWith(entry.slice(1));
  const span = /^[\d./]+$/.test(entry) ? ipv4Span(entry) : undefined;
  if (span) {
    const address = parseIpv4(name);
    return address !== undefined && address >= span[0] && address <= span[1];
  }
  return name === entry;
}

/** Whether every destination `inner` names is also covered by `outer` (an entry of a ceiling list). */
function entryCoveredBy(inner: string, outer: string): boolean {
  if (inner === outer) return true;
  if (outer.startsWith('*.')) {
    // `*.a.example.com` and `b.example.com` sit under `*.example.com`.
    return inner.replace(/^\*\./, '').endsWith(outer.slice(1));
  }
  const innerSpan = /^[\d./]+$/.test(inner) ? ipv4Span(inner) : undefined;
  const outerSpan = /^[\d./]+$/.test(outer) ? ipv4Span(outer) : undefined;
  return Boolean(
    innerSpan && outerSpan && innerSpan[0] >= outerSpan[0] && innerSpan[1] <= outerSpan[1]
  );
}

export interface EffectiveEgressPolicy extends EgressPolicy {
  /** Organization entries outside the deployment's ceiling, so not reachable. */
  dropped: string[];
}

/**
 * The organization's policy within the deployment's own allowlist (an
 * operator ceiling such as `CODE_STEP_EGRESS_ALLOW`; empty: no ceiling).
 * Under a ceiling the public mode becomes the ceiling itself, and an
 * allowlist keeps only the entries the ceiling covers.
 */
export function effectiveEgressPolicy(
  organization: EgressPolicy,
  deploymentAllow: readonly string[] = []
): EffectiveEgressPolicy {
  const ceiling = deploymentAllow.map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  if (ceiling.length === 0) {
    return organization.mode === 'public'
      ? { mode: 'public', allow: [], dropped: [] }
      : { mode: 'allowlist', allow: [...organization.allow], dropped: [] };
  }
  if (organization.mode === 'public') return { mode: 'allowlist', allow: ceiling, dropped: [] };
  const allow: string[] = [];
  const dropped: string[] = [];
  for (const entry of organization.allow)
    (ceiling.some((outer) => entryCoveredBy(entry, outer)) ? allow : dropped).push(entry);
  return { mode: 'allowlist', allow, dropped };
}
