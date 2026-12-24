import { eigenpalGitProjectId, ROOT_CONFIG_FILE } from '@eigenpal/types';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { listProfiles } from './credentials';
import { excludeFromGit } from './git-exclude';

const connectionPath = '.eigenpal/project.json';
const endpoint = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  }, 'Use an HTTP(S) URL without credentials, query or fragment');
export const ProjectConnectionSchema = z.strictObject({
  version: z.literal(1),
  name: z.string().min(1).max(100),
  baseUrl: endpoint,
  gitRepositoryPath: z.string().min(1),
  remoteUrl: endpoint,
  /** The EigenPal project this clone is linked to. */
  project: z.strictObject({ id: z.string().min(1), slug: z.string().min(1) }),
});
export type ProjectConnection = z.infer<typeof ProjectConnectionSchema>;

export type RepoRoot = { root: string };

/** Nearest directory at or above `start` holding the root config. */
export function findRepoRoot(start: string = process.cwd()): RepoRoot | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, ROOT_CONFIG_FILE))) return { root: dir };
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export const projectRoot = (start = process.cwd()): string | undefined => findRepoRoot(start)?.root;

export function readProjectConnection(
  start = process.cwd()
): { root: string; connection: ProjectConnection } | undefined {
  const root = projectRoot(start);
  if (!root || !existsSync(join(root, connectionPath))) return undefined;
  const invalid = (why: string) =>
    new Error(
      `${join(root, connectionPath)} is not valid (${why}). Run \`eigenpal link --force\` to write it again.`
    );
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(root, connectionPath), 'utf8'));
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : String(error));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('not a JSON object');
  // A link from before every clone named its project: not linked, run `eigenpal link`.
  if (!(raw as { project?: unknown }).project) return undefined;
  const parsed = ProjectConnectionSchema.safeParse(raw);
  if (!parsed.success)
    throw invalid(
      parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'file'}: ${issue.message}`)
        .join('; ')
    );
  return { root, connection: parsed.data };
}

/**
 * The project a clone belongs to when its `origin` is a project repository on
 * EigenPal Git (`.../projects/prj_<id>.git`). A fresh clone has no
 * `.eigenpal/project.json` (it is not committed), so this names its project.
 * Undefined for any other origin.
 */
export const projectIdFromOrigin = eigenpalGitProjectId;

export { gitOrigin } from './git';

export async function writeProjectConnection(
  root: string,
  connection: ProjectConnection
): Promise<void> {
  const value = ProjectConnectionSchema.parse(connection);
  const file = join(root, connectionPath);
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
  hideProjectConnection(root);
}

/**
 * The link belongs to this machine. A repository whose .gitignore lacks `.eigenpal/` would show it as
 * an uncommitted change, which `eigenpal release` refuses.
 */
export function hideProjectConnection(root: string): void {
  try {
    excludeFromGit(
      root,
      dirname(join(root, connectionPath)),
      'The link of this clone to its EigenPal project'
    );
  } catch {
    // The clone is linked either way.
  }
}

/** A saved profile for `baseUrl`, if any (the first by name). */
function profileFor(baseUrl: string): string | undefined {
  const wanted = baseUrl.replace(/\/+$/, '');
  return Object.entries(listProfiles().profiles)
    .filter(([, creds]) => creds.baseUrl?.replace(/\/+$/, '') === wanted)
    .map(([name]) => name)
    .sort()[0];
}

/**
 * The one "not signed in" message: where to sign in, and the env alternative.
 * `baseUrl` is named when it is not the hosted default.
 */
export function notSignedInMessage(baseUrl?: string, hostedDefault?: string): string {
  const named = baseUrl && baseUrl !== hostedDefault ? baseUrl : undefined;
  const profile = named ? profileFor(named) : undefined;
  if (profile)
    return `Not signed in to ${named}. Switch to your profile for it with \`eigenpal auth use ${profile}\`.`;
  return `Not signed in${named ? ` to ${named}` : ''}. Run \`eigenpal auth login${named ? ` --base-url ${named}` : ''}\` (or set EIGENPAL_API_KEY${named ? ' and EIGENPAL_BASE_URL' : ''}).`;
}
