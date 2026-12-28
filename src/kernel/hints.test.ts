/**
 * Wrong guesses (CLI_SPEC 3, 10, 16 and the Round 0 guesses in
 * cli-r0/RESULTS.md): exit 2, the right error code, and a `next` that is
 * the corrected command with the caller's own arguments.
 */
import { describe, expect, test } from 'bun:test';
import { allCommands } from '../commands-v1';
import { hintProbes } from './hints';
import { runInProcess } from './testing';
import type { CommandDef } from './types';

const stubbed: CommandDef[] = allCommands().map((c) => ({ ...c, handler: () => ({ ok: true }) }));

type Case = [argv: string, code: string, next: string | null];

const CASES: Case[] = [
  // Promotion: routes are commands, tokens never are (MULTI_REPO_PROMOTION_SPEC 10.3)
  ['credentials list', 'unknown_command', 'eigenpal routes list'],
  ['promotion routes', 'unknown_command', 'eigenpal routes list'],
  // Round 0 (cli-r0/RESULTS.md), row by row
  ['run logs exec_8f2a --failed', 'unknown_command', 'eigenpal runs logs exec_8f2a --failed'],
  ['run logs exec_8f2a', 'unknown_command', 'eigenpal runs logs exec_8f2a'],
  ['runs show exec_8f2a', 'unknown_command', 'eigenpal runs get exec_8f2a'],
  ['release create --bump patch', 'unknown_command', 'eigenpal release --bump patch'],
  ['release --bump patch', 'unknown_flag', 'eigenpal release patch'],
  ['release --patch', 'unknown_flag', 'eigenpal release patch'],
  // curl's flag for a body
  ['api PUT /v1/x -d @b.json', 'unknown_flag', 'eigenpal api PUT /v1/x --data @b.json'],
  ['api PUT /v1/x -d=@b.json', 'unknown_flag', 'eigenpal api PUT /v1/x --data=@b.json'],
  ['runs list -o json', 'unknown_flag', 'eigenpal runs list --json'],
  ['ls', 'unknown_command', 'eigenpal automations list'],
  ['list', 'unknown_command', 'eigenpal automations list'],
  ['validate', 'unknown_command', 'eigenpal check'],
  [
    'automations inputs invoice-extraction',
    'unknown_command',
    'eigenpal automations get invoice-extraction',
  ],
  [
    'automations show invoice-extraction',
    'unknown_command',
    'eigenpal automations get invoice-extraction',
  ],
  [
    'automations inspect invoice-extraction',
    'unknown_command',
    'eigenpal automations get invoice-extraction',
  ],
  ['describe invoice-extraction', 'unknown_command', 'eigenpal automations get invoice-extraction'],
  [
    'runs list --workflow invoice-extraction --status failed',
    'unknown_flag',
    'eigenpal runs list --automation invoice-extraction --status failed',
  ],
  [
    'run download exec_8f2a --outputs',
    'unknown_command',
    'eigenpal runs download exec_8f2a --outputs',
  ],
  ['runs download exec_8f2a --outputs', 'unknown_flag', 'eigenpal runs download exec_8f2a'],
  ['run cancel exec_8f2a', 'unknown_command', 'eigenpal runs cancel exec_8f2a'],
  [
    'dataset run invoice-extraction --show-failures',
    'unknown_command',
    'eigenpal eval invoice-extraction --show-failures',
  ],
  ['dataset run invoice-extraction', 'unknown_command', 'eigenpal eval invoice-extraction'],
  ['experiments run invoice-extraction', 'unknown_command', 'eigenpal eval invoice-extraction'],
  ['eval invoice-extraction --show-failures', 'unknown_flag', 'eigenpal eval invoice-extraction'],
  [
    'experiment compare exp_41 exp_40',
    'unknown_command',
    'eigenpal experiments compare exp_41 exp_40',
  ],
  [
    'experiments diff exp_41 exp_40',
    'unknown_command',
    'eigenpal experiments compare exp_41 exp_40',
  ],
  ['runs diff run_1 run_2', 'unknown_command', 'eigenpal runs compare run_1 run_2'],
  ['release promote 1.7.0 --to staging', 'unknown_command', 'eigenpal promote 1.7.0 --to staging'],
  ['env rollback prod', 'unknown_command', 'eigenpal rollback --env prod'],
  ['rollback prod', 'usage', 'eigenpal rollback --env prod'],
  ['promote staging', 'usage', 'eigenpal promote --to staging'],
  ['promote 1.7.0 --env staging', 'usage', 'eigenpal promote 1.7.0 --to staging'],
  ['rollback --to 1.3.0', 'unknown_flag', 'eigenpal rollback 1.3.0'],
  [
    'secret set SANCTIONS_API_KEY',
    'unknown_command',
    'eigenpal variables set SANCTIONS_API_KEY --secret',
  ],
  [
    'secrets set SANCTIONS_API_KEY',
    'unknown_command',
    'eigenpal variables set SANCTIONS_API_KEY --secret',
  ],
  ['secrets list', 'unknown_command', 'eigenpal variables list'],
  ['project clone finance-ops ./finance-ops', 'unknown_command', 'eigenpal clone finance-ops'],
  ['review list --waiting', 'unknown_command', 'eigenpal reviews list --waiting'],
  ['reviews list --waiting', 'unknown_flag', 'eigenpal reviews list'],
  ['reviews list --state approved', 'unknown_flag', 'eigenpal reviews list --status approved'],
  ['tasks list', 'unknown_command', 'eigenpal reviews list'],
  ['tasks approve task_12', 'unknown_command', 'eigenpal reviews approve task_12'],
  ['review approve task_12', 'unknown_command', 'eigenpal reviews approve task_12'],
  ['run to-dataset exec_8f2a', 'unknown_command', 'eigenpal datasets add --from-run exec_8f2a'],
  [
    'dataset add-example --from exec_8f2a',
    'unknown_command',
    'eigenpal datasets add --from-run exec_8f2a',
  ],
  [
    'datasets add-example invoice-extraction --from-run exec_8f2a',
    'unknown_command',
    'eigenpal datasets add --from-run exec_8f2a',
  ],
  [
    'datasets add invoice-extraction --from-run exec_8f2a',
    'usage',
    'eigenpal datasets add --from-run exec_8f2a',
  ],
  ['datasets add --from exec_8f2a', 'unknown_flag', 'eigenpal datasets add --from-run exec_8f2a'],
  [
    'reviews request invoice-extraction',
    'unknown_command',
    'eigenpal datasets reviews create invoice-extraction',
  ],
  [
    'dataset review invoice-extraction',
    'unknown_command',
    'eigenpal datasets reviews create invoice-extraction',
  ],
  [
    'datasets review-request create invoice-extraction',
    'unknown_command',
    'eigenpal datasets reviews create invoice-extraction',
  ],
  // section 3 and the rest of section 16
  ['run list', 'unknown_command', 'eigenpal runs list'],
  ['run get run_1', 'unknown_command', 'eigenpal runs get run_1'],
  ['release list', 'unknown_command', 'eigenpal releases list'],
  ['release get 1.8.0', 'unknown_command', 'eigenpal releases get 1.8.0'],
  [
    'run payment-review --input-json @case.json',
    'unknown_flag',
    'eigenpal run payment-review --input @case.json',
  ],
  ['release --version 1.9.0', 'unknown_flag', 'eigenpal release 1.9.0'],
  ['whoami', 'unknown_command', 'eigenpal status'],
  ['environments', 'unknown_command', 'eigenpal status'],
  ['env', 'unknown_command', 'eigenpal status'],
  [
    'variables set API_KEY abc --secret',
    'usage',
    'eigenpal variables set API_KEY @<path> --secret',
  ],
  ['variables rm API_KEY', 'unknown_command', 'eigenpal variables delete API_KEY'],
  // 1.0 lock-in: one way to say each thing
  ['run payment-review --live', 'unknown_flag', 'eigenpal run payment-review@live'],
  [
    'eval payment-review --live --no-wait',
    'unknown_flag',
    'eigenpal eval payment-review@live --no-wait',
  ],
  [
    'init invoices --template pdf-extraction',
    'unknown_flag',
    'eigenpal init invoices --starter pdf-extraction',
  ],
  ['init --template list', 'unknown_flag', 'eigenpal starters list'],
  ['skill install --tools claude,cursor', 'unknown_flag', 'eigenpal skill install claude cursor'],
  ['runs watch run_1', 'unknown_command', 'eigenpal runs get run_1 --wait'],
  ['runs fetch run_1', 'unknown_command', 'eigenpal runs download run_1'],
  // the old tree (section 10)
  ['workflow list', 'unknown_command', 'eigenpal automations list'],
  [
    'agents experiment run invoice-extraction',
    'unknown_command',
    'eigenpal eval invoice-extraction',
  ],
  ['workflow dataset push', 'unknown_command', null],
  ['deploy', 'unknown_command', 'eigenpal release --dry-run'],
  ['builds ls', 'unknown_command', null],
  // The old templates table has no command in 1.0: File templates are folders in the project.
  ['templates list', 'unknown_command', null],
  ['templates upload offer.docx', 'unknown_command', null],
  ['runs artifacts fetch run_1', 'unknown_command', 'eigenpal runs download run_1'],
  // near misses
  ['runs lst', 'unknown_command', 'eigenpal runs list'],
  ['runs list --limt 5', 'unknown_flag', 'eigenpal runs list --limit 5'],
  ['stauts', 'unknown_command', null],
];

