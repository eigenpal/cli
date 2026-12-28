import { z } from 'zod';

/**
 * Where an organization's workflow builds install npm packages from: a
 * default registry (an Artifactory or Nexus mirror), registries for npm
 * scopes, a CA bundle for registries or proxies with a private certificate,
 * and an HTTP(S) proxy. Builds run in the CLI (on a laptop or in CI), which
 * applies these settings; credentials stay in each developer's or CI job's
 * own `.npmrc`, so nothing here is secret.
 */
export const PACKAGE_REGISTRY_SETTINGS_KEY = 'packageRegistry' as const;

export const PACKAGE_REGISTRY_MAX_SCOPES = 50;
export const PACKAGE_REGISTRY_MAX_CA_BYTES = 128 * 1024;

/**
 * An http(s) URL with no user name, password, query or fragment: settings are
 * readable by every member and API key, so a token must never ride along.
 */
export const packageRegistryUrlSchema = (label: string) =>
  z
    .string()
    .trim()
    .max(2048)
    .refine(
      (value) => {
        try {
          const url = new URL(value);
          return url.protocol === 'https:' || url.protocol === 'http:';
        } catch {
          return false;
        }
      },
      { message: `${label} must be an http:// or https:// URL` }
    )
    .refine(
      (value) => {
        try {
          const url = new URL(value);
          return !url.username && !url.password && !url.search && !url.hash;
        } catch {
          return true;
        }
      },
      {
        message: `${label} must not contain a user name, password or query string. Keep registry credentials in each developer's or CI job's .npmrc`,
      }
    );

/**
 * `@acme`, as npm writes scopes. No underscore: npm reads `_` in a
 * `npm_config_*` name as `-`, so `@my_org` would configure `@my-org`.
 */
export const NpmScopeSchema = z
  .string()
  .regex(
    /^@[a-z0-9~][a-z0-9-.~]*$/,
    'A scope looks like @acme: lowercase letters, digits, dots and dashes'
  );

export const PackageRegistrySettingsSchema = z.strictObject({
  /** Default registry for every package without a scoped registry. */
  registry: packageRegistryUrlSchema('Registry').optional(),
  /** Registry per npm scope, such as `{ "@acme": "https://npm.acme.example/" }`. */
  scopes: z
    .record(NpmScopeSchema, packageRegistryUrlSchema('A scoped registry'))
    .refine((scopes) => Object.keys(scopes).length <= PACKAGE_REGISTRY_MAX_SCOPES, {
      message: `At most ${PACKAGE_REGISTRY_MAX_SCOPES} scoped registries`,
    })
    .optional(),
  /** PEM certificates trusted in addition to the public ones (registry or proxy TLS). */
  caBundle: z
    .string()
    .trim()
    .max(PACKAGE_REGISTRY_MAX_CA_BYTES, 'The CA bundle is larger than 128 KB')
    .refine((pem) => /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.test(pem), {
      message:
        'The CA bundle must contain at least one PEM certificate (-----BEGIN CERTIFICATE-----)',
    })
    .refine((pem) => !/PRIVATE KEY-----/.test(pem), {
      message: 'The CA bundle contains a private key. Paste only certificates',
    })
    .optional(),
  /** Proxy for registry traffic, such as `http://proxy.corp.example:3128`. */
  httpsProxy: packageRegistryUrlSchema('Proxy').optional(),
  /** Hosts that bypass the proxy, comma-separated (`.corp.example,localhost`). */
  noProxy: z
    .string()
    .trim()
    .max(2048)
    .regex(
      /^[A-Za-z0-9.*:,\-\s[\]]*$/,
      'List host names or domains separated by commas, such as .corp.example,localhost (npm does not match IP ranges)'
    )
    .optional(),
});

export type PackageRegistrySettings = z.infer<typeof PackageRegistrySettingsSchema>;

export type PackageRegistrySettingKey = keyof PackageRegistrySettings;

/**
 * Drop empty values, so "unset" has one shape whether a field was omitted or blank. Scopes are sorted the same way
 * in every language, because the server's answer is compared with what the browser makes of the form.
 */
export function normalizePackageRegistrySettings(
  settings: PackageRegistrySettings
): PackageRegistrySettings {
  const result: PackageRegistrySettings = {};
  if (settings.registry) result.registry = settings.registry;
  if (settings.scopes && Object.keys(settings.scopes).length > 0)
    result.scopes = Object.fromEntries(
      Object.entries(settings.scopes).sort(([a], [b]) => (a < b ? -1 : 1))
    );
  if (settings.caBundle) result.caBundle = settings.caBundle;
  if (settings.httpsProxy) result.httpsProxy = settings.httpsProxy;
  if (settings.noProxy) result.noProxy = settings.noProxy;
  return result;
}

const SETTING_KEYS = Object.keys(
  PackageRegistrySettingsSchema.shape
) as PackageRegistrySettingKey[];

/**
 * Settings read back from storage or the API, field by field: an unknown field
 * (from a newer server) is ignored and an invalid one is dropped on its own,
 * so one bad value never discards the rest. Writes use the strict schema.
 */
export function parseStoredPackageRegistrySettings(raw: unknown): PackageRegistrySettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (value === undefined) continue;
    const parsed = PackageRegistrySettingsSchema.shape[key].safeParse(value);
    if (parsed.success && parsed.data !== undefined) result[key] = parsed.data;
  }
  return normalizePackageRegistrySettings(result as PackageRegistrySettings);
}

/** The saved settings from a tenant's `settings` column; missing reads as none. */
export function readPackageRegistrySettings(tenantSettings: unknown): PackageRegistrySettings {
  const raw =
    tenantSettings && typeof tenantSettings === 'object'
      ? (tenantSettings as Record<string, unknown>)[PACKAGE_REGISTRY_SETTINGS_KEY]
      : undefined;
  return parseStoredPackageRegistrySettings(raw);
}

/** Which fields differ between two saved settings, for the audit event. */
export function changedPackageRegistryFields(
  before: PackageRegistrySettings,
  after: PackageRegistrySettings
): PackageRegistrySettingKey[] {
  return SETTING_KEYS.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

/**
 * The deployment's npm registry (`EIGENPAL_NPM_REGISTRY`, Helm `npmRegistry`). When set, the deployment
 * owns package registry configuration: Settings > Package registry is hidden and its saved settings are
 * not used. Unset (EigenPal cloud): each organization's settings apply.
 */
export function deploymentNpmRegistry(
  environment: Record<string, string | undefined>
): string | undefined {
  return environment.EIGENPAL_NPM_REGISTRY?.trim() || undefined;
}

/**
 * The package registry settings an install uses: server builds, the 1.0 migration and the CLI (through
 * the API) all ask here. With a deployment registry, that registry alone; trust comes from the
 * deployment's own `NODE_EXTRA_CA_CERTS` and proxy, not from an organization's CA or proxy fields.
 * Otherwise the organization's saved settings.
 */
export function effectivePackageRegistrySettings(
  organization: PackageRegistrySettings,
  deploymentRegistry: string | undefined
): PackageRegistrySettings {
  return deploymentRegistry ? { registry: deploymentRegistry } : organization;
}
