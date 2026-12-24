/**
 * Installs behind a private mirror: a local HTTPS registry signed by a test
 * CA stands in for Artifactory, with a scoped registry for @acme, and every
 * other host is unreachable (the proxy points nowhere). npm must resolve
 * everything through the organization's settings and trust only the CA it
 * was given.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { outputState, resetOutput } from '../kernel/output';
import {
  applicableRegistry,
  organizationRegistry,
  PackageRegistryUnavailableError,
  registryInstallEnv,
  setOrganizationRegistryForTests,
  setRegistrySignIn,
} from './package-registry';
import { installPackages, WorkflowSourceError } from './workflow-source';

function hasTool(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const enabled =
  hasTool('openssl', ['version']) && hasTool('npm', ['--version']) && hasTool('bun', ['--version']);

let root = '';
let server: Server;
let base = '';
let ca = '';
const requests: string[] = [];
const savedEnv = { ...process.env };

/** A packed package and its packument entry. */
async function pack(name: string) {
  const dir = await mkdtemp(join(root, 'pkg-'));
  await mkdir(join(dir, 'package'));
  await writeFile(
    join(dir, 'package/package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
  );
  await writeFile(join(dir, 'package/index.js'), `module.exports = ${JSON.stringify(name)};\n`);
  execFileSync('tar', ['czf', 'pkg.tgz', 'package'], { cwd: dir });
  const tarball = await readFile(join(dir, 'pkg.tgz'));
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  return { name, tarball, integrity };
}

beforeAll(async () => {
  if (!enabled) return;
  root = await mkdtemp(join(tmpdir(), 'registry-'));
  const run = (args: string[]) => execFileSync('openssl', args, { cwd: root, stdio: 'ignore' });
  run([
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
    '-days',
    '1',
    '-subj',
    '/CN=Test Registry CA',
  ]);
  run([
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'server.key',
    '-out',
    'server.csr',
    '-subj',
    '/CN=localhost',
  ]);
  await writeFile(join(root, 'ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  run([
    'x509',
    '-req',
    '-in',
    'server.csr',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-out',
    'server.pem',
    '-days',
    '1',
    '-extfile',
    'ext.cnf',
  ]);
  ca = await readFile(join(root, 'ca.pem'), 'utf8');

  const plain = await pack('registry-probe');
  const scoped = await pack('@acme/probe');
  server = createServer(
    {
      key: await readFile(join(root, 'server.key')),
      cert: await readFile(join(root, 'server.pem')),
    },
    (req, res) => {
      const url = decodeURIComponent(req.url ?? '');
      requests.push(url);
      // Default registry at /, the @acme registry at /acme/.
      const pkg = url.includes('@acme/probe') ? scoped : plain;
      const prefix = url.startsWith('/acme/') ? `${base}/acme` : base;
      const tarballPath = `/${pkg.name}/-/${pkg.name.split('/').pop()}-1.0.0.tgz`;
      if (url.endsWith('.tgz')) {
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(pkg.tarball);
        return;
      }
      if (url === `/${pkg.name}` || url === `/acme/${pkg.name}`) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            name: pkg.name,
            'dist-tags': { latest: '1.0.0' },
            versions: {
              '1.0.0': {
                name: pkg.name,
                version: '1.0.0',
                dist: { tarball: `${prefix}${tarballPath}`, integrity: pkg.integrity },
              },
            },
          })
        );
        return;
      }
      res.writeHead(404).end('{}');
    }
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://localhost:${(server.address() as AddressInfo).port}`;

  // Unscoped packages locked against the public registry, as a developer's
  // lockfile usually is; scoped ones can only have come from their registry.
  const project = join(root, 'project');
  await mkdir(project);
  await writeFile(
    join(project, 'package.json'),
    JSON.stringify({
      name: 'wf',
      dependencies: { 'registry-probe': '1.0.0', '@acme/probe': '1.0.0' },
    })
  );
  await writeFile(
    join(project, 'package-lock.json'),
    JSON.stringify({
      name: 'wf',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'wf', dependencies: { 'registry-probe': '1.0.0', '@acme/probe': '1.0.0' } },
        'node_modules/registry-probe': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/registry-probe/-/registry-probe-1.0.0.tgz',
          integrity: plain.integrity,
        },
        'node_modules/@acme/probe': {
          version: '1.0.0',
          resolved: `${base}/acme/@acme/probe/-/probe-1.0.0.tgz`,
          integrity: scoped.integrity,
        },
      },
    })
  );
  // A clean npm: no cache from earlier runs, none of the developer's .npmrc.
  await writeFile(join(root, 'npmrc'), '');
  process.env.npm_config_cache = join(root, 'cache');
  process.env.npm_config_userconfig = join(root, 'npmrc');
  delete process.env.NODE_EXTRA_CA_CERTS;
  // Fail fast instead of npm's minutes of retries when a request is refused.
  process.env.npm_config_fetch_retries = '0';
  process.env.npm_config_fetch_timeout = '15000';
}, 60_000);

