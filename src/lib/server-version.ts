/**
 * Which platform version the server runs, and whether this CLI matches it.
 *
 * The server names its version in the `X-Eigenpal-Version` header of every response, so a
 * command learns it from the calls it already makes (`noteServerVersion` in `ApiClient`); only
 * `eigenpal --version` asks for it on purpose (`fetchServerVersion`, `/api/health/live`). A CLI
 * on another major.minor than the server, or behind it, gets one warning with the command that
 * installs the matching CLI: in JSON as `cliVersionWarning` on every document, for a person as
 * one stderr line at most once a day per server. Nothing here ever fails a command.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir } from './credentials';

export const SERVER_VERSION_HEADER = 'x-eigenpal-version';

/** How long `eigenpal --version` waits for the server. */
export const SERVER_VERSION_TIMEOUT_MS = 2000;

/** How often a person sees the stderr warning for one server. */
export const WARNING_INTERVAL_MS = 24 * 60 * 60 * 1000;

let seen: { baseUrl: string; version: string } | null = null;

/** Remember the version a server response named (the first one of the invocation wins). */
export function noteServerVersion(baseUrl: string, headers: Headers): void {
  if (seen) return;
  const version = headers.get(SERVER_VERSION_HEADER)?.trim();
  if (version) seen = { baseUrl, version };
}

/** The server version this invocation saw, if any. */
export function seenServerVersion(): { baseUrl: string; version: string } | null {
  return seen;
}

/** Forget it (every invocation starts clean; tests). */
export function resetSeenServerVersion(): void {
  seen = null;
}

/** `1.2.3` (also `v1.2.3`, `1.2.3-rc.1`) as numbers; null for anything else (`dev`, `next`). */
export function parseVersion(value: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * Whether this CLI should be upgraded to match the server: another major.minor, or an older
 * patch. A newer patch on the CLI is fine. False when either version is not a release number.
 */
export function cliNeedsUpgrade(cli: string, server: string): boolean {
  const c = parseVersion(cli);
  const s = parseVersion(server);
  if (!c || !s) return false;
  if (c[0] !== s[0] || c[1] !== s[1]) return true;
  return c[2] < s[2];
}

/** The command that installs the CLI matching the server. */
export function upgradeCommand(server: string): string {
  return `npm i -g @eigenpal/cli@${server.trim().replace(/^v/, '')}`;
}

/** The warning sentence, or null when the CLI matches the server. */
export function versionWarning(cli: string, server: string, url: string): string | null {
  if (!cliNeedsUpgrade(cli, server)) return null;
  return `This CLI is ${cli} and the server at ${url} runs ${server}. Install the matching CLI: ${upgradeCommand(server)}`;
}

/** The Node.js major version this CLI is made for (`engines` in package.json). */
const NEEDS_NODE = 22;

/** The warning when this CLI runs on an older Node.js: what fails there names something else as the reason. */
export function nodeWarning(node = process.versions.node): string | null {
  const major = Number.parseInt(node, 10);
  return major < NEEDS_NODE
    ? `This is Node.js ${node}, and the CLI needs Node.js ${NEEDS_NODE} or later: errors below may come from that. Install a newer Node.js first (https://nodejs.org).`
    : null;
}

function stateFile(): string {
  return join(configDir(), 'version-check.json');
}

/**
 * Whether the stderr warning for `key` (the server URL) is due: true at most once per
 * `WARNING_INTERVAL_MS`, recording the time when it is. A cache that cannot be read or written
 * counts as due, so the warning is never lost to a broken file.
 */
export function warningDue(key: string, now = Date.now()): boolean {
  let state: Record<string, { warnedAt?: number }> = {};
  try {
    const parsed = JSON.parse(readFileSync(stateFile(), 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      state = parsed as typeof state;
  } catch {
    // No cache yet, or unreadable: start fresh.
  }
  const last = state[key]?.warnedAt;
  if (typeof last === 'number' && now - last >= 0 && now - last < WARNING_INTERVAL_MS) return false;
  try {
    state[key] = { warnedAt: now };
    mkdirSync(configDir(), { recursive: true });
    const temporary = `${stateFile()}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(temporary, stateFile());
  } catch {
    // Read-only home: warn every time rather than never.
  }
  return true;
}

/**
 * The server's version from `/api/health/live` (unauthenticated): its `X-Eigenpal-Version`
 * header, else the body's `version`. `reachable` is false when the server did not answer in
 * time; `version` is null when it answered without one (a server older than this check).
 */
export async function fetchServerVersion(
  baseUrl: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}
): Promise<{ reachable: boolean; version: string | null }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(new URL('/api/health/live', baseUrl).toString(), {
      signal: AbortSignal.timeout(options.timeoutMs ?? SERVER_VERSION_TIMEOUT_MS),
    });
  } catch {
    return { reachable: false, version: null };
  }
  const header = res.headers.get(SERVER_VERSION_HEADER)?.trim();
  if (header) return { reachable: true, version: header };
  try {
    const body = (await res.json()) as { version?: unknown };
    const version = typeof body.version === 'string' && body.version ? body.version : null;
    return { reachable: true, version };
  } catch {
    return { reachable: true, version: null };
  }
}
