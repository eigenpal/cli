/**
 * The CLI reference rendered from the command table: one Markdown page per
 * top-level command (a verb, or a noun with its commands), plus the global
 * flags, the error catalog and the whole tree. `scripts/generate-cli-docs.ts`
 * writes them to `packages/cli/src/skill/reference/cli/`; the docs bundle and
 * the public docs site (`apps/docs/cli`) are made from those files.
 */
import { GLOBAL_FLAGS } from './define';
import { renderErrorCatalog } from './errors';
import { GUIDES } from './guides';
import { resultShape } from './help';
import { flagLabel, GROUP_TITLES, synopsis } from './tree';
import type { CommandDef, CommandGroup } from './types';

export interface DocsPage {
  /** File name in `packages/cli/src/skill/reference/cli/` without `.md`: `runs`, `global-flags`. */
  name: string;
  /** Topic as `eigenpal docs read` takes it: `cli/runs`. */
  topic: string;
  title: string;
  markdown: string;
}

/** What a noun holds, for the first line of its page. */
const NOUN_SUMMARIES: Record<string, string> = {
  automations:
    'The workflows, agents, parsers and extractors of a project: what is in this folder, or what is live, and what one of them takes and returns.',
  runs: 'Runs of automations: list them, read one, follow its log, download its files, cancel, rerun and compare.',
  experiments:
    'Experiments started by `eigenpal eval`: list them, read the results by example, compare two and cancel one.',
  datasets: [
    'Dataset examples are folders in the project you edit and commit. These commands turn a run into an example and ask a person to check examples.',
    "**Where datasets live.** In the `dataset/` folder next to the automation's definition, in the project's repository, on EigenPal Git, GitHub and GitLab alike. Files use Git LFS when the repository's `.gitattributes` tracks them, else they are plain Git files. The dataset is promoted with the definition, so every environment evaluates the dataset of the commit it runs.",
    "The `dataset/` folder is the automation's eval suite: every example runs with `eigenpal eval` (`--example <name>` runs some) and on a pull request. The pull request check reads the examples where they are and imports nothing; with no example it is neutral (not checked).",
  ].join('\n\n'),
  releases: 'The numbered releases of a project: list them, read one, withdraw one and restore it.',
  reviews:
    'Tasks that wait for a person, from paused runs and verification queues: list them, read one, edit a field, approve, reject and download its files.',
  verification:
    'Send records to a verification queue and pull what a person decided. Deciding, assigning a task and giving access to a queue need a signed-in person in Studio: every record links to its page.',
  variables:
    'Variables and secrets of a project or the organization. Values are set from stdin or a file and never printed.',
  projects: 'The projects you can open.',
  models: 'The text, vision and OCR models your organization can use.',
  'email-servers': 'Email servers the organization sends mail through.',
  routes:
    'Manage legacy promotion routes (deprecated). For new projects, set environments in eigenpal.config.ts. The Helm module map locks legacy route editing.',
  auth: 'Sign in to an EigenPal server and switch between saved sign-ins.',
  docs: 'The EigenPal documentation that ships with this CLI version, offline.',
  skill: 'Install the EigenPal skill for coding agents (Claude Code, Cursor, Codex and others).',
};

/** A table cell: pipes escaped, so `<a|b>` stays one cell. */
const cell = (text: string) => text.replace(/\|/g, '\\|');

function heading(level: number, text: string): string {
  return `${'#'.repeat(level)} ${text}`;
}

