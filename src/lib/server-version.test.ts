import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getProcessEnv } from '../env';
import {
  cliNeedsUpgrade,
  fetchServerVersion,
  nodeWarning,
  upgradeCommand,
  versionWarning,
  WARNING_INTERVAL_MS,
  warningDue,
} from './server-version';

test('an older Node.js than the CLI needs is said', () => {
  expect(nodeWarning('18.20.8')).toContain('needs Node.js 22');
  expect(nodeWarning('22.0.0')).toBeNull();
  expect(nodeWarning('24.1.0')).toBeNull();
});

describe('cliNeedsUpgrade', () => {
  test.each([
    ['1.0.5', '1.0.10', true], // behind on the same minor
    ['1.0.10', '1.0.10', false],
    ['1.0.11', '1.0.10', false], // a newer patch is fine
    ['1.1.0', '1.0.10', true], // another minor, even ahead
    ['2.0.0', '1.9.0', true],
    ['v1.0.5', '1.0.5', false],
    ['1.0.5-rc.1', '1.0.5', false],
    ['dev', '1.0.10', false], // a local build never warns
    ['1.0.5', 'next', false], // a server without a release number never warns
  ])('cli %s, server %s: %p', (cli, server, expected) => {
    expect(cliNeedsUpgrade(cli, server)).toBe(expected);
  });

  test('the warning names both versions, the server and the exact install command', () => {
    expect(versionWarning('1.0.5', '1.0.10', 'https://studio.example')).toBe(
      'This CLI is 1.0.5 and the server at https://studio.example runs 1.0.10. Install the matching CLI: npm i -g @eigenpal/cli@1.0.10'
    );
    expect(versionWarning('1.0.10', '1.0.10', 'https://studio.example')).toBeNull();
    expect(upgradeCommand('v1.2.3')).toBe('npm i -g @eigenpal/cli@1.2.3');
  });
});

describe('warningDue', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eigenpal-version-check-'));
    getProcessEnv().EIGENPAL_CONFIG_DIR = dir;
  });
  afterEach(() => {
    delete getProcessEnv().EIGENPAL_CONFIG_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  test('at most once a day per server', () => {
    const now = Date.UTC(2026, 11, 11, 9);
    expect(warningDue('https://a.example', now)).toBe(true);
    expect(warningDue('https://a.example', now + 60_000)).toBe(false);
    expect(warningDue('https://b.example', now + 60_000)).toBe(true);
    expect(warningDue('https://a.example', now + WARNING_INTERVAL_MS - 1)).toBe(false);
    expect(warningDue('https://a.example', now + WARNING_INTERVAL_MS)).toBe(true);
  });

  test('a broken cache file counts as due instead of failing', () => {
    writeFileSync(join(dir, 'version-check.json'), '{not json');
    expect(warningDue('https://a.example')).toBe(true);
    expect(warningDue('https://a.example')).toBe(false);
  });
});

describe('fetchServerVersion', () => {
  test('reads the header, else the body', async () => {
    const header = (async () =>
      new Response('{}', {
        headers: { 'X-Eigenpal-Version': '1.0.10' },
      })) as unknown as typeof fetch;
    expect(await fetchServerVersion('https://s.example', { fetchImpl: header })).toEqual({
      reachable: true,
      version: '1.0.10',
    });
    const body = (async () => Response.json({ version: '1.0.9' })) as unknown as typeof fetch;
    expect(await fetchServerVersion('https://s.example', { fetchImpl: body })).toEqual({
      reachable: true,
      version: '1.0.9',
    });
  });

  test('an older server answers without a version', async () => {
    const old = (async () => Response.json({ status: 'healthy' })) as unknown as typeof fetch;
    expect(await fetchServerVersion('https://s.example', { fetchImpl: old })).toEqual({
      reachable: true,
      version: null,
    });
  });

  test('an unreachable or slow server is unreachable within the timeout', async () => {
    const refused = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await fetchServerVersion('https://s.example', { fetchImpl: refused })).toEqual({
      reachable: false,
      version: null,
    });
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
      )) as unknown as typeof fetch;
    const started = Date.now();
    expect(
      await fetchServerVersion('https://s.example', { fetchImpl: hanging, timeoutMs: 50 })
    ).toEqual({ reachable: false, version: null });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
