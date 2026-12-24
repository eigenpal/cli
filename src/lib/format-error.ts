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
    if (host && isLoopbackHost(host))
      return `${host} is this computer, and nothing answered there. Is EigenPal running here, on that port? If you start it yourself, start it and run the command again. If the EigenPal server handed out this address, it is the server's internal address: ask its operator to set the server's public URL (SERVER_BASE_URL).`;
    switch (this.code) {
      case 'ENOTFOUND':
      case 'EAI_AGAIN':
        return `The host name ${host} does not resolve. Check the server URL with \`eigenpal status\`, and your DNS or VPN.`;
      case 'ECONNREFUSED':
        return `${host} refused the connection: nothing listens on that address and port. Check the server URL with \`eigenpal status\`.`;
      case 'ETIMEDOUT':
      case 'UND_ERR_CONNECT_TIMEOUT':
        return `${host} did not answer in time. Check your connection, VPN or proxy, then retry.`;
      default:
        return 'Check the server URL and your connection with `eigenpal status`.';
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
