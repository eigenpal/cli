import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, type FakeServer } from '../../kernel/testing';

/** A value that looks like a secret, made at runtime (gitleaks). */
const SECRET = `s${Math.random().toString(36).slice(2)}${Date.now()}`;

const URL_VAR = {
  id: 'env_1',
  name: 'SANCTIONS_API_URL',
  type: 'string',
  secret: false,
  value: 'https://api.example.test',
  description: null,
  scope: 'project',
  project: { id: 'prj_1', slug: 'finance-ops' },
  updatedAt: '2026-11-28T10:00:00.000Z',
  updatedBy: 'user_1',
};

const KEY_VAR = {
  ...URL_VAR,
  id: 'env_2',
  name: 'SANCTIONS_API_KEY',
  secret: true,
  value: null,
};

const ORG_VAR = {
  ...URL_VAR,
  id: 'env_3',
  name: 'LIMIT_EUR',
  value: '7500',
  description: 'Approval limit',
  scope: 'organization',
  project: null,
};

let server: FakeServer;
afterEach(() => server?.close());

const PROJECT = { EIGENPAL_PROJECT: 'finance-ops' };

describe('variables list', () => {
  test("lists this project's and the organization's variables, never a secret value", async () => {
    server = fakeServer({
      'GET /v1/variables': () => ({
        data: [URL_VAR, { ...KEY_VAR, value: SECRET }, ORG_VAR],
        nextCursor: null,
      }),
    });
    const r = await server.run(['variables', 'list'], { env: PROJECT });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toContain(SECRET);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls[0]!.query).toEqual({ project: 'finance-ops', scope: 'all' });
  });

  test("outside a project: the organization's and every project's own, with what is in effect", async () => {
    const MODE = { ...ORG_VAR, id: 'env_4', name: 'MODE', value: 'strict' };
    const own = (slug: string, v: Record<string, unknown>) => ({
      ...v,
      id: `${v.id}_${slug}`,
      scope: 'project',
      project: { id: `prj_${slug}`, slug },
    });
    server = fakeServer({
      'GET /v1/projects': () => ({
        data: [
          { id: 'prj_finance-ops', slug: 'finance-ops' },
          { id: 'prj_claims', slug: 'claims' },
        ],
      }),
      'GET /v1/variables': (req) => {
        if (!req.query.project) return { data: [ORG_VAR, MODE], nextCursor: null };
        const slug = req.query.project;
        const items =
          slug === 'finance-ops'
            ? [own(slug, URL_VAR), own(slug, { ...ORG_VAR, value: '9000' }), own(slug, MODE)]
            : [own(slug, MODE)];
        return { data: items, nextCursor: null };
      },
    });
    const r = await server.run(['variables', 'list']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    const doc = r.json<{
      items: Array<Record<string, unknown>>;
      warnings: unknown[];
    }>();
    expect(doc.items.map((v) => [v.name, v.scope, v.project, v.inEffect, v.overriddenIn])).toEqual([
      ['LIMIT_EUR', 'organization', null, true, ['finance-ops']],
      ['LIMIT_EUR', 'project', 'finance-ops', true, []],
      ['MODE', 'organization', null, false, ['claims', 'finance-ops']],
      ['MODE', 'project', 'claims', true, []],
      ['MODE', 'project', 'finance-ops', true, []],
      ['SANCTIONS_API_URL', 'project', 'finance-ops', true, []],
    ]);
    expect(doc.warnings).toEqual([]);
    // One request for the organization, one for the projects, one per project.
    expect(server.calls.map((s) => s.query.project ?? s.path)).toEqual([
      '/v1/variables',
      '/v1/projects',
      'finance-ops',
      'claims',
    ]);
    expect(
      server.calls.filter((s) => s.query.project).every((s) => s.query.scope === 'project')
    ).toBe(true);

    const first = await server.run(['variables', 'list', '--limit', '1']);
    const page = first.json<{ items: Array<{ name: string }>; nextCursor: string }>();
    expect(page.items.map((i) => i.name)).toEqual(['LIMIT_EUR']);
    const next = await server.run([
      'variables',
      'list',
      '--limit',
      '1',
      '--cursor',
      page.nextCursor,
    ]);
    expect(next.json<{ items: Array<{ project: string }> }>().items[0]!.project).toBe(
      'finance-ops'
    );
  });

  test('not allowed exits 4', async () => {
    server = fakeServer({
      'GET /v1/variables': () =>
        Response.json(
          { code: 'forbidden', message: 'Only admins', hint: 'Ask an admin.', issues: [] },
          { status: 403 }
        ),
    });
    const r = await server.run(['variables', 'list']);
    expect(r.exitCode).toBe(4);
  });

  test("a project key lists its project's own variables and says the organization's are not shown", async () => {
    server = fakeServer({
      'GET /v1/auth/check': () => ({
        ok: true,
        tenantId: 'org_test',
        project: { id: 'prj_1', slug: 'finance-ops' },
      }),
      'GET /v1/variables': () => ({ data: [URL_VAR], nextCursor: null }),
    });
    const r = await server.run(['variables', 'list']);
    expect(r.exitCode).toBe(0);
    // The server refuses a project key the organization's variables (scope=all).
    expect(server.calls.filter((c) => c.path === '/v1/variables').map((c) => c.query)).toEqual([
      { project: 'prj_1', scope: 'project' },
    ]);
    const doc = r.json<{ items: Array<{ name: string }>; warnings: Array<{ code: string }> }>();
    expect(doc.items.map((v) => v.name)).toEqual(['SANCTIONS_API_URL']);
    expect(doc.warnings.map((w) => w.code)).toEqual(['organization_variables_hidden']);
  });
});