describe('hints', () => {
  for (const [argv, code, next] of CASES)
    test(`eigenpal ${argv}`, async () => {
      const r = await runInProcess(argv.split(' '), { commands: stubbed });
      expect(r.exitCode).toBe(2);
      const error = r.json<{ error: { code: string; next: string[]; hint: string } }>().error;
      expect(error.code).toBe(code);
      expect(error.hint.length).toBeGreaterThan(0);
      if (next !== null) expect(error.next[0]).toBe(next);
    });

  test('`run <verb>` runs the automation when the project has one of that name', async () => {
    const before = hintProbes.automationExists;
    hintProbes.automationExists = (name) => name === 'list';
    try {
      const r = await runInProcess(['run', 'list'], { commands: stubbed });
      expect(r.exitCode).toBe(0);
    } finally {
      hintProbes.automationExists = before;
    }
  });

  test('a nearest-command hint names real commands', async () => {
    const r = await runInProcess(['stauts'], { commands: stubbed });
    expect(r.json<{ error: { hint: string } }>().error.hint).toContain('`eigenpal status`');
    // The argument after the mistyped command does not hide it.
    const withArgument = await runInProcess(['inti', 'payments'], { commands: stubbed });
    const { error } = withArgument.json<{ error: { hint: string; next: string[] } }>();
    expect(error.hint).toContain('`eigenpal init`');
    expect(error.next).toEqual(['eigenpal init payments']);
  });

  test('one letter is a guess only for a flag that begins with it', async () => {
    const r = await runInProcess(['runs', 'list', '-n', '5'], { commands: stubbed });
    expect(r.stdout + r.stderr).not.toContain('--env');
  });

  test('a human gets the hint and the corrected command on stderr', async () => {
    const r = await runInProcess(['run', 'list'], { commands: stubbed, tty: true });
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('Did you mean `eigenpal runs list`?');
    expect(r.stderr).toContain('eigenpal runs list');
  });
});
