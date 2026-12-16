/**
 * The local compile of a project's agents, for the commands that read an agent without running it (`check`,
 * `automations list` and `get`, the inputs of `run`): one child process for all of them, signed in or not.
 * A deploy and a draft use the server's own compile.
 */
import { compileAgentsLocally, type LocalAgent } from '@eigenpal/project-compiler';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RepoContext } from './local-automations';
import { bundleOptions, installIfOutdated } from './workflow-source';

/** Compile the named agents (default: every agent of the repository), by name. */
export async function buildLocalAgents(
  repo: RepoContext,
  names?: readonly string[]
): Promise<Map<string, LocalAgent>> {
  const entries = repo.automations
    .filter((a) => a.kind === 'agent' && (!names || names.includes(a.name)))
    .map((a) => a.entry);
  if (!entries.length) return new Map();
  if (existsSync(join(repo.root, 'package.json'))) await installIfOutdated(repo.root);
  const compiled = await compileAgentsLocally(repo.root, entries, bundleOptions());
  return new Map(compiled.map((agent) => [agent.name, agent]));
}

/** Why an agent did not compile, one line per problem, each at its file and line. */
export function agentErrorText(agent: Extract<LocalAgent, { ok: false }>): string {
  return agent.errors
    .map(({ file, line, message }) => `${file}${line ? `:${line}` : ''}: ${message}`)
    .join('\n');
}
