/**
 * Tests run against a fake `$HOME` so they never touch the real
 * `credentials.json` (EIGENPAL_CONFIG_DIR, XDG_CONFIG_HOME or ~/.config).
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import {
  DEFAULT_PROFILE_NAME,
  activeProfileName,
  deleteProfile,
  getCredentialsPath,
  listProfiles,
  readActiveCredentials,
  setCurrentProfile,
  upsertProfile,
} from './credentials';

const originalHome = process.env.HOME;
const originalProfile = process.env.EIGENPAL_PROFILE;
let fakeHome = '';

beforeEach(() => {
  fakeHome = mkdtempSync(join(tmpdir(), 'eigenpal-home-'));
  process.env.HOME = fakeHome;
  delete process.env.EIGENPAL_PROFILE;
});

afterEach(() => {
  rmSync(fakeHome, { recursive: true, force: true });
  process.env.HOME = originalHome;
  if (originalProfile !== undefined) process.env.EIGENPAL_PROFILE = originalProfile;
});

describe('where credentials.json lives', () => {
  afterEach(() => {
    delete process.env.EIGENPAL_CONFIG_DIR;
    delete process.env.XDG_CONFIG_HOME;
  });

  it('EIGENPAL_CONFIG_DIR wins, then XDG_CONFIG_HOME, then ~/.config', () => {
    expect(getCredentialsPath()).toBe(join(fakeHome, '.config', 'eigenpal', 'credentials.json'));
    process.env.XDG_CONFIG_HOME = join(fakeHome, 'xdg');
    expect(getCredentialsPath()).toBe(join(fakeHome, 'xdg', 'eigenpal', 'credentials.json'));
    process.env.EIGENPAL_CONFIG_DIR = join(fakeHome, 'own');
    upsertProfile({ apiKey: 'eig_a', baseUrl: 'http://localhost:3000' });
    expect(existsSync(join(fakeHome, 'own', 'credentials.json'))).toBe(true);
  });

  it('is written with its version, and a newer version is never read or replaced', () => {
    upsertProfile({ apiKey: 'eig_a', baseUrl: 'http://localhost:3000' });
    expect(JSON.parse(readFileSync(getCredentialsPath(), 'utf8')).version).toBe(1);
    const newer = JSON.stringify({ version: 2, profiles: {} });
    writeFileSync(getCredentialsPath(), newer);
    expect(readActiveCredentials()).toBeNull();
    expect(() => upsertProfile({ apiKey: 'k2', baseUrl: 'http://y' })).toThrow(
      /newer EigenPal CLI/
    );
    expect(readFileSync(getCredentialsPath(), 'utf8')).toBe(newer);
  });
});

describe('credentials (profile-based)', () => {
  it('returns null before any profile exists', () => {
    expect(readActiveCredentials()).toBeNull();
    expect(listProfiles().profiles).toEqual({});
  });

  it('a malformed credentials file is never overwritten, so other profiles survive', () => {
    mkdirSync(dirname(getCredentialsPath()), { recursive: true });
    const broken = '{"profiles": {"acme": {"apiKey": "k", "baseUrl": "http://x"}},';
    writeFileSync(getCredentialsPath(), broken);
    expect(readActiveCredentials()).toBeNull();
    expect(() => upsertProfile({ apiKey: 'k2', baseUrl: 'http://y' })).toThrow(
      /credentials\.json is not valid.*fix it or delete it/i
    );
    expect(readFileSync(getCredentialsPath(), 'utf8')).toBe(broken);
  });

  it('upsertProfile names a profile after the organization and marks it active', () => {
    const name = upsertProfile({
      apiKey: 'eig_a',
      baseUrl: 'http://localhost:3000',
      organizationId: 'org_AbC123',
      organizationName: 'Acme Inc.',
    });

    expect(name).toBe('acme-inc');
    expect(listProfiles().current).toBe('acme-inc');
    const creds = readActiveCredentials();
    expect(creds?.apiKey).toBe('eig_a');
  });

  it('project keys of one organization keep a profile each; a re-login updates its own', () => {
    const org = {
      baseUrl: 'http://localhost:3000',
      organizationId: 'org_1',
      organizationName: 'Acme Inc.',
    };
    const loans = upsertProfile({ ...org, apiKey: 'k1', project: { id: 'prj_1', slug: 'loans' } });
    const cards = upsertProfile({ ...org, apiKey: 'k2', project: { id: 'prj_2', slug: 'cards' } });
    const whole = upsertProfile({ ...org, apiKey: 'k3' });
    expect([loans, cards, whole]).toEqual(['acme-inc-loans', 'acme-inc-cards', 'acme-inc']);
    // A new key for the loans project replaces only the loans profile.
    expect(upsertProfile({ ...org, apiKey: 'k4', project: { id: 'prj_1', slug: 'loans' } })).toBe(
      'acme-inc-loans'
    );
    const { profiles } = listProfiles();
    expect(Object.keys(profiles).sort()).toEqual(['acme-inc', 'acme-inc-cards', 'acme-inc-loans']);
    expect(profiles['acme-inc-loans']?.apiKey).toBe('k4');
    expect(profiles['acme-inc-cards']?.apiKey).toBe('k2');
  });

  it('upsertProfile falls back to `default` when no slug source', () => {
    const name = upsertProfile({ apiKey: 'eig_x', baseUrl: 'http://localhost:3000' });
    expect(name).toBe(DEFAULT_PROFILE_NAME);
  });

  it('multiple profiles coexist; setCurrentProfile switches', () => {
    upsertProfile({ apiKey: 'k1', baseUrl: 'http://h1', organizationName: 'Acme' }, 'acme');
    upsertProfile({ apiKey: 'k2', baseUrl: 'http://h2', organizationName: 'Staging' }, 'staging');

    expect(listProfiles().current).toBe('staging'); // last upsert wins
    expect(readActiveCredentials()?.apiKey).toBe('k2');

    expect(setCurrentProfile('acme')).toBe(true);
    expect(readActiveCredentials()?.apiKey).toBe('k1');

    // Unknown profile — refuses + leaves current alone.
    expect(setCurrentProfile('does-not-exist')).toBe(false);
    expect(activeProfileName()).toBe('acme');
  });

  it('EIGENPAL_PROFILE env var overrides persisted current', () => {
    upsertProfile({ apiKey: 'k1', baseUrl: 'http://h1' }, 'acme');
    upsertProfile({ apiKey: 'k2', baseUrl: 'http://h2' }, 'staging');
    setCurrentProfile('acme');

    process.env.EIGENPAL_PROFILE = 'staging';
    expect(activeProfileName()).toBe('staging');
    expect(readActiveCredentials()?.apiKey).toBe('k2');
  });

  it('resolves profile by organization display name', () => {
    upsertProfile(
      {
        apiKey: 'k-staging',
        baseUrl: 'https://staging.eigenpal.com',
        organizationName: "Timur's org",
      },
      'staging'
    );

    process.env.EIGENPAL_PROFILE = "Timur's org";
    expect(activeProfileName()).toBe('staging');
    expect(readActiveCredentials()?.apiKey).toBe('k-staging');
    expect(setCurrentProfile("Timur's org")).toBe(true);
    expect(listProfiles().current).toBe('staging');
  });

  it('deleteProfile advances current to a remaining profile', () => {
    upsertProfile({ apiKey: 'k1', baseUrl: 'http://h1' }, 'acme');
    upsertProfile({ apiKey: 'k2', baseUrl: 'http://h2' }, 'staging');
    setCurrentProfile('staging');

    expect(deleteProfile('staging')).toBe(true);
    expect(listProfiles().current).toBe('acme');
  });

  it('deleting the last profile removes the file', () => {
    upsertProfile({ apiKey: 'k1', baseUrl: 'http://h1' }, 'only');
    expect(existsSync(getCredentialsPath())).toBe(true);

    expect(deleteProfile('only')).toBe(true);
    expect(existsSync(getCredentialsPath())).toBe(false);
  });

  it('writes credentials file with 0600 and parent dir with 0700', () => {
    upsertProfile({ apiKey: 'k1', baseUrl: 'http://h1' }, 'acme');

    const path = getCredentialsPath();
    // Low 12 bits hold the POSIX permission triple; mask off type bits.
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
  });

  it('tightens the parent dir when the last profile is deleted', () => {
    upsertProfile({ apiKey: 'k1', baseUrl: 'http://h1' }, 'only');
    const dir = dirname(getCredentialsPath());
    // Loosen the dir so we can prove deleteProfile re-tightens it.
    chmodSync(dir, 0o755);

    expect(deleteProfile('only')).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('re-tightens pre-existing loose permissions on the next write', () => {
    const path = getCredentialsPath();
    const dir = dirname(path);

    // Simulate a stale install from an older CLI that wrote at the user's
    // umask: dir is 0755, file (after first write) is 0644.
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    upsertProfile({ apiKey: 'k1', baseUrl: 'http://h1' }, 'acme');
    chmodSync(path, 0o644);
    chmodSync(dir, 0o755);

    // Any subsequent write through the helpers must re-tighten both.
    upsertProfile({ apiKey: 'k2', baseUrl: 'http://h2' }, 'staging');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});
