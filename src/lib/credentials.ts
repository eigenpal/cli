/**
 * Credentials live in one file as a map of named profiles:
 *
 *   $EIGENPAL_CONFIG_DIR/credentials.json, else $XDG_CONFIG_HOME/eigenpal/credentials.json,
 *   else ~/.config/eigenpal/credentials.json
 *
 *   {
 *     "version": 1,
 *     "current": "staging",
 *     "profiles": {
 *       "default": { "apiKey": "eig_…", "baseUrl": "https://studio.eigenpal.com",
 *                    "organizationId": "org_…", "organizationName": "Acme Inc." },
 *       "staging": { "apiKey": "eig_…", "baseUrl": "https://staging.eigenpal.com",
 *                    "organizationId": "org_…", "organizationName": "Acme Staging" }
 *     }
 *   }
 *
 * Profile selection priority (highest first):
 *   1. EIGENPAL_API_KEY env var (one-off override; no profile lookup)
 *   2. EIGENPAL_PROFILE env var (per-shell switch)
 *   3. `current` field in the file (persistent default — `eigenpal auth use`)
 *   4. `default` profile if it exists
 *
 * Switching organizations:
 *   eigenpal auth login            # adds/updates profile, becomes current
 *   eigenpal auth use <profile>    # switch persistent default
 *   EIGENPAL_PROFILE=staging <cmd>     # switch for one shell / one command
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { getProcessEnv } from '../env';

/**
 * The folder of the CLI's own files: EIGENPAL_CONFIG_DIR, else $XDG_CONFIG_HOME/eigenpal, else
 * ~/.config/eigenpal. Read on every call, so tests can point HOME elsewhere (bun's `homedir()`
 * snapshots before they can).
 */
export function configDir(): string {
  const env = getProcessEnv();
  if (env.EIGENPAL_CONFIG_DIR) return env.EIGENPAL_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'eigenpal');
  return join(env.HOME ?? homedir(), '.config', 'eigenpal');
}

function credentialsFilePath(): string {
  return join(configDir(), 'credentials.json');
}

/** The format of credentials.json this CLI reads and writes. */
export const CREDENTIALS_VERSION = 1;

export const DEFAULT_PROFILE_NAME = 'default';

export interface ProfileCredentials {
  apiKey: string;
  baseUrl: string;
  organizationId?: string;
  organizationName?: string;
  /** The project a project API key is limited to (from `auth/check`); absent for organization-wide keys. */
  project?: { id: string; slug: string };
}

interface CredentialsFile {
  /** The format; a file without one is version 1. */
  version?: number;
  /** Name of the active profile. Falls back to `default` when absent. */
  current?: string;
  profiles: Record<string, ProfileCredentials>;
}

export function getCredentialsPath(): string {
  return credentialsFilePath();
}

type FileState = { file: CredentialsFile } | { missing: true } | { invalid: string };

function readState(): FileState {
  const path = credentialsFilePath();
  if (!existsSync(path)) return { missing: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    return { invalid: error instanceof Error ? error.message : String(error) };
  }
  const maybeFile = parsed as CredentialsFile | null;
  if (maybeFile && typeof maybeFile === 'object' && (maybeFile.version ?? 1) > CREDENTIALS_VERSION)
    return {
      invalid: `version ${maybeFile.version} was written by a newer EigenPal CLI; update the CLI (npm install -g @eigenpal/cli)`,
    };
  if (
    maybeFile &&
    typeof maybeFile === 'object' &&
    maybeFile.profiles &&
    typeof maybeFile.profiles === 'object'
  )
    return { file: maybeFile };
  return { invalid: 'no profiles object' };
}

/** The file for reading: a malformed one reads as "not configured". */
function readFile(): CredentialsFile | null {
  const state = readState();
  return 'file' in state ? state.file : null;
}

/**
 * The file for changing: a malformed one is never replaced, since that would
 * drop every profile in it; the user fixes or deletes it.
 */
function readFileForUpdate(): CredentialsFile | null {
  const state = readState();
  if ('invalid' in state)
    throw new Error(
      `${credentialsFilePath()} is not valid (${state.invalid}). Fix it or delete it, then run eigenpal auth login again.`
    );
  return 'file' in state ? state.file : null;
}

// Defense in depth around `credentials.json`. `writeFileSync`'s `mode:` is
// masked by the user's umask on POSIX, and a pre-existing dir/file from an
// older CLI is never re-tightened by either `mkdirSync` or `writeFileSync`.
// The trailing chmod is load-bearing on both counts. Best-effort: non-POSIX
// filesystems (Windows, some network mounts) reject chmod, and a stricter
// mode there would do nothing useful anyway.
function tighten(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // intentional no-op
  }
}

function writeFile(file: CredentialsFile): void {
  const path = credentialsFilePath();
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  tighten(dir, 0o700);
  // Written next to it and renamed, so a crash never leaves half a file.
  const temporary = `${path}.${process.pid}.tmp`;
  const { version: _version, ...rest } = file;
  const versioned = { version: CREDENTIALS_VERSION, ...rest };
  writeFileSync(temporary, JSON.stringify(versioned, null, 2) + '\n', {
    encoding: 'utf-8',
    mode: 0o600,
  });
  tighten(temporary, 0o600);
  renameSync(temporary, path);
}