/** The sections of one command, headings starting at `level`. */
function commandSections(c: CommandDef, level: number): string[] {
  const lines = [
    '```text',
    `eigenpal ${c.path}${synopsis(c) ? ` ${synopsis(c)}` : ''}`,
    '```',
    '',
    heading(level, 'Examples'),
    '',
    '```bash',
    ...c.examples,
    '```',
  ];
  if (c.args?.length)
    lines.push(
      '',
      heading(level, 'Arguments'),
      '',
      '| Argument | Meaning |',
      '| --- | --- |',
      ...c.args.map(
        (a) => `| \`${a.name}\` | ${cell(a.summary)}${a.required ? ' (required)' : ''} |`
      )
    );
  const flags = (c.flags ?? []).filter((f) => !f.hidden);
  if (flags.length)
    lines.push(
      '',
      heading(level, 'Flags'),
      '',
      '| Flag | Meaning |',
      '| --- | --- |',
      ...flags.map((f) => `| \`${cell(flagLabel(f))}\` | ${cell(f.summary)} |`)
    );
  lines.push(
    '',
    heading(level, 'Output'),
    '',
    c.content
      ? 'Printed as it is; `--json` wraps it.'
      : 'JSON with `--json`, automatic when stdout is not a terminal:',
    '',
    '```text',
    resultShape(c),
    '```',
    '',
    heading(level, 'Exit codes'),
    '',
    '| Code | Meaning |',
    '| --- | --- |',
    ...Object.entries(c.exitCodes).map(([code, text]) => `| ${code} | ${cell(text ?? '')} |`),
    '',
    c.confirm === 'consequential'
      ? 'Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.'
      : c.confirm === 'read'
        ? 'Reads only; never asks.'
        : 'Changes nothing that cannot be undone; never asks.'
  );
  if (c.seeAlso?.length)
    lines.push('', `See also: ${c.seeAlso.map((s) => `\`${s}\``).join(', ')}.`);
  return lines;
}

function page(top: string, commands: CommandDef[]): DocsPage {
  const single = commands.length === 1 && commands[0]!.path === top;
  const lines = [heading(1, `eigenpal ${top}`), ''];
  if (single) {
    const c = commands[0]!;
    lines.push(c.summary, ...(c.description ? ['', c.description] : []), '');
    lines.push(...commandSections(c, 2));
  } else {
    lines.push(NOUN_SUMMARIES[top] ?? `The \`eigenpal ${top}\` commands.`, '');
    lines.push(
      '| Command | What it does |',
      '| --- | --- |',
      ...commands.map(
        (c) =>
          `| \`${cell(`eigenpal ${c.path}${synopsis(c) ? ` ${synopsis(c)}` : ''}`)}\` | ${cell(c.summary)} |`
      ),
      ''
    );
    for (const c of commands) {
      lines.push(heading(2, `eigenpal ${c.path}`), '', c.summary, '');
      if (c.description) lines.push(c.description, '');
      lines.push(...commandSections(c, 3), '');
    }
  }
  lines.push(
    '',
    'Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.'
  );
  return {
    name: top,
    topic: `cli/${top}`,
    title: `eigenpal ${top}`,
    markdown: `${lines.join('\n').trimEnd()}\n`,
  };
}

/** The tree in its three groups, one line per command. */
function surface(commands: readonly CommandDef[]): string {
  const lines = [
    '# eigenpal CLI surface',
    '',
    'Every `eigenpal` command. Run `eigenpal <command> --help` for one of them, or `eigenpal --help --json` for the whole tree as one document.',
  ];
  for (const group of Object.keys(GROUP_TITLES) as CommandGroup[]) {
    const inGroup = commands.filter((c) => c.group === group);
    if (!inGroup.length) continue;
    lines.push('', `## ${GROUP_TITLES[group]}`, '', '```text');
    for (const c of inGroup)
      lines.push(`eigenpal ${c.path}${synopsis(c) ? ` ${synopsis(c)}` : ''}`);
    lines.push('```');
  }
  return `${lines.join('\n')}\n`;
}