let cacheRun = 0;
beforeEach(() => {
  // A cached tarball would install without reaching the registry at all.
  if (root) {
    process.env.npm_config_cache = join(root, `cache-${++cacheRun}`);
    process.env.BUN_INSTALL_CACHE_DIR = join(root, `bun-cache-${cacheRun}`);
  }
});

afterEach(() => {
  setOrganizationRegistryForTests(undefined);
  requests.length = 0;
});

afterAll(async () => {
  process.env = savedEnv;
  server?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

const settings = () => ({
  registry: `${base}/`,
  scopes: { '@acme': `${base}/acme/` },
  caBundle: ca,
  // Nothing listens here: any request that is not for the mirror fails.
  httpsProxy: 'http://127.0.0.1:9',
  noProxy: 'localhost,127.0.0.1',
});

describe.skipIf(!enabled)('installs through the organization registry', () => {
  test('every package comes from the mirror and its scoped registry, trusted through the organization CA', async () => {
    setOrganizationRegistryForTests({ settings: settings(), source: 'live' });
    const project = join(root, 'project');
    await rm(join(project, 'node_modules'), { recursive: true, force: true });
    await installPackages(project).catch((error: Error) => {
      throw new Error(`${error.message}\nrequests: ${requests.join(' ')}`);
    });
    expect(await readFile(join(project, 'node_modules/registry-probe/index.js'), 'utf8')).toContain(
      'registry-probe'
    );
    expect(await readFile(join(project, 'node_modules/@acme/probe/index.js'), 'utf8')).toContain(
      '@acme/probe'
    );
    // The public registry's URL in the lockfile was redirected to the mirror.
    expect(requests).toContain('/registry-probe/-/registry-probe-1.0.0.tgz');
    expect(requests).toContain('/acme/@acme/probe/-/probe-1.0.0.tgz');
  }, 120_000);

  test('a Bun project installs from the mirror, trusting the organization CA', async () => {
    const project = join(root, 'bun-project');
    await mkdir(project, { recursive: true });
    await writeFile(
      join(project, 'package.json'),
      JSON.stringify({ name: 'wf-bun', dependencies: { 'registry-probe': '1.0.0' } })
    );
    // Lock it once against the mirror, as the project's own install would.
    // Async: the registry answers from this same process.
    await promisify(execFile)(
      'bun',
      ['install', '--registry', `${base}/`, '--cafile', join(root, 'ca.pem')],
      { cwd: project, env: { ...process.env, BUN_INSTALL_CACHE_DIR: join(root, 'bun-lock-cache') } }
    );
    await rm(join(project, 'node_modules'), { recursive: true, force: true });
    requests.length = 0;
    setOrganizationRegistryForTests({ settings: settings(), source: 'live' });
    await installPackages(project);
    expect(await readFile(join(project, 'node_modules/registry-probe/index.js'), 'utf8')).toContain(
      'registry-probe'
    );
    expect(requests).toContain('/registry-probe/-/registry-probe-1.0.0.tgz');
  }, 120_000);

  test('without the CA the mirror is refused, and the error says where packages came from', async () => {
    const { caBundle: _ca, ...withoutCa } = settings();
    setOrganizationRegistryForTests({ settings: withoutCa, source: 'live' });
    const project = join(root, 'project');
    await rm(join(project, 'node_modules'), { recursive: true, force: true });
    const error = await installPackages(project).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkflowSourceError);
    expect(String((error as Error).message)).toContain('(organization settings)');
    expect(String((error as Error).message)).toContain('EIGENPAL_PACKAGE_REGISTRY=off');
  }, 120_000);
});

describe('registry install environment', () => {
  const full = {
    registry: 'https://npm.acme.example/',
    scopes: { '@acme': 'https://npm.acme.example/acme/' },
    caBundle: '-----BEGIN CERTIFICATE-----\nORG\n-----END CERTIFICATE-----',
    httpsProxy: 'http://proxy.acme.example:3128',
    noProxy: '.acme.example',
  };

  test('maps the settings to npm and Bun configuration; the CA adds to the trusted ones instead of replacing them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'regenv-'));
    try {
      // A CA the developer already trusts stays trusted next to the organization's.
      await writeFile(
        join(dir, 'own.pem'),
        '-----BEGIN CERTIFICATE-----\nOWN\n-----END CERTIFICATE-----\n'
      );
      const env = await registryInstallEnv(full, join(dir, 'ca.pem'), {
        NODE_EXTRA_CA_CERTS: join(dir, 'own.pem'),
      });
      expect(env).toMatchObject({
        npm_config_registry: 'https://npm.acme.example/',
        NPM_CONFIG_REGISTRY: 'https://npm.acme.example/',
        'npm_config_@acme:registry': 'https://npm.acme.example/acme/',
        NODE_EXTRA_CA_CERTS: join(dir, 'ca.pem'),
        npm_config_https_proxy: 'http://proxy.acme.example:3128',
        // Bun prefers the lowercase variables, so both are set.
        https_proxy: 'http://proxy.acme.example:3128',
        HTTPS_PROXY: 'http://proxy.acme.example:3128',
        npm_config_noproxy: '.acme.example',
        no_proxy: '.acme.example',
        NO_PROXY: '.acme.example',
      });
      // npm's cafile would replace the public CAs and break public registries.
      expect(env.npm_config_cafile).toBeUndefined();
      const pem = await readFile(join(dir, 'ca.pem'), 'utf8');
      expect(pem).toContain('OWN');
      expect(pem).toContain('ORG');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a developer's own proxy is kept, and Bun is not given scoped registries it cannot apply", () => {
    const own = applicableRegistry(full, 'npm', { https_proxy: 'http://me:pw@proxy:3128' });
    expect(own.keptOwnProxy).toBe(true);
    expect(own.settings.httpsProxy).toBeUndefined();
    expect(own.settings.noProxy).toBeUndefined();
    expect(own.settings.scopes).toEqual(full.scopes);

    const bun = applicableRegistry(full, 'bun', {});
    expect(bun.keptOwnProxy).toBe(false);
    expect(bun.settings.httpsProxy).toBe(full.httpsProxy);
    expect(bun.settings.scopes).toBeUndefined();
    expect(bun.skippedScopes).toEqual(['@acme']);
  });
});

describe('reading the organization settings', () => {
  test('uses the server, then the last read when the server is down, nothing for an older server, and stops when nothing is known', async () => {
    let mode: 'ok' | 'down' | 'old' | 'misrouted' | 'denied' = 'ok';
    const seen: string[] = [];
    const api = createHttpServer((req, res) => {
      seen.push(`${req.url} ${req.headers.authorization}`);
      if (mode === 'down') return res.writeHead(503).end();
      // An older server answers everything but the registry route.
      if (mode === 'old' && req.url === '/v1/auth/check')
        return res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      if (mode === 'old' || mode === 'misrouted') return res.writeHead(404).end();
      if (mode === 'denied') return res.writeHead(401).end();
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ settings: { registry: 'https://npm.acme.example/' } }));
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    const home = await mkdtemp(join(tmpdir(), 'home-'));
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    try {
      // The kernel hands over the command's sign-in.
      setRegistrySignIn(() => ({
        apiKey: 'ek_test_key',
        baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      }));
      setOrganizationRegistryForTests(undefined);
      expect(await organizationRegistry()).toEqual({
        settings: { registry: 'https://npm.acme.example/' },
        source: 'live',
      });
      expect(seen).toEqual(['/v1/package-registry Bearer ek_test_key']);

      mode = 'down';
      setOrganizationRegistryForTests(undefined);
      expect(await organizationRegistry()).toMatchObject({
        settings: { registry: 'https://npm.acme.example/' },
        source: 'cached',
        unavailable: 'HTTP 503',
      });

      mode = 'old';
      setOrganizationRegistryForTests(undefined);
      resetOutput({ json: true });
      expect(await organizationRegistry()).toBeNull();
      // Said in the JSON document too: the install did not use the organization's registry.
      expect(outputState().warnings).toEqual([
        {
          code: 'package_registry_unsupported',
          message: expect.stringContaining('installing with your own npm configuration'),
        },
      ]);

      // A 404 from a host that is not an EigenPal API (wrong base URL, a proxy)
      // is not an older server: the saved settings still apply.
      mode = 'misrouted';
      setOrganizationRegistryForTests(undefined);
      expect(await organizationRegistry()).toMatchObject({
        source: 'cached',
        unavailable: 'HTTP 404',
      });

      // Fail closed: with nothing saved, an unreadable answer stops the install
      // instead of quietly falling back to the public registry.
      await rm(join(home, '.config/eigenpal/package-registry'), { recursive: true, force: true });
      setOrganizationRegistryForTests(undefined);
      expect(await organizationRegistry().catch((error: unknown) => error)).toBeInstanceOf(
        PackageRegistryUnavailableError
      );
      mode = 'denied';
      setOrganizationRegistryForTests(undefined);
      const refused = await organizationRegistry().catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(PackageRegistryUnavailableError);
      expect(String(refused)).toContain('refused the API key (HTTP 401)');
      expect(String(refused)).toContain('EIGENPAL_PACKAGE_REGISTRY=off');
    } finally {
      resetOutput({});
      setRegistrySignIn(() => null);
      process.env.HOME = previousHome;
      api.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});
