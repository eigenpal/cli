/**
 * Confirmation (CLI_SPEC section 7). One mechanism for every consequential
 * command:
 *
 *   const ok = await confirm(ctx, { summary: 'Release finance-ops 1.8.0', version: '1.8.0' });
 *   if (!ok) return;          // --dry-run: the plan was printed, exit 0
 *   ...do it...
 *
 * - `--dry-run`: prints `{ plan, applied: false }`, returns false (exit 0).
 * - `--yes`: returns true.
 * - A terminal: prints the plan on stderr, asks `<question> (y/N)`; no throws `confirmation_required`.
 * - No terminal and no `--yes`: throws `confirmation_required` (exit 2) carrying `{ plan, applied: false }`.
 */
import { createInterface } from 'node:readline/promises';
import { CliError } from './errors';
import { emit, renderPlan, writeStderr } from './output';
import { terminal } from './terminal';
import type { HandlerContext } from './types';

export interface Plan {
  /** One line: what would happen. `Release finance-ops 1.8.0`. */
  summary: string;
  [key: string]: unknown;
}

export async function confirm(
  ctx: Pick<HandlerContext, 'flags' | 'global' | 'argv'>,
  plan: Plan,
  /** `next`: the command that applies the plan, when it says more than argv plus --yes (a size the server picked). */
  options: { question?: string; next?: string[] } = {}
): Promise<boolean> {
  if (ctx.flags.dryRun === true) {
    emit({ plan, applied: false }, () => `${renderPlan(plan)}Nothing changed (--dry-run).\n`);
    return false;
  }
  if (ctx.global.yes) return true;
  const question = options.question ?? `${plan.summary}?`;
  if (!terminal().stdinIsTTY || !terminal().stderrIsTTY)
    throw new CliError(
      'confirmation_required',
      `${plan.summary}: this needs a yes. Nothing changed.`,
      { data: { plan, applied: false }, next: options.next ?? withYes(ctx.argv) }
    );
  writeStderr(renderPlan(plan));
  const answer = await ask(`${question} (y/N) `);
  if (/^y(es)?$/i.test(answer.trim())) return true;
  throw new CliError('confirmation_required', 'Not confirmed. Nothing changed.', {
    hint: 'Run the command again and answer y, or add --yes.',
    data: { plan, applied: false },
    next: options.next ?? withYes(ctx.argv),
  });
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  // A closed stdin (Ctrl+D) answers no instead of leaving the question pending.
  const closed = new Promise<string>((done) => rl.once('close', () => done('')));
  try {
    return await Promise.race([rl.question(question).catch(() => ''), closed]);
  } finally {
    rl.close();
  }
}

/** The same command with `--yes`, ready to run (empty when the tokens are unknown). */
function withYes(argv: string[] | undefined): string[] {
  if (!argv?.length) return [];
  const quoted = argv
    .filter((t) => t !== '--dry-run')
    .map((t) => (/^[\w@%+=:,./-]+$/.test(t) ? t : `'${t.replace(/'/g, `'\\''`)}'`));
  return [`eigenpal ${quoted.join(' ')} --yes`];
}