/** One page per top-level command, then global flags, errors and the surface. */
/** The variables the CLI reads, for the global flags page. */
const ENV_VARS: ReadonlyArray<readonly [string, string]> = [
  ['EIGENPAL_API_KEY', 'An API key to use instead of a saved sign-in (CI)'],
  [
    'EIGENPAL_BASE_URL',
    'The server of EIGENPAL_API_KEY (default the hosted service), as --base-url',
  ],
  ['EIGENPAL_PROFILE', 'The saved sign-in to use, as --profile'],
  ['EIGENPAL_PROJECT', 'The project to act on, as --project'],
  ['EIGENPAL_ENV', 'The environment to act on, as --env (not with --profile or --base-url)'],
  ['EIGENPAL_OUTPUT', '`human` or `json`: the output when stdout is not a terminal'],
  [
    'EIGENPAL_CONFIG_DIR',
    'The folder of the saved sign-ins (credentials.json); default $XDG_CONFIG_HOME/eigenpal, else ~/.config/eigenpal',
  ],
  [
    'NODE_EXTRA_CA_CERTS',
    "Read by Node.js: a PEM file with the certificate of your organization's own authority, for a server that uses one",
  ],
  [
    'NODE_USE_ENV_PROXY',
    'Read by Node.js (22.21 or later): `1` sends requests through the proxy in HTTPS_PROXY, which it ignores otherwise',
  ],
];

export function renderDocsPages(all: readonly CommandDef[]): DocsPage[] {
  const commands = all.filter((c) => !c.hidden);
  const tops = [...new Set(commands.map((c) => c.path.split(' ')[0]!))];
  const pages = tops.map((top) =>
    page(
      top,
      commands.filter((c) => c.path === top || c.path.startsWith(`${top} `))
    )
  );
  pages.push({
    name: 'global-flags',
    topic: 'cli/global-flags',
    title: 'Global flags',
    markdown: `# Global flags\n\nValid on every command, written after it.\n\n## Output\n\nJSON mode is on with \`--json\` or when stdout is not a terminal. Then stdout holds exactly one JSON document and stderr stays empty unless it is a terminal, so merging the two streams is safe, except with a command that waits for a run or an experiment (\`eval\`, \`run\`, \`release\`): it writes a \`waiting:\` or \`warning:\` line there that you need before it ends. Any command also writes a \`waiting:\` line there when a server has not answered a request after 10 seconds, or a file is still on its way to it, and again every 30 seconds: it names the server, and Ctrl+C stops the command. \`-q\` keeps both kinds of \`waiting:\` line away. Warnings are in the document as \`warnings: [{ code, message }]\` (always present, \`[]\` when none); progress lines only show on a terminal.\n\n## Flags\n\n| Flag | Meaning |\n| --- | --- |\n${GLOBAL_FLAGS.map((f) => `| \`${f.name === 'json' ? '--json, --no-json' : cell(flagLabel(f))}\` | ${cell(f.summary)} |`).join('\n')}\n\n## Versions\n\n\`eigenpal --version\` prints the CLI version and, when signed in, the version and address of the server (\`server unreachable\` when it does not answer within about 2 seconds). JSON: \`{ version, server: { version, url, reachable }, cliVersionWarning }\`. The CLI should match the server: when it is on another major or minor version, or behind it, every JSON document carries \`cliVersionWarning\` with the command that installs the matching CLI (\`npm i -g @eigenpal/cli@<server version>\`), and a person sees the same line on stderr at most once a day per server.\n\n## Environment variables\n\nA flag wins over its variable.\n\n| Variable | Meaning |\n| --- | --- |\n${ENV_VARS.map(([name, meaning]) => `| \`${name}\` | ${cell(meaning)} |`).join('\n')}\n`,
  });
  pages.push({
    name: 'errors',
    topic: 'cli/errors',
    title: 'Errors and exit codes',
    markdown: `# Errors and exit codes\n\nA failure in JSON mode prints \`{ "error": { code, message, hint, next, exitCode, status, requestId, issues, docs }, "warnings": [] }\` on stdout; the human line goes to stderr only when stderr is a terminal. Scripts branch on \`code\`, never on \`message\`.\n\n${renderErrorCatalog()}\n`,
  });
  for (const guide of GUIDES)
    pages.push({
      name: guide.name,
      topic: `cli/${guide.name}`,
      title: guide.title,
      markdown: guide.markdown,
    });
  pages.push({
    name: 'surface',
    topic: 'cli/surface',
    title: 'eigenpal CLI surface',
    markdown: surface(commands),
  });
  return pages;
}
