/**
 * Every `eigenpal ...` command shown in a code block of the public docs, the
 * agent skill and the project templates must exist in the 1.0 command table:
 * each word resolves to a command and each long flag is one that command (or
 * a global flag) accepts. Renaming or removing a command without updating the
 * docs fails here.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allCommands } from '../src/commands-v1';
import { allFlags, buildTree, childFor, type TreeNode } from '../src/kernel/tree';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DOCS_ROOT = join(REPO_ROOT, 'apps', 'docs');
/** Release notes and the changelog describe commands as they were. */
const SKIP = [/^releases\//, /^changelog\.mdx$/, /node_modules/];
const TEMPLATES = join(REPO_ROOT, 'packages', 'cli', 'src', 'templates');
const REFERENCES = join(REPO_ROOT, 'packages', 'cli', 'src', 'skill', 'reference');
const EXTRA = [
  'packages/cli/src/skill/SKILL.md',
  'packages/cli/README.md',
  'packages/cli/CLAUDE.md',
  'packages/automations/AUTHORING.md',
  'packages/workflow-migrate/project-template/README.md',
  // The hand-written agent references (the cli/ pages are generated from the table).
  ...readdirSync(REFERENCES)
    .filter((name) => name.endsWith('.md'))
    .map((name) => `packages/cli/src/skill/reference/${name}`),
  ...readdirSync(TEMPLATES, { recursive: true })
    .filter((path): path is string => typeof path === 'string' && /\.md$/.test(path))
    .map((path) => `packages/cli/src/templates/${path}`),
];

function documents(): Array<{ path: string; text: string }> {
  const pages = readdirSync(DOCS_ROOT, { recursive: true })
    .filter((path): path is string => typeof path === 'string' && path.endsWith('.mdx'))
    .filter((path) => !SKIP.some((rx) => rx.test(path)))
    .map((path) => ({
      path: `apps/docs/${path}`,
      text: readFileSync(join(DOCS_ROOT, path), 'utf8'),
    }));
  return [
    ...pages,
    ...EXTRA.map((path) => ({ path, text: readFileSync(join(REPO_ROOT, path), 'utf8') })),
  ];
}

const FENCE = /^[ \t]*```([^\n]*)\n([\s\S]*?)^[ \t]*```/gm;
const SHELL = /^(bash|sh|shell)\b/;

/** `eigenpal ...` invocations inside fenced code blocks, split on shell operators. `run`: a reader runs it as it is. */
function shownInBlocks(text: string): Array<{ args: string; run: boolean }> {
  const out: Array<{ args: string; run: boolean }> = [];
  for (const [, language, block] of text.matchAll(FENCE)) {
    // A line that ends in `\` goes on in the next one.
    for (const raw of block!.replace(/\s*\\\n\s*/g, ' ').split('\n')) {
      const parts =
        raw.replace(/(^|\s)#.*$/, '').match(/'[^']*'|"[^"]*"|<[^>]*>|\$\(|&&|[;|]|./g) ?? [];
      const segments = parts.map((part) => (/^(&&|[;|]|\$\()$/.test(part) ? '\n' : part)).join('');
      for (const segment of segments.split('\n')) {
        const match = /^\s*(?:\$\s+)?(?:bun run |npx |bunx )?eigenpal\s+(.*)$/.exec(segment);
        if (match) out.push({ args: match[1]!.trim(), run: SHELL.test(language!) });
      }
    }
  }
  return out;
}

/** Inline code outside fenced blocks: `eigenpal runs get <run> --full` in prose and tables. */
function shownInProse(text: string): string[] {
  const out: string[] = [];
  const prose = text.replace(/```[^\n]*\n[\s\S]*?```/g, '');
  for (const span of prose.match(/`eigenpal [^`\n]+`/g) ?? []) {
    for (const segment of span.slice(1, -1).split(/&&|\|\||\\?[|;]|\$\(/)) {
      const match = /^\s*eigenpal\s+(.*)$/.exec(segment);
      if (match) out.push(match[1]!.trim());
    }
  }
  return out;
}

/** Commands named in the help text of the command table itself: exit codes, descriptions, next hints. */
function tableTexts(): Array<{ path: string; text: string }> {
  return allCommands().map((c) => ({
    path: `command table: eigenpal ${c.path}`,
    text: [
      c.description ?? '',
      // `1: 'the run failed: eigenpal runs get <run> --full'`: the command after the colon.
      ...Object.values(c.exitCodes).map((t) =>
        (t ?? '').replace(
          /(^|: )(eigenpal [^`,;()]+)$/,
          (_, pre: string, cmd: string) => `${pre}\`${cmd.trim()}\``
        )
      ),
    ].join('\n'),
  }));
}

