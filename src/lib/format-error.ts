import { getProcessEnv } from '../env';

/**
 * Substrings on an Error/cause that mean "the server didn't answer at all" —
 * not a 4xx/5xx response, but a connect-, DNS-, or socket-level failure.
 *
 * Why a substring list and not `instanceof TypeError`:
 *   - `fetch()` in Bun/Node wraps the underlying connect/DNS error in a
 *     `TypeError('fetch failed')` whose `cause` is the real Error (often a
 *     plain `Error` with `code: 'ECONNREFUSED'` etc.).
 *   - Some libraries surface the raw cause directly.
 *   - `bun fetch()` against an unreachable host yields a TypeError whose
 *     message is `'Unable to connect. Is the computer able to access the url?'`.
 * We want one branch that handles all of these cleanly.
 */
const CONNECTION_FAILURE_TOKENS = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_INVALID_URL',
  'fetch failed',
  'Unable to connect',
];

export function isConnectionFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  // Walk the cause chain — `TypeError('fetch failed')` hides ECONNREFUSED in
  // `.cause`. Cap at 4 hops to defend against pathological cycles.
  let cursor: unknown = err;
  for (let i = 0; i < 4 && cursor instanceof Error; i++) {
    const m = String(cursor.message ?? '');
    const code = (cursor as { code?: unknown }).code;
    if (CONNECTION_FAILURE_TOKENS.some((t) => m.includes(t))) return true;
    if (typeof code === 'string' && CONNECTION_FAILURE_TOKENS.includes(code)) return true;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return false;
}

/** A URL as `host/path`, for messages: no scheme, credentials, query or fragment (presigned links carry secrets). */
export function describeUrl(url: string | URL): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return '(an invalid URL)';
  }
}

