/**
 * API key scopes: what an API key is allowed to do.
 *
 * A key carries a list of scope identifiers in `api_keys.scope`. Identifiers
 * use `resource:action` (`observability:read`); `full_access` is the
 * unrestricted scope. Every consumer that authenticates API keys (app, git
 * server, OpenParser) decides access through {@link apiKeyHasScope}, so a
 * narrower scope is denied everywhere except where a route asks for it.
 *
 * Full access is `full_access` only. The old `*` spelling is no longer a
 * scope: migration 0103 rewrote every stored `*` to `full_access`.
 */
export const API_KEY_SCOPE = {
  FULL_ACCESS: 'full_access',
  OBSERVABILITY_READ: 'observability:read',
  OCR_FULL: 'ocr:full',
  OCR_PLAYGROUND: 'ocr:playground',
  /**
   * A server build's key (issued by the worker, never by a customer): read
   * its build's project repository on EigenPal Git and create build refs
   * (`refs/heads/eigenpal-builds/*`) there. Nothing else accepts it.
   */
  PROJECT_BUILD: 'project:build',
  /**
   * An agent run's key (issued by the platform, never by a customer, and never
   * handed to the sandbox): fetch the repository its run is pinned to from
   * EigenPal Git, read-only. No app route accepts it.
   */
  AGENT_RUN: 'agent_run',
} as const;

export type ApiKeyScopeId = (typeof API_KEY_SCOPE)[keyof typeof API_KEY_SCOPE];

/** Scopes a customer can choose when creating an EigenPal API key. */
export const API_KEY_ACCESS_LEVELS = [
  {
    scope: API_KEY_SCOPE.FULL_ACCESS,
    label: 'Full access',
    description:
      'Use every API, CLI, and SDK operation the key creator is allowed to perform in this organization.',
  },
  {
    scope: API_KEY_SCOPE.OBSERVABILITY_READ,
    label: 'Observability (read-only)',
    description:
      'Read operational metrics from the Prometheus endpoint. Cannot run automations or read run data, files, or settings.',
  },
] as const;

export type ApiKeyAccessLevel = (typeof API_KEY_ACCESS_LEVELS)[number]['scope'];

/**
 * Organization roles that may create observability keys and scrape metrics
 * with them. Metrics cover the whole deployment, which is an operator concern.
 */
export const OBSERVABILITY_KEY_ROLES: readonly string[] = ['owner', 'admin'];

export function canUseObservabilityKeys(role: string | null | undefined): boolean {
  return role != null && OBSERVABILITY_KEY_ROLES.includes(role);
}

export function isApiKeyAccessLevel(value: unknown): value is ApiKeyAccessLevel {
  return API_KEY_ACCESS_LEVELS.some((level) => level.scope === value);
}

/** Scope list stored for a new key of the given access level. */
export function scopesForApiKeyAccessLevel(level: ApiKeyAccessLevel): string[] {
  return [level];
}

/** True when the key may do anything. Absent or malformed scope data never does. */
export function apiKeyHasFullAccess(granted: unknown): boolean {
  return Array.isArray(granted) && granted.includes(API_KEY_SCOPE.FULL_ACCESS);
}

/** True when the key holds `required`, directly or through full access. */
export function apiKeyHasScope(granted: unknown, required: string): boolean {
  return apiKeyHasFullAccess(granted) || (Array.isArray(granted) && granted.includes(required));
}

/** Human label for a stored scope list, for key tables and audit views. */
export function describeApiKeyScopes(granted: unknown): string[] {
  if (!Array.isArray(granted)) return [];
  if (apiKeyHasFullAccess(granted)) return ['Full access'];
  return granted
    .filter((entry): entry is string => typeof entry === 'string')
    .map(
      (entry) =>
        API_KEY_ACCESS_LEVELS.find((level) => level.scope === entry)?.label ??
        (entry === API_KEY_SCOPE.OCR_FULL
          ? 'OCR (full)'
          : entry === API_KEY_SCOPE.PROJECT_BUILD
            ? 'Server build'
            : entry === API_KEY_SCOPE.AGENT_RUN
              ? 'Agent run'
              : entry)
    );
}