/** What an interactive zsh does not read as the page means it. */
function pasteProblems(block: string): string[] {
  const comments = block.match(/^[ \t]*#.*$/gm) ?? [];
  const commands = block.replace(/^[ \t]*#.*$/gm, '');
  // What is left is not quoted; `$(...)`, `${name%/*}` and placeholders are fine.
  const bare = commands.replace(/<[\w -]+>|\$\{[^}]*\}|'[^']*'|"(?:\\.|[^"\\])*"/g, '""');
  return [
    ...comments
      .filter((line) => /['"`;|&<>()*?[\]!{}$~\\]/.test(line.replace('#', '')))
      .map((line) => `a comment with a character the shell acts on: ${line.trim()}`),
    ...(bare.match(/^.*\S[ \t]+#(?:\s.*)?$/gm) ?? []).map(
      (line) => `a comment after a command, put it on the line above: ${line.trim()}`
    ),
    // `$?` is the last exit code, `[` alone a test, and `*` is there to match files.
    ...(bare.replace(/\$\?/g, '').match(/\S*(\?|[\w./]\[)\S*/g) ?? []).map(
      (word) => `a wildcard outside quotes: ${word}`
    ),
    ...(commands.replace(/'[^']*'/g, '').match(/"[^"\n]*![^"\s][^"\n]*"/g) ?? []).map(
      (word) => `a ! in double quotes: ${word}`
    ),
  ];
}

const tree = buildTree(allCommands());

/** The words of a command as a shell splits them, without their quotes. */
const wordsOf = (args: string): string[] =>
  (args.match(/(?:<[^>]*>|'[^']*'|"[^"]*"|[^\s'"<]|<)+/g) ?? []).map((w) => w.replace(/['"]/g, ''));

/** Problems with one invocation, or an empty list. `whole`: a command to run, so nothing it needs may be missing. */
function check(args: string, whole = false): string[] {
  const words = wordsOf(args);
  // `eigenpal <command> --help`, `eigenpal ...`: a placeholder, not a command.
  if (/^(<|\.\.\.)/.test(words[0] ?? '')) return [];
  let node: TreeNode = tree;
  let index = 0;
  for (; index < words.length && !node.command; index++) {
    const word = words[index]!;
    if (word.startsWith('-')) break;
    const child = childFor(node, word);
    if (!child)
      return [
        node === tree
          ? `unknown command \`${word}\``
          : `\`${word}\` is not a command of \`eigenpal ${node.path.join(' ')}\``,
      ];
    node = child;
  }
  const command = node.command;
  // `eigenpal --help`, `eigenpal runs` (a noun prints its commands).
  if (!command) return [];
  if (command.hidden) return [];
  const name = `\`eigenpal ${command.path}\``;
  const flags = new Map(allFlags(command).map((flag) => [flag.name, flag]));
  const problems: string[] = [];
  const given = new Set<string>();
  let positionals = 0;
  for (const rest = words.slice(index); rest.length > 0;) {
    const word = rest.shift()!;
    const [, long, inline] = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/.exec(word) ?? [];
    if (!long) {
      // `< key.txt`, `>out.json`, `2>&1` and `&` are the shell's; `-y` and `-q` are short flags.
      if (/^\d?[<>]{1,2}$/.test(word)) rest.shift();
      else if (/^(\d?>{1,2}\S+|&)$/.test(word)) continue;
      else if (word === '-' || !/^(-|[<>][^a-z])/i.test(word)) positionals++;
      continue;
    }
    if (long === 'help' || long === 'version') return problems;
    const flag = flags.get(long);
    if (!flag) {
      if (flags.get(long.replace(/^no-/, ''))?.type !== 'boolean' || !long.startsWith('no-'))
        problems.push(`${name} has no --${long} flag`);
      continue;
    }
    given.add(long);
    if (flag.type === 'boolean') continue;
    const value = inline ?? rest.shift();
    if (whole && value === undefined) problems.push(`${name}: --${long} needs a value`);
    if (value && flag.choices && !/[<|.]/.test(value) && !flag.choices.includes(value))
      problems.push(`${name}: --${long} is one of ${flag.choices.join(', ')}, not ${value}`);
  }
  const expected = command.args ?? [];
  if (positionals > expected.length && !expected.some((arg) => arg.variadic))
    problems.push(`${name} takes ${expected.length} arguments, not ${positionals}`);
  if (whole) {
    const missing = expected.slice(positionals).find((arg) => arg.required);
    if (missing) problems.push(`${name} needs <${missing.name}>`);
    for (const flag of flags.values())
      if (flag.required && !given.has(flag.name)) problems.push(`${name} needs --${flag.name}`);
  }
  return problems;
}

describe('documented CLI commands exist', () => {
  test('every eigenpal command in a docs code block is a 1.0 command', () => {
    const problems: string[] = [];
    for (const doc of [...documents(), ...tableTexts()]) {
      for (const [args, whole] of [
        ...shownInBlocks(doc.text).map(({ args, run }) => [args, run] as const),
        ...shownInProse(doc.text).map((args) => [args, false] as const),
      ])
        for (const problem of check(args, whole))
          problems.push(`${doc.path}: eigenpal ${args}\n    ${problem}`);
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  // People paste these into the terminal of a Mac: an interactive zsh, where a comment after a command is more
  // arguments ("No automation named #") and a quote in a comment waits for its end. A comment line of its own
  // only prints "command not found: #".
  test('shell samples for people work when pasted into zsh', () => {
    const problems = documents()
      .filter(({ path }) => !/\/skill\/|AUTHORING\.md|CLAUDE\.md|AGENTS\.md|\.github/.test(path))
      .flatMap(({ path, text }) =>
        [...text.matchAll(FENCE)]
          .filter(([, language]) => SHELL.test(language!))
          .flatMap(([, , block]) => pasteProblems(block!).map((problem) => `${path}: ${problem}`))
      );
    expect(problems, problems.join('\n')).toEqual([]);

    expect(pasteProblems('eigenpal check   # the rules\n')).toHaveLength(1);
    expect(pasteProblems("# the reviewer's corrections\ngit pull\n")).toHaveLength(1);
    expect(pasteProblems('eigenpal api GET /v1/runs?limit=1\n')).toHaveLength(1);
    expect(pasteProblems('git config helper "!eigenpal auth"\n')).toHaveLength(1);
    expect(
      pasteProblems("# The rules\ncurl 'https://a.example/b?c=1' -d '{\n \"a\": 1}'\n")
    ).toEqual([]);
  });

  test('the checker catches a removed command and an unknown flag', () => {
    expect(check('deploy --yes')).toEqual(['unknown command `deploy`']);
    expect(check('runs promote run_1')).toEqual(['`promote` is not a command of `eigenpal runs`']);
    expect(check('release patch --nope')).toEqual(['`eigenpal release` has no --nope flag']);
    expect(check('release patch --dry-run --json --no-wait')).toEqual([]);
    expect(check('runs ls --limit 5')).toEqual([]);
    // Inputs go through --input only.
    expect(check('run invoice-extraction --amount 7200')).toEqual([
      '`eigenpal run` has no --amount flag',
    ]);
    expect(check('run invoice-extraction --input amount=7200')).toEqual([]);
    expect(shownInBlocks('```bash\neigenpal check \\\n  --nope "a;b"\n```\n')).toEqual([
      { args: 'check --nope "a;b"', run: true },
    ]);
    expect(check('experiments get evb_1 --format pdf')).toHaveLength(1);
    expect(check('runs compare exec_1', true)).toEqual([
      '`eigenpal runs compare` needs <other-run>',
    ]);
    expect(check('runs get exec_1 exec_2')).toEqual([
      '`eigenpal runs get` takes 1 arguments, not 2',
    ]);
  });

  // A project's package.json is its own (a seeded or older project may have no format script), so the
  // guides every project's agent reads name no npm script; a template's own files only name its scripts.
  test('agent guides name no npm script; template files only the scripts their template has', () => {
    const generic = [
      'packages/cli/src/skill/SKILL.md',
      'packages/automations/AUTHORING.md',
      ...readdirSync(REFERENCES, { recursive: true })
        .filter((path): path is string => typeof path === 'string' && path.endsWith('.md'))
        .map((path) => `packages/cli/src/skill/reference/${path}`),
    ];
    const problems: string[] = [];
    for (const path of generic) {
      for (const m of readFileSync(join(REPO_ROOT, path), 'utf8').matchAll(/npm run ([\w:-]+)/g))
        problems.push(`${path}: names \`npm run ${m[1]}\``);
    }
    for (const template of readdirSync(TEMPLATES)) {
      let scripts: Record<string, string> = {};
      try {
        scripts = JSON.parse(
          readFileSync(join(TEMPLATES, template, 'package.json'), 'utf8')
        ).scripts;
      } catch {
        // a sample without its own package.json is copied into the payment-review template
        scripts = JSON.parse(
          readFileSync(join(TEMPLATES, 'payment-review', 'package.json'), 'utf8')
        ).scripts;
      }
      for (const file of readdirSync(join(TEMPLATES, template), { recursive: true })) {
        if (typeof file !== 'string' || !file.endsWith('.md')) continue;
        const text = readFileSync(join(TEMPLATES, template, file), 'utf8');
        for (const m of text.matchAll(/npm run ([\w:-]+)/g))
          if (!scripts[m[1]!]) problems.push(`templates/${template}/${file}: no script ${m[1]}`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});