describe('a key limited to one project', () => {
  const KEY = {
    'GET /v1/auth/check': () => ({
      ok: true,
      tenantId: 'org_test',
      project: { id: 'prj_1', slug: 'finance-ops' },
    }),
    'GET /v1/variables': () => ({ data: [ORG_VAR], nextCursor: null }),
    'PUT /v1/variables/LIMIT_EUR': () => ORG_VAR,
    'DELETE /v1/variables/LIMIT_EUR': () => ORG_VAR,
  };

  test.each([
    ['set', ['set', 'LIMIT_EUR', '7500']],
    ['delete', ['delete', 'LIMIT_EUR', '--yes']],
    ['delete --dry-run', ['delete', 'LIMIT_EUR', '--dry-run']],
  ])(
    'variables %s --scope organization is refused before anything is sent',
    async (_what, args) => {
      server = fakeServer(KEY);
      // Also when a project is named: --scope organization is the organization.
      for (const env of [{}, PROJECT]) {
        const r = await server.run(['variables', ...args, '--scope', 'organization'], { env });
        expect(r.exitCode).toBe(4);
        const { error } = r.json<{ error: { code: string; message: string; hint: string } }>();
        expect(error.code).toBe('forbidden');
        expect(error.message).toContain('belongs to project finance-ops');
        expect(error.hint).toContain('organization-wide key');
      }
      expect(server.calls.filter((c) => c.path.startsWith('/v1/variables'))).toEqual([]);
    }
  );

  test('variables list --project of another project is refused, not answered with its own', async () => {
    server = fakeServer(KEY);
    const r = await server.run(['variables', 'list', '--project', 'claims']);
    expect(r.exitCode).toBe(4);
    expect(r.json<{ error: { code: string } }>().error.code).toBe('key_for_other_project');
    expect(server.callsTo('GET', '/v1/variables')).toEqual([]);
  });
});

