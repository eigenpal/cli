/** Updating a stored SMTP server, for the SDK and the CLI (which bundles this file; it is no public entry point). */

interface SmtpLike {
  transport?: unknown;
  host?: unknown;
  port?: unknown;
  security?: unknown;
}

/** The ports that go with one `security` on almost every server. */
const USUAL_SECURITY = new Map<unknown, string>([
  [465, 'tls'],
  [587, 'starttls'],
]);

/**
 * An SMTP update must name `port` and `security`. `kept` is what the update leaves out and the
 * stored server says, as long as it still belongs together: for another host, or a port under
 * another `security`, the API asks. `problem`: the new port alone is almost surely a mistake.
 */
export function keptSmtpConnection(
  stored: SmtpLike,
  update: SmtpLike
): { kept: { port?: unknown; security?: unknown }; problem?: string } {
  if (update.transport !== 'smtp' || stored.transport !== 'smtp') return { kept: {} };
  if (typeof update.host !== 'string' || update.host.trim() !== stored.host) return { kept: {} };
  const port = update.port === undefined ? stored.port : update.port;
  if (update.security !== undefined)
    return {
      kept: update.port === undefined && update.security === stored.security ? { port } : {},
    };
  const usual = USUAL_SECURITY.get(port);
  if (port !== stored.port && usual && usual !== stored.security)
    return {
      kept: {},
      problem: `Port ${port} usually goes with security "${usual}", but this server has "${stored.security}". Set security too: "${usual}", or "${stored.security}" to keep it.`,
    };
  return { kept: { port, security: stored.security } };
}
