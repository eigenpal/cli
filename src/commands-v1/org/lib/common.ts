/**
 * Helpers shared by the lane O commands: writing a downloaded
 * file, reading a value from a file or stdin, and finding an automation by name.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { ambiguousAutomation, CliError, terminal } from '../../../kernel';
import type { ApiClient } from '../../../lib/client';

/**
 * Write downloaded bytes. `out` undefined: `./<fileName>`; a folder (existing,
 * or ending in `/`): `<out>/<fileName>`; `-`: stdout (returns null); else the
 * file itself. Returns the path written.
 */
export function writeDownload(
  bytes: Buffer,
  out: string | undefined,
  fileName: string
): string | null {
  if (out === '-') {
    // Binary content on stdout is the result of `--out -` (CLI_SPEC 4.2).
    process.stdout.write(bytes);
    return null;
  }
  const safeName = fileName.replace(/[/\\]/g, '_') || 'download';
  let target: string;
  if (!out) target = resolve(safeName);
  else if (out.endsWith('/') || (existsSync(out) && statSync(out).isDirectory()))
    target = resolve(join(out, safeName));
  else target = resolve(out);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  return target;
}

/** Drop one trailing newline (what `echo` and editors add). */
export function stripNewline(text: string): string {
  return text.replace(/\r?\n$/, '');
}

/** A file's text (`-` reads stdin), as a CliError when it cannot be read. */
export function readTextFile(path: string, flag: string): string {
  try {
    return readFileSync(path === '-' ? 0 : path, 'utf8');
  } catch (err) {
    throw new CliError(
      'invalid_value',
      `Could not read ${flag} ${path}: ${(err as Error).message}`,
      {
        hint: `Check the path given to ${flag}.`,
      }
    );
  }
}

/** Ask for a value on a terminal without echoing it (the prompt goes to stderr). */
export async function promptHidden(
  question: string,
  input: NodeJS.ReadableStream = process.stdin
): Promise<string> {
  const rl = createInterface({ input, output: process.stderr, terminal: true });
  const muted = rl as unknown as { _writeToOutput: (text: string) => void };
  let asked = false;
  muted._writeToOutput = (text: string) => {
    if (!asked) {
      asked = true;
      process.stderr.write(text);
    }
  };
  try {
    // Ctrl+D or a closed stdin ends the input without an answer: fail with a
    // message instead of leaving the promise pending (Node then warns about an
    // unsettled top-level await and exits 13).
    return await new Promise<string>((done, fail) => {
      let answered = false;
      rl.once('close', () => {
        if (!answered)
          fail(
            new CliError('usage', 'The input ended before anything was entered.', {
              hint: 'Run the command again and paste the value, or pipe it in with --with-token.',
            })
          );
      });
      rl.question(question, (answer) => {
        answered = true;
        done(answer);
      });
    });
  } finally {
    rl.close();
    process.stderr.write('\n');
  }
}

/** Whether stdin is piped (a value can be read from it without asking). */
export function stdinIsPiped(): boolean {
  return !terminal().stdinIsTTY;
}

export interface AutomationRow {
  id: string;
  /** The folder name. */
  name?: string;
  title?: string | null;
  projectId?: string | null;
}

/**
 * The ids of an automation named by its name, path or id (for list filters),
 * in the resolved project. Without a project the name must be in one project
 * only: in several it is `ambiguous_automation` (exit 2) naming them, never a
 * silent pick. A workflow and an agent of one name in one project are both.
 */
export async function automationIdsByName(
  client: ApiClient,
  name: string,
  project: string | null
): Promise<string[]> {
  if (/^(wf|awf|auto)_/.test(name)) return [name];
  return (await automationRowsByName(client, name, project)).map((a) => a.id);
}

/** The automations a name, path or id names (see {@link automationIdsByName}), as listed. */
export async function automationRowsByName(
  client: ApiClient,
  name: string,
  project: string | null
): Promise<AutomationRow[]> {
  if (/^(wf|awf|auto)_/.test(name)) return [{ id: name }];
  const slug = name.split('/').at(-1)!;
  const body = (await client.get('/v1/automations', {
    search: slug,
    limit: '100',
    ...(project ? { project } : {}),
  })) as { data?: AutomationRow[] };
  const rows = (body.data ?? []).filter(
    (a) => a.name === name || a.id === name || a.title === name
  );
  if (!rows.length) {
    // Projects are named by slug in messages, never by id.
    const label =
      project && /^prj_/.test(project)
        ? ((await projectSlugs(client)).get(project) ?? project)
        : project;
    throw new CliError(
      'not_found',
      `There is no automation named "${name}"${label ? ` in project ${label}` : ''}.`,
      {
        hint: 'See the automations with `eigenpal automations list`.',
        next: ['eigenpal automations list'],
      }
    );
  }
  const projects = [...new Set(rows.map((a) => a.projectId ?? null))];
  if (!project && projects.length > 1) {
    const slugs = await projectSlugs(client);
    throw ambiguousAutomation(
      name,
      projects.map((id) => (id ? (slugs.get(id) ?? id) : 'none')).sort()
    );
  }
  return rows;
}

/** The id of an automation named by its name, path or id (see {@link automationIdsByName}). */
export async function automationIdByName(
  client: ApiClient,
  name: string,
  project: string | null
): Promise<string> {
  return (await automationIdsByName(client, name, project))[0]!;
}

async function projectSlugs(client: ApiClient): Promise<Map<string, string>> {
  try {
    const body = (await client.get('/v1/projects', { limit: '100' })) as {
      data?: Array<{ id?: string; slug?: string }>;
    };
    return new Map(
      (body.data ?? []).flatMap((p) => (p.id && p.slug ? [[p.id, p.slug] as const] : []))
    );
  } catch {
    return new Map();
  }
}