/** Whether a host name is this machine: `localhost`, `127.x.x.x`, `::1`, `0.0.0.0`. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    /^127\.\d+\.\d+\.\d+$/.test(host) ||
    host === '::1' ||
    host === '0.0.0.0'
  );
}

/** The innermost error code of a failed `fetch` (`ECONNREFUSED`, `ENOTFOUND`, ...), if any. */
function connectionCode(err: unknown): string | undefined {
  let cursor: unknown = err;
  let found: string | undefined;
  for (let i = 0; i < 5 && cursor instanceof Error; i++) {
    const code = (cursor as { code?: unknown }).code;
    if (typeof code === 'string') found = code;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return found;
}

/** The host a failed name lookup asked for: after a redirect or through a proxy, not the URL's own. */
function lookedUpHost(err: unknown): string | undefined {
  let cursor: unknown = err;
  for (let i = 0; i < 5 && cursor instanceof Error; i++) {
    const { hostname } = cursor as { hostname?: unknown };
    if (typeof hostname === 'string' && hostname) return hostname;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return undefined;
}

/** A certificate Node does not trust: signed by itself or by an authority it does not know. */
const UNTRUSTED_CERTIFICATE = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

/** What a direct connection fails with where only a proxy gets out. */
const NO_WAY_OUT = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** Something answered, or another host was asked: "nothing answered there" would be false. */
const NOT_ABOUT_LOOPBACK = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * Whether NO_PROXY leaves this address out of the proxy, as Node reads it: `acme.test` is that host only,
 * `.acme.test` and `*.acme.test` are the hosts under it, `*` is every host; a port must match when given.
 */
function withoutProxy(url: URL): boolean {
  const env = getProcessEnv();
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return (env.no_proxy ?? env.NO_PROXY ?? '')
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .some((entry) => {
      if (entry === '*') return true;
      const [, name = entry, onlyPort] = /^(.+):(\d+)$/.exec(entry) ?? [];
      if (onlyPort && onlyPort !== port) return false;
      return /^[.*]/.test(name)
        ? url.hostname.endsWith(name.replace(/^\*/, ''))
        : url.hostname === name;
    });
}

/** The Node.js releases that read NODE_USE_ENV_PROXY: 22.21 and later of 22, and 24 and later. */
export function readsProxyVariables(node = process.versions.node): boolean {
  const [major = 0, minor = 0] = node.split('.').map(Number);
  return major >= 24 || (major === 22 && minor >= 21);
}

/** The proxy variable set for this address, and whether Node goes through it (it does not unless told to). */
function proxyVariable(url: string): { name: string; used: boolean } | null {
  const env = getProcessEnv();
  const address = new URL(url);
  // Node sends https through HTTP_PROXY too when HTTPS_PROXY is not set.
  const names = ['HTTP_PROXY', 'http_proxy'];
  if (address.protocol === 'https:') names.unshift('HTTPS_PROXY', 'https_proxy');
  const name = names.find((n) => env[n]);
  if (!name || withoutProxy(address)) return null;
  const used = env.NODE_USE_ENV_PROXY === '1' && readsProxyVariables();
  // This computer needs no proxy, but Node sends its own addresses through it too.
  return used || !isLoopbackHost(address.hostname) ? { name, used } : null;
}

const CHECK_SERVER_URL =
  'Check the server URL (--base-url, EIGENPAL_BASE_URL or the saved sign-in)';

/**
 * A request that got no answer at all, with the address it went to. `fetch` only says "fetch failed";
 * this names the URL (host and path) and the likely cause, so a wrong address is visible at once.
 */
export class UnreachableError extends Error {
  readonly url: string;
  readonly code: string | undefined;
  constructor(url: string | URL, cause: unknown) {
    const code = connectionCode(cause);
    super(`Could not reach ${describeUrl(url)}${code ? ` (${code})` : ''}.`, { cause });
    this.name = 'UnreachableError';
    this.url = String(url);
    this.code = code;
  }

  /** What to do about it, from the address and the error code. */
  get hint(): string {
    let host = '';
    try {
      host = new URL(this.url).hostname;
    } catch {
      // Not a URL: the generic hint below.
    }
    // `--base-url localhost:3000` means https: a server that speaks plain HTTP there answers with this.
    if (
      this.code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
      this.code === 'ERR_SSL_PACKET_LENGTH_TOO_LONG'
    )
      return `The server at ${new URL(this.url).host} answers plain HTTP, not HTTPS. Give its address with http:// (for example --base-url http://${new URL(this.url).host}).`;
    if (this.code && UNTRUSTED_CERTIFICATE.has(this.code))
      return `${host} has a certificate this computer's Node.js does not trust. If your organization signs its own certificates, save the certificate of its authority as a PEM file, set NODE_EXTRA_CA_CERTS=<that file>, then run the command again.`;
    if (this.code === 'CERT_HAS_EXPIRED')
      return `The certificate of ${host} has expired. Ask the people who run that server to renew it, and check the clock of this computer.`;
    if (this.code === 'ERR_TLS_CERT_ALTNAME_INVALID')
      return `The certificate the server sent is for another host name than ${host}. ${CHECK_SERVER_URL}: use the name the certificate is for.`;
    const proxy = host ? proxyVariable(this.url) : null;
    if (
      host &&
      !proxy?.used &&
      isLoopbackHost(host) &&
      !(this.code && NOT_ABOUT_LOOPBACK.has(this.code))
    )
      return `${host} is this computer, and nothing answered there. Is EigenPal running here, on that port? If you start it yourself, start it and run the command again. If the EigenPal server handed out this address, it is the server's internal address: ask its operator to set the server's public URL (SERVER_BASE_URL).`;
    if (proxy && !proxy.used && this.code && NO_WAY_OUT.has(this.code))
      return `${proxy.name} is set, but Node.js does not use it unless NODE_USE_ENV_PROXY=1 is set too, which Node.js 22.21, 24 and later read (this is ${process.versions.node}). Set it, then run the command again.`;
    if (proxy?.used)
      return `The request goes through the proxy in ${proxy.name}. Check its address, and its user name and password when it asks for them.`;
    switch (this.code) {
      case 'ENOTFOUND':
      case 'EAI_AGAIN':
        return `The host name ${lookedUpHost(this.cause) ?? host} does not resolve. ${CHECK_SERVER_URL}, and your DNS or VPN.`;
      case 'ECONNREFUSED':
        return `${host} refused the connection: nothing listens on that address and port. ${CHECK_SERVER_URL}.`;
      case 'ETIMEDOUT':
      case 'UND_ERR_CONNECT_TIMEOUT':
      case 'UND_ERR_HEADERS_TIMEOUT':
      case 'UND_ERR_BODY_TIMEOUT':
        return `${host} did not answer in time. Check your connection, VPN or proxy, then retry.`;
      case 'ECONNRESET':
      case 'UND_ERR_SOCKET':
        return `The connection to ${host} was closed before an answer came. Run the command again; if it happens again, something else may answer there. ${CHECK_SERVER_URL}.`;
      default:
        return `${CHECK_SERVER_URL} and your connection.`;
    }
  }
}

/** `fetch`, with a failure to connect thrown as an {@link UnreachableError} that names the URL. */
export async function fetchNamingUrl(url: string | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (isConnectionFailure(err) && !(err instanceof UnreachableError))
      throw new UnreachableError(url, err);
    throw err;
  }
}

/** A misuse of a command (exit 2 through the kernel's error mapping). */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}
