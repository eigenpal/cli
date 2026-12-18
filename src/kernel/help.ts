/**
 * Help, written for agents (CLI_SPEC section 9). Every command's `--help` has
 * the same five parts (examples before flags) and fits in 40 lines;
 * `eigenpal --help` is the tree in three groups; `--help --json` is the whole
 * table as one document, from which completion and the docs are generated.
 */
import { CLI_VERSION } from '../lib/telemetry';
import { GLOBAL_FLAGS } from './define';
import { ERROR_CATALOG } from './errors';
import { flagLabel, GROUP_TITLES, leaves, synopsis, type TreeNode } from './tree';
import type { CommandDef, CommandGroup } from './types';

const EXIT_MEANINGS: Record<string, string> = {
  '0': 'Done, and the outcome is good (also --dry-run)',
  '1': 'It ran and the outcome is bad, or the server or network failed',
  '2': 'The command line is wrong, or it needs --yes',
  '3': 'Started, outcome not known yet: run the command in next',
  '4': 'Not signed in, key refused, or not allowed',
  '5': 'The thing named does not exist here',
  '6': 'The state does not allow it yet: do what hint says',
  '130': 'Interrupted',
};

function pad(rows: Array<[string, string]>, indent = '  ', wrap = true): string[] {
  const width = Math.min(34, Math.max(0, ...rows.map(([a]) => a.length)));
  return rows.map(([a, b]) =>
    a.length <= width
      ? `${indent}${a.padEnd(width)}  ${b}`
      : wrap
        ? `${indent}${a}\n${indent}${' '.repeat(width)}  ${b}`
        : `${indent}${a}  ${b}`
  );
}

export function resultShape(command: CommandDef): string {
  return `{ ${command.result.join(', ')} }`;
}

/** `eigenpal <path> --help`. */
export function renderCommandHelp(command: CommandDef): string {
  const head = `eigenpal ${command.path}${synopsis(command) ? ` ${synopsis(command)}` : ''}`;
  const out = [head, '', command.summary];
  if (command.description) out.push(command.description);
  out.push('', 'Examples', ...command.examples.map((e) => `  ${e}`));
  const flags = (command.flags ?? []).filter((f) => !f.hidden);
  out.push('', 'Flags');
  if (flags.length)
    out.push(
      ...pad(
        flags.map((f) => [
          flagLabel(f),
          `${f.summary}${f.required ? ' (required)' : ''}${f.repeatable && !/repeatable/.test(f.summary) ? ' (repeatable)' : ''}`,
        ])
      )
    );
  out.push('  Global flags: eigenpal --help');
  out.push(
    '',
    command.content ? 'Output (--json wraps it)' : 'Output (--json, automatic when piped)',
    `  ${resultShape(command)}`
  );
  out.push(
    '',
    'Exit codes',
    ...pad(Object.entries(command.exitCodes).map(([code, text]) => [code, text ?? '']))
  );
  if (command.seeAlso?.length) out.push('', 'See also', `  ${command.seeAlso.join('    ')}`);
  return `${out.join('\n')}\n`;
}

/** `eigenpal runs --help`: the commands of a noun, one line each. */
export function renderGroupHelp(node: TreeNode): string {
  const rows = leaves(node)
    .filter((c) => !c.hidden)
    .map((c): [string, string] => [
      `eigenpal ${c.path} ${synopsis(c)}`.trimEnd(),
      firstSentence(c.summary),
    ]);
  return `${['eigenpal ' + node.path.join(' '), '', ...pad(rows), '', `Run \`eigenpal ${node.path.join(' ')} <command> --help\` for one of them.`].join('\n')}\n`;
}

function firstSentence(text: string): string {
  const match = /^(.*?[.!?])(\s|$)/.exec(text);
  const sentence = match ? match[1]! : text;
  return sentence.length > 90 ? `${sentence.slice(0, 87)}...` : sentence;
}

/** The noun order of section 2.2 (records). */
const NOUN_ORDER = [
  'automations',
  'runs',
  'experiments',
  'datasets',
  'releases',
  'reviews',
  'verification',
  'variables',
  'projects',
  'models',
  'email-servers',
  'auth',
  'docs',
  'skill',
  'api',
  'completion',
];

function ordered(commands: CommandDef[]): CommandDef[] {
  const rank = (c: CommandDef) => {
    const i = NOUN_ORDER.indexOf(c.path.split(' ')[0]!);
    return i === -1 ? -1 : i;
  };
  return commands
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c);
}

/** `eigenpal --help`: the tree in three groups, one line each. */
export function renderRootHelp(commands: readonly CommandDef[]): string {
  const out = [
    'eigenpal: run, check and release EigenPal automations from a terminal or an agent.',
    '',
  ];
  for (const group of Object.keys(GROUP_TITLES) as CommandGroup[]) {
    const inGroup = ordered(commands.filter((c) => c.group === group && !c.hidden));
    if (!inGroup.length) continue;
    out.push(GROUP_TITLES[group]);
    out.push(
      ...pad(
        inGroup.map((c): [string, string] => [
          `${c.path} ${synopsis(c)}`.trimEnd(),
          firstSentence(c.summary),
        ]),
        '  ',
        false
      )
    );
    out.push('');
  }
  out.push('Global flags (after the command)');
  out.push(
    ...pad([
      ...GLOBAL_FLAGS.map((f): [string, string] => [
        f.name === 'json' ? '--json, --no-json' : flagLabel(f),
        f.summary,
      ]),
      ['-h, --help', 'Help for any command: eigenpal <command> --help'],
      ['-v, --version', 'The CLI version, and the server version when signed in'],
    ])
  );
  out.push('', 'The whole tree as JSON: eigenpal --help --json');
  return `${out.join('\n')}\n`;
}

/** `eigenpal --help --json`: the whole table as one document. */
export function helpDocument(commands: readonly CommandDef[]): Record<string, unknown> {
  return {
    cli: 'eigenpal',
    version: CLI_VERSION,
    globalFlags: GLOBAL_FLAGS.map(flagDocument),
    commands: ordered([...commands]).map((c) => ({
      path: c.path,
      group: c.group,
      summary: c.summary,
      description: c.description ?? null,
      usage: `eigenpal ${c.path}${synopsis(c) ? ` ${synopsis(c)}` : ''}`,
      args: (c.args ?? []).map((a) => ({
        name: a.name,
        summary: a.summary,
        required: Boolean(a.required),
        variadic: Boolean(a.variadic),
      })),
      flags: (c.flags ?? []).map(flagDocument),
      examples: c.examples,
      result: c.result,
      exitCodes: c.exitCodes,
      confirm: c.confirm,
      content: Boolean(c.content),
      hidden: Boolean(c.hidden),
      seeAlso: c.seeAlso ?? [],
    })),
    exitCodes: EXIT_MEANINGS,
    errors: Object.entries(ERROR_CATALOG).map(([code, e]) => ({
      code,
      exitCode: e.exitCode,
      when: e.when,
      hint: e.hint,
    })),
  };
}

function flagDocument(f: (typeof GLOBAL_FLAGS)[number]) {
  return {
    name: f.name,
    short: f.short ?? null,
    type: f.type,
    value: f.type === 'boolean' ? null : (f.value ?? `<${f.name}>`),
    summary: f.summary,
    choices: f.choices ?? null,
    repeatable: Boolean(f.repeatable),
    required: Boolean(f.required),
    default: f.default ?? null,
    negatable: f.type === 'boolean',
  };
}