/** Return all profiles + which one is current. Empty profiles map if not set up. */
export function listProfiles(): { current: string; profiles: Record<string, ProfileCredentials> } {
  const file = readFile();
  if (!file) return { current: DEFAULT_PROFILE_NAME, profiles: {} };
  return { current: file.current ?? DEFAULT_PROFILE_NAME, profiles: file.profiles };
}

/**
 * Resolve the active profile's credentials honoring `EIGENPAL_PROFILE` /
 * the persisted `current` pointer / fallback to `default`. Returns `null`
 * when no matching profile exists.
 */
export function readActiveCredentials(profileOverride?: string): ProfileCredentials | null {
  const file = readFile();
  if (!file) return null;
  const name =
    profileOverride ||
    // eslint-disable-next-line no-process-env
    process.env.EIGENPAL_PROFILE ||
    file.current ||
    DEFAULT_PROFILE_NAME;
  const resolved = resolveProfileKey(name, file.profiles) ?? name;
  return file.profiles[resolved] ?? null;
}

/** Name of the active profile under the same priority as `readActiveCredentials`. */
export function activeProfileName(profileOverride?: string): string {
  const file = readFile();
  const raw =
    profileOverride ||
    // eslint-disable-next-line no-process-env
    process.env.EIGENPAL_PROFILE ||
    file?.current ||
    DEFAULT_PROFILE_NAME;
  if (!file) return raw;
  return resolveProfileKey(raw, file.profiles) ?? raw;
}

/**
 * Upsert a profile and make it current. Without `name`, a login to the same
 * server, organization and key scope updates that profile in place (whatever
 * its name); anything else gets a new readable name: the organization's name
 * for an organization-wide key, `<organization>-<project>` for a project key,
 * with a number appended if that name is taken. So a key for another project
 * never replaces the profile a project folder relies on.
 */
export function upsertProfile(creds: ProfileCredentials, name?: string): string {
  const file = readFileForUpdate() ?? { profiles: {} };
  const resolvedName =
    name ?? sameScopeProfile(file, creds) ?? freeName(file, profileBaseName(creds));
  file.profiles[resolvedName] = creds;
  file.current = resolvedName;
  writeFile(file);
  return resolvedName;
}

/** The readable name a new profile for `creds` starts from. */
function profileBaseName(creds: ProfileCredentials): string {
  const organization =
    slugify(creds.organizationName ?? '') ??
    slugify(creds.organizationId ?? '') ??
    DEFAULT_PROFILE_NAME;
  return creds.project
    ? `${organization}-${slugify(creds.project.slug) ?? 'project'}`
    : organization;
}

/** The profile an earlier login with a key of the same scope saved, if any. */
function sameScopeProfile(file: CredentialsFile, creds: ProfileCredentials): string | undefined {
  if (!creds.organizationId) return undefined;
  return Object.entries(file.profiles).find(
    ([, saved]) =>
      saved.baseUrl === creds.baseUrl &&
      saved.organizationId === creds.organizationId &&
      (saved.project?.id ?? null) === (creds.project?.id ?? null)
  )?.[0];
}

function freeName(file: CredentialsFile, base: string): string {
  if (!file.profiles[base]) return base;
  for (let n = 2; ; n++) if (!file.profiles[`${base}-${n}`]) return `${base}-${n}`;
}

/** Switch the persistent `current` pointer. Returns false if profile missing. */
export function setCurrentProfile(name: string): boolean {
  const file = readFileForUpdate();
  if (!file) return false;
  const resolved = resolveProfileKey(name, file.profiles);
  if (!resolved) return false;
  file.current = resolved;
  writeFile(file);
  return true;
}

/**
 * Remove a profile. When `name` is omitted or matches `current`, also
 * advances `current` to any other profile (or clears it). Returns true
 * if a profile was actually deleted.
 */
export function deleteProfile(name?: string): boolean {
  const file = readFileForUpdate();
  if (!file) return false;
  const target = name ?? file.current ?? DEFAULT_PROFILE_NAME;
  if (!file.profiles[target]) return false;
  delete file.profiles[target];
  if (file.current === target) {
    const remaining = Object.keys(file.profiles);
    file.current = remaining[0];
  }
  if (Object.keys(file.profiles).length === 0) {
    const path = credentialsFilePath();
    unlinkSync(path);
    // The dir lingers; tighten it so a stale 0755 install doesn't survive logout.
    tighten(dirname(path), 0o700);
  } else {
    writeFile(file);
  }
  return true;
}

function slugify(value: string): string | null {
  if (!value) return null;
  const slug = value
    .toLowerCase()
    .replace(/^org_/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || null;
}

/** Resolve a profile key by exact name, organization display name, or slugified alias. */
export function resolveProfileKey(
  name: string,
  profiles: Record<string, ProfileCredentials>
): string | null {
  if (profiles[name]) return name;
  const normalized = name.trim().toLowerCase();
  for (const [key, creds] of Object.entries(profiles)) {
    if (key.toLowerCase() === normalized) return key;
    if (creds.organizationName?.trim().toLowerCase() === normalized) return key;
  }
  const slug = slugify(name);
  if (slug && profiles[slug]) return slug;
  return null;
}
