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

/** `eigenpal ...` invocations inside fenced code blocks, split on shell operators. */
function invocations(text: string): string[] {
  const out: string[] = [];
  for (const block of text.match(/```[^\n]*\n[\s\S]*?```/g) ?? []) {
    for (const raw of block.split('\n').slice(1, -1)) {
      for (const segment of raw.replace(/\s#.*$/, '').split(/&&|\|\||[|;]|\$\(/)) {
        const match = /^\s*(?:\$\s+)?(?:bun run |npx |bunx )?eigenpal\s+(.*)$/.exec(segment);
        if (match) out.push(match[1]!.trim());
      }
    }
  }
  // Inline code outside fenced blocks: `eigenpal runs get <run> --full` in prose and tables.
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

const tree = buildTree(allCommands());

/** Problems with one invocation, or an empty list. */
function check(args: string): string[] {
  const words = args.split(/\s+/).filter(Boolean);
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
  const known = new Set(['--help', '--version']);
  for (const flag of allFlags(command)) {
    known.add(`--${flag.name}`);
    if (flag.type === 'boolean') known.add(`--no-${flag.name}`);
  }
  return words
    .slice(index)
    .filter((word) => /^--[a-z]/.test(word))
    .map((word) => word.split('=')[0]!)
    .filter((flag) => !known.has(flag))
    .map((flag) => `\`eigenpal ${command.path}\` has no ${flag} flag`);
}

describe('documented CLI commands exist', () => {
  test('every eigenpal command in a docs code block is a 1.0 command', () => {
    const problems: string[] = [];
    for (const doc of [...documents(), ...tableTexts()]) {
      for (const args of invocations(doc.text)) {
        for (const problem of check(args))
          problems.push(`${doc.path}: eigenpal ${args}\n    ${problem}`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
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