describe('variables set', () => {
  test('a plain value as an argument, for this project', async () => {
    server = fakeServer({
      'PUT /v1/variables/SANCTIONS_API_URL': () => ({ ...URL_VAR, created: true, changed: true }),
    });
    const r = await server.run(
      ['variables', 'set', 'SANCTIONS_API_URL', 'https://api.example.test', '--no-secret'],
      { env: PROJECT }
    );
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls[0]!.body).toEqual({
      project: 'finance-ops',
      value: 'https://api.example.test',
      secret: false,
    });
  });

  test('a new variable without --secret or --no-secret is still created plain, with a warning (exit 0)', async () => {
    // Compatibility: a create without a choice stays plain, as before; the warning says which flag to pass.
    server = fakeServer({
      'PUT /v1/variables/ERP_TOKEN': (req) => ({
        ...URL_VAR,
        name: 'ERP_TOKEN',
        value: (req.body as { value: string }).value,
        created: true,
        changed: true,
      }),
      'PUT /v1/variables/API_URL': () => ({ ...URL_VAR, name: 'API_URL', created: true }),
    });
    const file = join(server.cwd, 'token.txt');
    writeFileSync(file, `${SECRET}\n`);
    const r = await server.run(['variables', 'set', 'ERP_TOKEN', `@${file}`], { env: PROJECT });
    expect(r.exitCode).toBe(0);
    expect(server.calls[0]!.body).not.toHaveProperty('secret');
    const doc = r.json<{ warnings: Array<{ code: string; message: string }> }>();
    expect(doc.warnings.map((w) => w.code)).toEqual(['secret_choice_missing']);
    // Named like a credential: the stronger text, pointing at --secret.
    expect(doc.warnings[0]!.message).toContain('looks like a credential');
    // The command it names works as written without a terminal, where a missing value is an error.
    const command = /`eigenpal (variables set [^`]*--secret)`/.exec(doc.warnings[0]!.message)![1]!;
    const encrypt = await server.run(command.replace('<path>', file).split(' '), { env: PROJECT });
    expect(encrypt.exitCode, encrypt.stdout).toBe(0);
    expect(server.calls.findLast((call) => call.method === 'PUT')!.body).toMatchObject({
      value: SECRET,
      secret: true,
    });
    const plain = await server.run(['variables', 'set', 'API_URL', 'https://x.test'], {
      env: PROJECT,
    });
    expect(plain.exitCode).toBe(0);
    const plainWarnings = plain.json<{ warnings: Array<{ code: string; message: string }> }>()
      .warnings;
    expect(plainWarnings.map((w) => w.code)).toEqual(['secret_choice_missing']);
    expect(plainWarnings[0]!.message).toContain('--no-secret');
  });

  test('an explicit --no-secret, or a replace, carries no secret_choice_missing warning', async () => {
    server = fakeServer({
      'PUT /v1/variables/API_URL': () => ({ ...URL_VAR, name: 'API_URL', created: false }),
    });
    const r = await server.run(['variables', 'set', 'API_URL', 'https://x.test'], { env: PROJECT });
    expect(r.exitCode).toBe(0);
    const warnings = r.json<{ warnings?: Array<{ code: string }> }>().warnings ?? [];
    expect(warnings.map((w) => w.code)).not.toContain('secret_choice_missing');
  });

  test('setting a secret again without --secret keeps it secret; --no-secret makes it plain', async () => {
    // Without --secret the CLI sent `secret: false`, and the server turned the secret into a plain
    // variable whose value every list shows.
    server = fakeServer({
      'PUT /v1/variables/SANCTIONS_API_KEY': (req) => ({
        ...KEY_VAR,
        secret: (req.body as { secret?: boolean }).secret ?? true,
        changed: true,
      }),
    });
    const file = join(server.cwd, 'key.txt');
    writeFileSync(file, `${SECRET}\n`);
    const again = await server.run(['variables', 'set', 'SANCTIONS_API_KEY', `@${file}`], {
      env: PROJECT,
    });
    expect(again.exitCode).toBe(0);
    expect(server.calls[0]!.body).not.toHaveProperty('secret');
    expect(again.json()).toMatchObject({ secret: true, value: null });
    expect(again.stdout + again.stderr).not.toContain(SECRET);

    const plain = await server.run(
      ['variables', 'set', 'SANCTIONS_API_KEY', 'not-a-secret-any-more', '--no-secret'],
      { env: PROJECT }
    );
    expect(plain.exitCode).toBe(0);
    expect(server.callsTo('PUT', '/v1/variables/SANCTIONS_API_KEY').at(-1)!.body).toMatchObject({
      secret: false,
    });
  });

  test('a secret typed as an argument is saved, with a warning that it may be in the shell history', async () => {
    server = fakeServer({
      // A replace without --secret keeps the variable secret.
      'PUT /v1/variables/SANCTIONS_API_KEY': () => ({ ...KEY_VAR, changed: true }),
      'PUT /v1/variables/ERP_PASSWORD': () => ({ ...URL_VAR, name: 'ERP_PASSWORD', changed: true }),
    });
    const warned = async (...args: string[]) => {
      const r = await server.run(['variables', 'set', ...args], { env: PROJECT });
      expect(r.exitCode).toBe(0);
      const { warnings } = r.json<{ warnings: Array<{ code: string; message: string }> }>();
      expect(JSON.stringify(warnings) + r.stderr).not.toContain(SECRET);
      return warnings.map((w) => w.code);
    };
    expect(await warned('SANCTIONS_API_KEY', SECRET)).toEqual(['secret_value_in_history']);
    // Named like a secret, saved as a plain variable.
    expect(await warned('ERP_PASSWORD', SECRET)).toEqual(['secret_value_in_history']);
    // The command it names carries the scope and works without a terminal.
    const typed = await server.run(
      ['variables', 'set', 'ERP_PASSWORD', SECRET, '--scope', 'organization'],
      { env: PROJECT }
    );
    expect(typed.json<{ warnings: Array<{ message: string }> }>().warnings[0]!.message).toContain(
      '`eigenpal variables set ERP_PASSWORD @<path> --scope organization --secret`'
    );
    const other = await server.run(
      ['variables', 'set', 'ERP_PASSWORD', SECRET, '--project', 'finance-ops'],
      { env: PROJECT }
    );
    expect(other.json<{ warnings: Array<{ message: string }> }>().warnings[0]!.message).toContain(
      '`eigenpal variables set ERP_PASSWORD @<path> --project finance-ops --secret`'
    );
    expect(await warned('ERP_PASSWORD', SECRET, '--no-secret')).toEqual([]);
    const file = join(server.cwd, 'key.txt');
    writeFileSync(file, `${SECRET}\n`);
    expect(await warned('SANCTIONS_API_KEY', `@${file}`)).toEqual([]);
  });

  test('--drafts lets drafts read a secret; without it a replace keeps the setting', async () => {
    server = fakeServer({
      'PUT /v1/variables/SANCTIONS_API_KEY': (req) => ({
        ...KEY_VAR,
        availableToDrafts: (req.body as { availableToDrafts?: boolean }).availableToDrafts ?? false,
        changed: true,
      }),
    });
    const file = join(server.cwd, 'key.txt');
    writeFileSync(file, `${SECRET}\n`);
    const allowed = await server.run(
      ['variables', 'set', 'SANCTIONS_API_KEY', `@${file}`, '--secret', '--drafts'],
      { env: PROJECT }
    );
    expect(allowed.exitCode).toBe(0);
    expect(server.calls[0]!.body).toMatchObject({ secret: true, availableToDrafts: true });
    expect(allowed.json()).toMatchObject({ secret: true, availableToDrafts: true, value: null });

    const again = await server.run(['variables', 'set', 'SANCTIONS_API_KEY', `@${file}`], {
      env: PROJECT,
    });
    expect(again.exitCode).toBe(0);
    expect(
      server.callsTo('PUT', '/v1/variables/SANCTIONS_API_KEY').at(-1)!.body
    ).not.toHaveProperty('availableToDrafts');

    // Without a value it changes only the setting, in the scope given: the stored value stays.
    const toggled = await server.run(
      ['variables', 'set', 'SANCTIONS_API_KEY', '--no-drafts', '--scope', 'organization'],
      { env: PROJECT }
    );
    expect(toggled.exitCode).toBe(0);
    const sent = server.callsTo('PUT', '/v1/variables/SANCTIONS_API_KEY').at(-1)!.body;
    expect(sent).toEqual({ project: null, availableToDrafts: false });
  });

  test('--type sends the type; without it a replace keeps the type the variable has', async () => {
    // `variables set` had no --type and always sent `string`: a number variable became text when set again.
    server = fakeServer({
      'PUT /v1/variables/LIMIT_EUR': () => ({ ...ORG_VAR, type: 'number', changed: true }),
    });
    const typed = await server.run(['variables', 'set', 'LIMIT_EUR', '7500', '--type', 'number'], {
      env: PROJECT,
    });
    expect(typed.exitCode).toBe(0);
    expect(server.calls[0]!.body).toMatchObject({ value: '7500', type: 'number' });
    expect(typed.json()).toMatchObject({ type: 'number' });
    await server.run(['variables', 'set', 'LIMIT_EUR', '8000'], { env: PROJECT });
    expect(server.calls.at(-1)!.body).not.toHaveProperty('type');
    const wrong = await server.run(['variables', 'set', 'LIMIT_EUR', '1', '--type', 'integer'], {
      env: PROJECT,
    });
    expect(wrong.exitCode).toBe(2);
  });

  test('a secret is text: --secret with another --type is refused before it is sent (exit 2)', async () => {
    server = fakeServer({});
    const file = join(server.cwd, 'pin.txt');
    writeFileSync(file, '1234\n');
    const r = await server.run(
      ['variables', 'set', 'PIN', `@${file}`, '--secret', '--type', 'number'],
      { env: PROJECT }
    );
    expect(r.exitCode).toBe(2);
    expect(server.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });

  test('a project value next to an organization one says that it overrides it', async () => {
    const orgUrl = { ...URL_VAR, id: 'env_9', scope: 'organization', project: null };
    server = fakeServer({
      'PUT /v1/variables/SANCTIONS_API_URL': () => ({ ...URL_VAR, created: true, changed: true }),
      'GET /v1/variables': (req) => ({
        data: req.query.scope === 'organization' ? [orgUrl] : [URL_VAR, orgUrl],
        nextCursor: null,
      }),
    });
    const set = await server.run(
      ['variables', 'set', 'SANCTIONS_API_URL', 'https://api.example.test'],
      { env: PROJECT }
    );
    expect(set.json()).toMatchObject({
      scope: 'project',
      overrides: 'organization',
      overriddenBy: null,
    });
    const human = await server.run(
      ['variables', 'set', 'SANCTIONS_API_URL', 'https://api.example.test', '--no-json'],
      { env: PROJECT }
    );
    expect(human.stdout + human.stderr).toContain(
      'It overrides the organization value of SANCTIONS_API_URL for the automations of finance-ops'
    );
    const list = await server.run(['variables', 'list'], { env: PROJECT });
    expect(
      list
        .json<{ items: Array<{ scope: string; inEffect: boolean }> }>()
        .items.map((v) => [v.scope, v.inEffect])
    ).toEqual([
      ['organization', false],
      ['project', true],
    ]);
  });

  test('a secret from @file is sent but never printed', async () => {
    server = fakeServer({
      'PUT /v1/variables/SANCTIONS_API_KEY': () => ({
        ...KEY_VAR,
        value: SECRET,
        created: false,
        changed: true,
      }),
    });
    const file = join(server.cwd, 'key.txt');
    writeFileSync(file, `${SECRET}\n`);
    const r = await server.run(['variables', 'set', 'SANCTIONS_API_KEY', `@${file}`, '--secret'], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(SECRET);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls[0]!.body).toMatchObject({ value: SECRET, secret: true });
  });

  test('a secret as an argument is refused with the @file form, before any call (exit 2)', async () => {
    server = fakeServer({});
    const r = await server.run(['variables', 'set', 'SANCTIONS_API_KEY', SECRET, '--secret'], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stdout + r.stderr).toContain('@<path> --secret');
    expect(r.stdout + r.stderr).not.toContain(SECRET);
    expect(server.calls).toHaveLength(0);
  });

  test('the command a refusal suggests sets the same variable: project, scope and settings stay', async () => {
    server = fakeServer({});
    const refused = async (...args: string[]) => {
      const r = await server.run(['variables', 'set', 'API_KEY', ...args]);
      expect(r.exitCode).toBe(2);
      expect(r.stdout + r.stderr).not.toContain(SECRET);
      return r.json<{ error: { hint: string; next: string[] } }>().error;
    };
    const project = await refused(SECRET, '--secret', '--drafts', '--project', 'finance-ops');
    const same = 'eigenpal variables set API_KEY @<path> --secret --drafts --project finance-ops';
    expect(project.next).toEqual([same]);
    expect(project.hint).toContain(`\`${same}\``);

    const organization = await refused(
      ...[SECRET, '--secret', '--scope', 'organization', '--description', 'Key of the bank']
    );
    expect(organization.next).toEqual([
      "eigenpal variables set API_KEY @<path> --secret --description 'Key of the bank' --scope organization",
    ]);

    // What a shell would read as more than text is quoted; a secret is text, whatever --type said.
    const quoted = await refused(SECRET, '--secret', '--type', 'number', '--description', 'a<b>c');
    expect(quoted.next).toEqual([
      "eigenpal variables set API_KEY @<path> --secret --description 'a<b>c'",
    ]);

    // Without a value, and with an empty one.
    expect((await refused('--scope', 'organization')).hint).toContain(
      '`eigenpal variables set API_KEY <value> --scope organization`'
    );
    const empty = join(server.cwd, 'empty.txt');
    writeFileSync(empty, '');
    expect((await refused(`@${empty}`, '--secret', '--project', 'finance-ops')).hint).toContain(
      '`eigenpal variables set API_KEY @<path> --secret --project finance-ops`'
    );
    expect(server.calls).toHaveLength(0);
  });

  test('--scope organization sets it for the whole organization; unchanged says so', async () => {
    server = fakeServer({
      'PUT /v1/variables/LIMIT_EUR': () => ({ ...ORG_VAR, created: false, changed: false }),
    });
    const r = await server.run([
      'variables',
      'set',
      'LIMIT_EUR',
      '7500',
      '--scope',
      'organization',
      '--description',
      'Approval limit',
    ]);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ name: 'LIMIT_EUR', scope: 'organization', changed: false });
    expect(server.calls[0]!.body).toMatchObject({ project: null, description: 'Approval limit' });
  });

  test('without a project and without --scope organization: project_required (exit 2)', async () => {
    server = fakeServer({ 'GET /v1/projects': () => ({ data: [] }) });
    const r = await server.run(['variables', 'set', 'X', '1']);
    expect(r.exitCode).toBe(2);
    expect(r.json<{ error: { code: string } }>().error.code).toBe('project_required');
  });

  test('outside a clone with several projects: the error says to clone one or pass --project', async () => {
    server = fakeServer({
      'GET /v1/projects': () => ({
        data: [
          { id: 'prj_1', slug: 'finance-ops' },
          { id: 'prj_2', slug: 'claims' },
        ],
      }),
    });
    const r = await server.run(['variables', 'set', 'X', '1']);
    expect(r.exitCode).toBe(2);
    const error = r.json<{ error: { message: string; hint: string; next: string[] } }>().error;
    expect(error.hint).toContain('--project <slug> (you can open: finance-ops, claims)');
    expect(error.hint).toContain('eigenpal clone <slug>');
    expect(error.message).toContain('You can open: finance-ops, claims.');
    // The same command per project, then a clone: inside a clone no project is needed.
    expect(error.next).toEqual([
      'eigenpal variables set X 1 --project finance-ops',
      'eigenpal variables set X 1 --project claims',
      'eigenpal clone finance-ops',
    ]);
  });
});

