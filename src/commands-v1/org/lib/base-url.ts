/**
 * Normalize and validate a server base URL (`auth login --base-url`).
 * Returns the canonical form (origin only, no trailing slash) or an error
 * message.
 *
 * Forgiving inputs:
 *   - leading/trailing whitespace stripped
 *   - missing scheme → `https://` auto-prepended (most users paste the
 *     hostname; this avoids a "URL must include scheme" reject loop)
 *   - trailing slashes stripped
 *
 * Strict on:
 *   - scheme: only http or https accepted (no file, ftp, or websocket schemes)
 *   - structure: URL must parse cleanly
 *   - path/query/hash: rejected — baseUrl is an origin, not a route
 *
 * The hostname `localhost` (and common loopback variants) is allowed
 * with `http://` because that's how on-prem dev servers run; everything
 * else with `http://` is allowed but flagged so the user can confirm
 * they're not misconfiguring a production endpoint.
 */
export function normalizeBaseUrl(
  input: string
): { ok: true; url: string; insecure: boolean } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: 'Enter a URL.' };

  // Auto-prepend https:// when the user pastes a bare host. We can't just
  // try-parse first because `new URL("eigenpal.example.com")` throws, and
  // probing with a regex is more reliable than guessing from the error.
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Not a valid URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Unsupported scheme "${parsed.protocol.replace(':', '')}"; use http or https.`,
    };
  }

  // Reject query/hash and any non-trivial path. Trailing slashes alone
  // (one or many) are user-pasting noise — strip them and proceed. A real
  // path like `/v1` would silently break every API call (which
  // appends its own path), so reject those. Show the user the corrected
  // origin form so they know what to paste instead — most people pasted
  // their browser's address bar URL and just need to trim the path.
  const trailingSlashOnly = /^\/*$/.test(parsed.pathname);
  if (!trailingSlashOnly || parsed.search || parsed.hash) {
    return {
      ok: false,
      error: `URL must be the server origin only (no path/query). Try ${parsed.origin} instead of "${parsed.pathname}${parsed.search}${parsed.hash}".`,
    };
  }

  if (!parsed.hostname) {
    return { ok: false, error: 'URL is missing a hostname.' };
  }

  const isLoopback =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';

  // Reject single-label hostnames — valid as intranet shorthand, but in
  // practice always typos. Allowed exceptions: loopback aliases (handled
  // above) and bracketed IPv6 like `[2001:db8::1]` which has no dot.
  const isBracketedIpv6 = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']');
  if (!isLoopback && !isBracketedIpv6 && !parsed.hostname.includes('.')) {
    return {
      ok: false,
      error: `Hostname "${parsed.hostname}" looks incomplete: did you mean "${parsed.hostname}.com"? Use a fully qualified domain name.`,
    };
  }

  // Origin-only canonical form: scheme://host[:port], no trailing slash.
  // `URL.origin` already gives us this; double-checking with a strip in
  // case of any edge case.
  const url = parsed.origin.replace(/\/+$/, '');
  const insecure = parsed.protocol === 'http:' && !isLoopback;
  return { ok: true, url, insecure };
}
