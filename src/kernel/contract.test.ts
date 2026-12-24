/**
 * The kernel's contract (CLI_SPEC 4, 5, 7, 9, 13 row K): every declared
 * command is complete, no command declares a global flag, a piped command
 * prints exactly one JSON document, confirmation behaves, help fits.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allCommands } from '../commands-v1';
import { confirm } from './confirm';
import { defineCommand, DRY_RUN, pending, RESERVED_FLAG_NAMES } from './define';
import { renderCommandHelp, renderRootHelp } from './help';
import { emitRecord, progress, warning } from './output';
import { runInProcess } from './testing';
import type { CommandDef } from './types';

const commands = allCommands();

/** Shell words of an example, without redirections and pipes. */
function words(example: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(example); m; m = re.exec(example)) {
    const word = m[1] ?? m[2] ?? m[3]!;
    if (m[3] && /^[<>|]/.test(m[3])) break;
    out.push(word);
  }
  return out;
}

/** The table with every handler replaced by a stub that returns what it parsed. */
const stubbed: CommandDef[] = commands.map((c) => ({
  ...c,
  handler: (ctx) => ({ path: c.path, args: ctx.args, flags: ctx.flags }),
}));

describe('every declared command', () => {
  for (const c of commands) {
    describe(c.path, () => {
      test('has 3 to 5 examples, result keys and exit codes', () => {
        expect(c.examples.length).toBeGreaterThanOrEqual(3);
        expect(c.examples.length).toBeLessThanOrEqual(5);
        expect(c.result.length).toBeGreaterThan(0);
        expect(Object.keys(c.exitCodes)).toContain('0');
      });

      if (c.path.endsWith(' list'))
        test('pages like every list: --limit, --cursor, --all', () => {
          const names = (c.flags ?? []).map((f) => f.name);
          expect(names).toEqual(expect.arrayContaining(['limit', 'cursor', 'all']));
        });

      test('no flag reads a file by name: text values take @file and -', () => {
        expect((c.flags ?? []).filter((f) => f.name.endsWith('-file'))).toEqual([]);
      });

      test('names its SDK link: a route, or why it has none', () => {
        expect(c.sdk, `${c.path} has no sdk`).toBeDefined();
        if ('local' in c.sdk) {
          expect(c.sdk.local.trim().length, `${c.path}: a local command says why`).toBeGreaterThan(
            10
          );
        } else {
          expect(c.sdk.op).toMatch(/^[a-z][A-Za-z]*(\.[a-z][A-Za-z]*)+$/);
          for (const op of c.sdk.also ?? []) expect(op).not.toBe(c.sdk.op);
        }
      });

      test('declares no global flag and no `no-` flag', () => {
        for (const f of c.flags ?? []) {
          expect(RESERVED_FLAG_NAMES.has(f.name), `--${f.name} is global`).toBe(false);
          expect(f.name.startsWith('no-'), `--${f.name}: declare the positive name`).toBe(false);
          expect(f.name).toMatch(/^[a-z][a-z0-9-]*$/);
        }
      });

      test('help has the five parts and fits in 40 lines', () => {
        const help = renderCommandHelp(c);
        expect(help.split('\n').length).toBeLessThanOrEqual(41);
        const order = ['Examples', 'Flags', 'Output', 'Exit codes'].map((h) =>
          help.indexOf(`\n${h}`)
        );
        expect(order.every((i) => i > 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
      });

      test('user-facing text has no em-dash and no internal words', () => {
        const text = [
          c.summary,
          c.description ?? '',
          ...c.examples,
          ...Object.values(c.exitCodes),
        ].join('\n');
        expect(text).not.toContain('—');
        expect(text).not.toMatch(/\b(tenant|dev draft|digest|source package)\b/i);
      });

      if (c.confirm === 'consequential')
        test('a consequential command takes --dry-run', () => {
          expect((c.flags ?? []).some((f) => f.name === DRY_RUN.name)).toBe(true);
        });

      for (const example of c.examples.filter((e) => e.startsWith(`eigenpal ${c.path}`)))
        test(`example parses: ${example}`, async () => {
          const r = await runInProcess(words(example).slice(1), { commands: stubbed });
          expect(r.stderr).toBe('');
          expect(r.exitCode).toBe(0);
          expect(r.stdout).toContain(c.path);
        });
    });
  }
});

describe('eigenpal --help', () => {
  test('shows the three groups, one line per command', () => {
    const help = renderRootHelp(commands);
    expect(help).toContain('Project verbs');
    expect(help).toContain('Records');
    expect(help).toContain('Organization and reference');
    expect(help).toContain('  auth git-credential');
    for (const c of commands) expect(help).toContain(`  ${c.path}`);
    // One line per command: a long usage never pushes its summary onto a line of its own.
    expect(help).not.toMatch(/\n {20,}\S/);
  });

  test('a reader that closes the pipe early (`| head`) ends it quietly, exit 0', async () => {
    // A real pipe into `head`, which exits after one byte while the CLI still writes.
    const cli = new URL('../cli.ts', import.meta.url).pathname;
    const child = Bun.spawn(
      ['bash', '-c', `bun "${cli}" --help --json | head -c 1 >/dev/null; exit \${PIPESTATUS[0]}`],
      { stdout: 'pipe', stderr: 'pipe' }
    );
    const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(stderr).not.toContain('EPIPE');
    expect(code).toBe(0);
  });

  test('--help --json prints the whole tree with flags, examples, result keys, exit codes and errors', async () => {
    const r = await runInProcess(['--help', '--json']);
    const doc = r.json<{
      commands: Array<{
        path: string;
        flags: unknown[];
        examples: string[];
        result: string[];
        exitCodes: object;
      }>;
      errors: Array<{ code: string; exitCode: number }>;
      globalFlags: Array<{ name: string }>;
    }>();
    expect(doc.commands).toHaveLength(commands.length);
    expect(doc.errors.find((e) => e.code === 'confirmation_required')?.exitCode).toBe(2);
    expect(doc.globalFlags.map((f) => f.name)).toEqual([
      'json',
      'yes',
      'quiet',
      'project',
      'env',
      'profile',
      'base-url',
    ]);
  });

  test('a command help on a pipe is the help text, not JSON', async () => {
    const r = await runInProcess(['runs', 'get', '--help']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.startsWith('eigenpal runs get <run>')).toBe(true);
  });

  test('a noun alone prints its commands', async () => {
    const r = await runInProcess(['runs']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('eigenpal runs compare <run> <other-run>');
  });

  test('--version prints the version', async () => {
    // No sign-in: the CLI version alone (a sign-in would also ask its server).
    const home = mkdtempSync(join(tmpdir(), 'eigenpal-version-home-'));
    const r = await runInProcess(['--version'], {
      env: { HOME: home, EIGENPAL_CONFIG_DIR: undefined, EIGENPAL_API_KEY: undefined },
    });
    rmSync(home, { recursive: true, force: true });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toMatch(/^(\d+\.\d+\.\d+|dev)/);
  });
});

const record = defineCommand({
  path: 'things get',
  lane: 'K',
  group: 'records',
  summary: 'A thing.',
  args: [{ name: 'thing', summary: 'Thing id', required: true }],
  examples: ['eigenpal things get t_1', 'eigenpal things get t_2', 'eigenpal things get t_3'],
  result: ['id', 'url'],
  exitCodes: { 0: 'shown' },
  confirm: 'read',
  sdk: { local: 'A test command only.' },
  handler: (ctx) => emitRecord({ id: ctx.args.thing, url: null }),
});

const broken = defineCommand({
  ...record,
  path: 'things break',
  handler: () => {
    throw new Error('boom');
  },
});

const twice = defineCommand({
  ...record,
  path: 'things twice',
  handler: (ctx) => {
    emitRecord({ id: ctx.args.thing });
    emitRecord({ id: ctx.args.thing });
  },
});

const destroy = defineCommand({
  ...record,
  path: 'things delete',
  flags: [DRY_RUN],
  confirm: 'consequential',
  handler: async (ctx) => {
    if (
      !(await confirm(ctx, { summary: `Delete ${String(ctx.args.thing)}`, thing: ctx.args.thing }))
    )
      return;
    emitRecord({ id: ctx.args.thing, deleted: true });
  },
});

const chatty = defineCommand({
  ...record,
  path: 'things chatty',
  handler: (ctx) => {
    progress('Working...');
    warning('thing_old', 'This thing is old.');
    // Old library code that still writes to stderr itself.
    console.error('legacy note');
    if (ctx.args.thing === 'fail') throw new Error('boom');
    emitRecord({ id: ctx.args.thing, url: null });
  },
});

const contentThatFails = defineCommand({
  ...record,
  path: 'things print',
  content: true,
  handler: () => {
    warning('thing_old', 'This thing is old.');
    throw new Error('boom');
  },
});

const table = [record, broken, twice, destroy, chatty, contentThatFails];

function oneDocument(stdout: string): unknown {
  // Exactly one JSON document: parses as a whole.
  return JSON.parse(stdout);
}

describe('output contract', () => {
  test('piped: one JSON document on success', async () => {
    const r = await runInProcess(['things', 'get', 't_1'], { commands: table });
    expect(r.exitCode).toBe(0);
    expect(oneDocument(r.stdout)).toEqual({ id: 't_1', url: null, warnings: [] });
  });

  test('a content command that fails still shows its warnings', async () => {
    const r = await runInProcess(['things', 'print', 't_1'], { commands: table });
    expect(r.exitCode).toBe(1);
    expect(r.stdout + r.stderr).toContain('This thing is old.');
    const person = await runInProcess(['things', 'print', 't_1'], {
      commands: table,
      terminal: { stdoutIsTTY: true, stderrIsTTY: false },
    });
    expect(person.stderr).toContain('This thing is old.');
  });

  test('both streams piped: exactly one JSON document and nothing on stderr; warnings inside it', async () => {
    const r = await runInProcess(['things', 'chatty', 't_1'], { commands: table });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(oneDocument(r.stdout)).toEqual({
      id: 't_1',
      url: null,
      warnings: [
        { code: 'thing_old', message: 'This thing is old.' },
        { code: 'note', message: 'legacy note' },
      ],
    });
    const failed = await runInProcess(['things', 'chatty', 'fail'], { commands: table });
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toBe('');
    expect(oneDocument(failed.stdout)).toMatchObject({
      error: { code: 'internal', message: 'boom' },
      warnings: [{ code: 'thing_old' }, { code: 'note' }],
    });
  });

  test('stdout piped, stderr a terminal: progress, warnings and the error line show there too', async () => {
    const r = await runInProcess(['things', 'chatty', 'fail'], {
      commands: table,
      terminal: { stderrIsTTY: true },
    });
    expect(r.stderr).toContain('Working...');
    expect(r.stderr).toContain('This thing is old.');
    expect(r.stderr).toContain('✗ boom');
    expect(oneDocument(r.stdout)).toMatchObject({ warnings: [{ code: 'thing_old' }] });
  });

  test('piped: one JSON envelope on failure, nothing on stderr', async () => {
    const r = await runInProcess(['things', 'break', 't_1'], { commands: table });
    expect(r.exitCode).toBe(1);
    expect(oneDocument(r.stdout)).toMatchObject({
      error: {
        code: 'internal',
        message: 'boom',
        exitCode: 1,
        hint: expect.any(String),
        next: [],
        issues: [],
        status: null,
        requestId: null,
      },
      warnings: [],
    });
    expect(r.stderr).toBe('');
  });

  test('piped: one JSON envelope for an unknown command', async () => {
    const r = await runInProcess(['things', 'show', 't_1'], { commands: table });
    expect(r.exitCode).toBe(2);
    expect(oneDocument(r.stdout)).toMatchObject({
      error: { code: 'unknown_command', next: ['eigenpal things get t_1'] },
    });
  });

  test('a not-yet-built command fails with not_implemented and its lane', async () => {
    const unbuilt = defineCommand({
      path: 'things pending',
      lane: 'R',
      group: 'records',
      summary: 'Not built yet.',
      examples: ['eigenpal things pending'],
      result: ['id'],
      exitCodes: { 0: 'never' },
      confirm: 'read',
      sdk: { local: 'A test command only.' },
      handler: pending('R'),
    });
    const r = await runInProcess(['things', 'pending'], { commands: [unbuilt] });
    expect(r.exitCode).toBe(1);
    expect(oneDocument(r.stdout)).toMatchObject({
      error: { code: 'not_implemented', message: expect.stringContaining('lane R') },
    });
  });

  test('a second emit is refused: never two documents', async () => {
    const r = await runInProcess(['things', 'twice', 't_1'], { commands: table });
    expect(r.exitCode).toBe(1);
    expect(r.stdout.split('\n{').length).toBe(2);
  });

  test('a terminal gets human output; --json turns JSON on, --no-json and EIGENPAL_OUTPUT=human off', async () => {
    const human = await runInProcess(['things', 'get', 't_1'], { commands: table, tty: true });
    expect(human.stdout).toMatch(/id\s+t_1/);
    const json = await runInProcess(['things', 'get', 't_1', '--json'], {
      commands: table,
      tty: true,
    });
    expect(oneDocument(json.stdout)).toEqual({ id: 't_1', url: null, warnings: [] });
    const off = await runInProcess(['things', 'get', 't_1', '--no-json'], { commands: table });
    expect(off.stdout).toMatch(/id\s+t_1/);
    const env = await runInProcess(['things', 'get', 't_1'], {
      commands: table,
      env: { EIGENPAL_OUTPUT: 'human' },
    });
    expect(env.stdout).toMatch(/id\s+t_1/);
  });

  test('human errors: the message and the hint on stderr, nothing on stdout', async () => {
    const r = await runInProcess(['things', 'break', 't_1'], { commands: table, tty: true });
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('✗ boom');
    expect(r.stderr).toContain('bug in the EigenPal CLI');
  });

  test('content commands print as they are on a pipe, wrapped only with --json', async () => {
    const plain = await runInProcess(['completion', 'bash']);
    expect(plain.exitCode).toBe(0);
    expect(plain.stdout).toContain('complete -F _eigenpal eigenpal');
    const wrapped = await runInProcess(['completion', 'zsh', '--json']);
    expect(oneDocument(wrapped.stdout)).toMatchObject({
      content: expect.stringContaining('#compdef eigenpal'),
    });
  });

  test('a missing argument is exit 2 missing_argument', async () => {
    const r = await runInProcess(['things', 'get'], { commands: table });
    expect(r.exitCode).toBe(2);
    expect(oneDocument(r.stdout)).toMatchObject({ error: { code: 'missing_argument' } });
  });

  test('a bad number or duration is exit 2 invalid_value', async () => {
    const r = await runInProcess(['runs', 'get', 'run_1', '--timeout', 'soon'], {
      commands: stubbed,
    });
    expect(r.exitCode).toBe(2);
    expect(oneDocument(r.stdout)).toMatchObject({ error: { code: 'invalid_value' } });
  });

  test('flags parse to their declared types and defaults; every boolean takes --no-', async () => {
    const r = await runInProcess(
      ['runs', 'get', 'run_1', '--timeout', '90s', '--no-wait', '--wait'],
      { commands: stubbed }
    );
    expect(r.json<{ flags: Record<string, unknown> }>().flags).toMatchObject({
      timeout: 90_000,
      wait: true,
    });
    const run = await runInProcess(['run', 'x', '--no-wait', '--input', 'a=1', '--input', 'b=2'], {
      commands: stubbed,
    });
    expect(run.json<{ flags: Record<string, unknown> }>().flags).toMatchObject({
      wait: false,
      input: ['a=1', 'b=2'],
    });
    const said = await runInProcess(['run', 'x', '--wait'], { commands: stubbed });
    expect(said.json<{ flags: Record<string, unknown> }>().flags.wait).toBe(true);
  });

  test('`run` refuses an undeclared --<input> flag and names the --input form', async () => {
    const r = await runInProcess(['run', 'payment-review', '--amount', '7200', 'doc.pdf']);
    expect(r.exitCode).toBe(2);
    expect(oneDocument(r.stdout)).toMatchObject({
      error: {
        code: 'unknown_flag',
        next: ['eigenpal run payment-review --input amount=7200 doc.pdf'],
      },
    });
  });
});

describe('confirmation', () => {
  test('without a terminal and without --yes: confirmation_required, exit 2, with the plan', async () => {
    const r = await runInProcess(['things', 'delete', 't_1'], { commands: table });
    expect(r.exitCode).toBe(2);
    expect(oneDocument(r.stdout)).toMatchObject({
      error: {
        code: 'confirmation_required',
        exitCode: 2,
        plan: { summary: 'Delete t_1', thing: 't_1' },
        applied: false,
        next: ['eigenpal things delete t_1 --yes'],
      },
    });
  });

  test('--dry-run prints the plan and exits 0, with or without --yes', async () => {
    for (const argv of [
      ['things', 'delete', 't_1', '--dry-run'],
      ['things', 'delete', 't_1', '--dry-run', '--yes'],
    ]) {
      const r = await runInProcess(argv, { commands: table });
      expect(r.exitCode).toBe(0);
      expect(oneDocument(r.stdout)).toEqual({
        plan: { summary: 'Delete t_1', thing: 't_1' },
        applied: false,
        warnings: [],
      });
    }
  });

  test('--yes (and -y) does it', async () => {
    for (const flag of ['--yes', '-y']) {
      const r = await runInProcess(['things', 'delete', 't_1', flag], { commands: table });
      expect(r.exitCode).toBe(0);
      expect(oneDocument(r.stdout)).toEqual({ id: 't_1', deleted: true, warnings: [] });
    }
  });
});

describe('trace', () => {
  test('EIGENPAL_TRACE appends one line per invocation with secret values masked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eigenpal-trace-'));
    const file = join(dir, 'trace.jsonl');
    try {
      await runInProcess(
        ['variables', 'set', 'API_URL', 'https://x.example', '--description', 'x'],
        { env: { EIGENPAL_TRACE: file }, commands: stubbed }
      );
      await runInProcess(['auth', 'login', '--with-token', '--api-key', 'abc'], {
        env: { EIGENPAL_TRACE: file },
        commands: stubbed,
      });
      await runInProcess(['runs', 'show', 'r'], {
        env: { EIGENPAL_TRACE: file },
        commands: stubbed,
      });
      const lines = readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines).toHaveLength(3);
      expect(lines[0]).toMatchObject({
        argv: ['variables', 'set', 'API_URL', '***', '--description', 'x'],
        command: 'variables set',
        exitCode: 0,
        errorCode: null,
      });
      expect(lines[0].stdoutBytes).toBeGreaterThan(0);
      expect(typeof lines[0].durationMs).toBe('number');
      expect(lines[1].argv).toEqual(['auth', 'login', '--with-token', '--api-key', '***']);
      expect(lines[2]).toMatchObject({ command: null, exitCode: 2, errorCode: 'unknown_command' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