describe('inside a linked clone', () => {
  test('several projects never make a record command ask for --project', async () => {
    server = fakeServer({
      'GET /v1/projects': () => ({
        data: [
          { id: 'prj_1', slug: 'finance-ops' },
          { id: 'prj_2', slug: 'claims' },
        ],
      }),
      'GET /v1/variables': () => ({ data: [URL_VAR], nextCursor: null }),
      'PUT /v1/variables/X': () => ({ ...URL_VAR, name: 'X', created: true, changed: true }),
    });
    // A clone: the project's config at its root and the link beside it.
    writeFileSync(join(server.cwd, 'eigenpal.config.ts'), 'export default {};\n');
    mkdirSync(join(server.cwd, '.eigenpal'), { recursive: true });
    writeFileSync(
      join(server.cwd, '.eigenpal/project.json'),
      JSON.stringify({
        version: 1,
        name: 'finance-ops',
        baseUrl: server.url,
        gitRepositoryPath: 'prj_1',
        remoteUrl: `${server.url}/projects/prj_1.git`,
        project: { id: 'prj_1', slug: 'finance-ops' },
      })
    );
    for (const argv of [
      ['variables', 'list'],
      ['variables', 'set', 'X', '1'],
    ]) {
      const r = await server.run(argv);
      expect(r.exitCode).toBe(0);
    }
    expect(server.callsTo('GET', '/v1/variables')[0]!.query).toMatchObject({ project: 'prj_1' });
    expect(server.calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ project: 'prj_1' });
  });
});

describe('variables delete', () => {
  test('needs a yes without a terminal; the plan names the scope', async () => {
    server = fakeServer({ 'GET /v1/variables': () => ({ data: [URL_VAR], nextCursor: null }) });
    const r = await server.run(['variables', 'delete', 'SANCTIONS_API_URL'], { env: PROJECT });
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({
      error: {
        code: 'confirmation_required',
        plan: { name: 'SANCTIONS_API_URL', scope: 'project' },
      },
    });
    expect(server.calls.some((s) => s.method === 'DELETE')).toBe(false);
  });

  test('--yes deletes it in the project', async () => {
    server = fakeServer({
      'GET /v1/variables': () => ({ data: [URL_VAR], nextCursor: null }),
      'DELETE /v1/variables/SANCTIONS_API_URL': () => ({ ...URL_VAR, deleted: true }),
    });
    const r = await server.run(['variables', 'delete', 'SANCTIONS_API_URL', '--yes'], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls.at(-1)!.query).toEqual({ project: 'finance-ops' });
  });

  test('an unknown name exits 5 without deleting', async () => {
    server = fakeServer({ 'GET /v1/variables': () => ({ data: [], nextCursor: null }) });
    const r = await server.run(['variables', 'delete', 'NOPE', '--yes'], { env: PROJECT });
    expect(r.exitCode).toBe(5);
    expect(server.calls.some((s) => s.method === 'DELETE')).toBe(false);
  });
});
