import {
  bundleProject,
  captureAgentSourceFiles,
  checkWorkflowSource,
  importedProjectFiles,
  locksTypescript,
  NEEDS_TYPESCRIPT,
  projectFileEntries,
  projectFileProblems,
  readProjectText,
  unloadableSchemas,
  unresolvedInvokes,
  workflowSkillProblems,
} from '@eigenpal/project-compiler';
import { projectEnvironmentProblems, readProjectConfig, ROOT_CONFIG_FILE } from '@eigenpal/types';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { getProcessEnv } from '../env';
import { ApiClient, ApiError } from './client';
import type { CliConfig } from './config';
import { localDetails, type LocalDetails, type RepoContext } from './local-automations';
import { monorepoSdk } from './monorepo';
import { loadRootConfig } from './repo';
import { typecheckProject } from './typecheck';
import type { OutlineNode, WorkflowManifest } from './workflow-build';
import { installIfOutdated } from './workflow-source';

/** Every `.invoke` of an outline with a target named by text, in every nested block. */
function invokeTargets(nodes: readonly OutlineNode[]): Array<{ step: string; target: string }> {
  return nodes.flatMap((node) => [
    ...(node.kind === 'invoke' && node.target ? [{ step: node.id, target: node.target }] : []),
    ...(node.groups ?? []).flatMap((group) => invokeTargets(group.nodes)),
  ]);
}

/**
 * Why an agent was not compiled in a folder linked to no project: a server that compiles agents only
 * inside a project (check reads it to pick the hint).
 */
export const NOT_LINKED = 'this folder is not linked to a project';

export type Diagnostic = {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  file?: string;
  line?: number;
  column?: number;
  field?: string;
};
type Status = 'passed' | 'failed' | 'skipped';
type CheckOptions = {
  connected?: boolean;
  tests?: boolean;
  /**
   * Report variables the instance does not define as warnings instead of
   * errors (CI deploys): a run that needs one still fails before its first step.
   */
  missingVariablesAsWarnings?: boolean;
};
export type ProjectReport = {
  ok: boolean;
  status: 'passed' | 'failed' | 'incomplete';
  scope: 'local' | 'connected';
  /** `code` of a skipped test check: `tests_missing` (no test script) or `tests_none` (it found no tests). */
  checks: Array<{ name: string; status: Status; message?: string; code?: string }>;
  diagnostics: Diagnostic[];
  automations: Array<{
    name: string;
    kind: string;
    ok: boolean;
    status: Status;
    error?: string;
    skipped?: string;
    /** Skipped because the server did not answer (a 5xx or no connection), not for the source. */
    unavailable?: boolean;
  }>;
};

/**
 * Run a package.json script with the project's package manager: bun only when
 * the project has a bun lockfile, npm otherwise (a Node-only setup has no bun).
 */
export function packageScriptCommand(root: string, name: string): [string, string[]] {
  if (existsSync(join(root, 'bun.lock')) || existsSync(join(root, 'bun.lockb')))
    return ['bun', ['run', name]];
  return [process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', '--silent', name]];
}

export function runPackageScript(root: string, name: string) {
  const [command, args] = packageScriptCommand(root, name);
  // nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true -- fixed arguments (script name is lint or test); a shell only on Windows, where npm is npm.cmd (CVE-2024-27980)
  return spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
    shell: process.platform === 'win32',
    env: {
      ...getProcessEnv(),
      NODE_OPTIONS: '--max-old-space-size=4096',
      EIGENPAL_CHECK_RUNNING: '1',
    },
  });
}

/** The test runner ran and found no test files (vitest `--passWithNoTests`, jest `--passWithNoTests`). */
export function foundNoTests(output: string): boolean {
  return /\bno test (files|suites?) found\b|\bno tests found\b/i.test(
    stripVTControlCharacters(output)
  );
}

/**
 * The test runner's own summary of a test script's output (vitest, bun test, jest and node --test end with
 * lines counting passed and failed tests), else its last line.
 */
export function testSummary(output: string): string {
  // Without colors: runners color their summary.
  const lines = stripVTControlCharacters(output)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const counts = lines.filter((line) =>
    /^(tests?|test files|ran|# (pass|fail|tests))\b|^\d+ (pass|fail|passed|failed)\b|\b\d+ (passed|failed)\b/i.test(
      line
    )
  );
  const picked = counts.length ? counts.slice(-4) : lines.slice(-1);
  return picked.join('; ') || 'The test script printed nothing.';
}

/**
 * What one check adds to the report: its entries in `checks` (none, one, or one per script), its
 * diagnostics, and the automations it checked. `checkProject` concatenates the parts in order.
 */
type CheckPart = {
  checks: ProjectReport['checks'];
  diagnostics: Diagnostic[];
  automations: ProjectReport['automations'];
};

function emptyPart(): CheckPart {
  return { checks: [], diagnostics: [], automations: [] };
}

/** An error diagnostic from a thrown value or a message. */
function fail(part: CheckPart, code: string, error: unknown, file?: string) {
  part.diagnostics.push({
    code,
    severity: 'error',
    message: error instanceof Error ? error.message : String(error),
    file,
  });
}

export async function checkProject(repo: RepoContext, config?: CliConfig, opts: CheckOptions = {}) {
  const discovery: Diagnostic[] = repo.diagnostics.map((d) => ({
    code: d.code,
    severity: 'error',
    message: d.message,
    file: d.paths[0],
  }));
  const configPart = await checkConfig(repo);
  const typescript = await checkTypescript(repo);
  const scripts = await checkScripts(repo, opts);
  const workflows = await checkWorkflows(repo);
  const agents = await checkAgents(repo, config);
  const files = checkImportedFiles(repo, workflows, agents.sources);
  const dependencies = checkWorkflowDependencies(repo, workflows.manifests, config, opts);
  const parts = [configPart, typescript, scripts, workflows, agents, files, dependencies];
  if (opts.connected) parts.push(await checkInstance(config, dependencies.remote));

  const checks = parts.flatMap((part) => part.checks);
  const automations = parts.flatMap((part) => part.automations);
  const diagnostics = [...discovery, ...parts.flatMap((part) => part.diagnostics)];
  const failed =
    diagnostics.some((d) => d.severity === 'error') || checks.some((c) => c.status === 'failed');
  const incomplete =
    checks.some((c) => c.status === 'skipped') || automations.some((a) => a.status === 'skipped');
  const report: ProjectReport = {
    ok: !failed && !incomplete,
    status: failed ? 'failed' : incomplete ? 'incomplete' : 'passed',
    scope: opts.connected ? 'connected' : 'local',
    checks,
    automations,
    diagnostics,
  };
  return { report, details: agents.details };
}

/** `eigenpal.config.ts` loads, and the server can read it as text (one static object). */
async function checkConfig(repo: RepoContext): Promise<CheckPart> {
  const part = emptyPart();
  try {
    await loadRootConfig(repo.root);
    // The server reads the config as text, never running it: it must be one static object.
    const problem = staticConfigProblem(readFileSync(join(repo.root, ROOT_CONFIG_FILE), 'utf8'));
    if (problem) fail(part, 'EP_CONFIG', new Error(problem), ROOT_CONFIG_FILE);
  } catch (error) {
    fail(part, 'EP_CONFIG', error, ROOT_CONFIG_FILE);
  }
  return part;
}

/**
 * The whole project type checks with its own TypeScript, helper and test files included. Compiler output
 * is never filtered to entry files: imported modules are part of the contract.
 */
async function checkTypescript(repo: RepoContext): Promise<CheckPart> {
  const part = emptyPart();
  const hasManifest = existsSync(join(repo.root, 'package.json'));
  // The server build type checks with the project's own TypeScript only, so
  // check does too. A folder without package.json gets the SDK and TypeScript
  // from the monorepo when the CLI runs there (tests); a real project always
  // has a package.json, and anywhere else it fails to build.
  if (!(await locksTypescript(repo.root)) && (hasManifest || !monorepoSdk())) {
    part.diagnostics.push({
      code: 'EP_TYPESCRIPT',
      severity: 'error',
      message: NEEDS_TYPESCRIPT,
      ...(hasManifest ? { file: 'package.json' } : {}),
    });
    part.checks.push({ name: 'typescript', status: 'failed' });
    return part;
  }
  try {
    const result = await typecheckProject(repo.root);
    if (!result) throw new Error(NEEDS_TYPESCRIPT);
    for (const { code, message, ...where } of result.diagnostics)
      part.diagnostics.push({ code, severity: 'error', message, ...where });
    part.checks.push({ name: 'typescript', status: result.ok ? 'passed' : 'failed' });
  } catch (error) {
    fail(part, 'EP_TYPESCRIPT', error);
    part.checks.push({ name: 'typescript', status: 'failed' });
  }
  return part;
}

/**
 * The project's own `lint` script, and its `test` script with `--tests`. Tests are opt-in because
 * integration suites may call real providers or external systems.
 */
async function checkScripts(repo: RepoContext, opts: CheckOptions): Promise<CheckPart> {
  const part = emptyPart();
  let scripts: Record<string, string> = {};
  try {
    scripts = JSON.parse(await readFile(join(repo.root, 'package.json'), 'utf8')).scripts ?? {};
  } catch (error) {
    if (existsSync(join(repo.root, 'package.json')))
      fail(part, 'EP_PACKAGE_JSON', error, 'package.json');
  }
  for (const name of ['lint', ...(opts.tests ? ['test'] : [])]) {
    if (!scripts[name]) {
      if (name === 'test')
        part.checks.push({
          name,
          status: 'skipped',
          code: 'tests_missing',
          message: 'No test script in package.json',
        });
      continue;
    }
    if (/\beigenpal\s+(?:check|build)\b/.test(scripts[name]!)) {
      fail(
        part,
        'EP_RECURSIVE_CHECK',
        `${name} invokes eigenpal check/build recursively`,
        'package.json'
      );
      continue;
    }
    const result = runPackageScript(repo.root, name);
    // A runner that passes with no tests ran nothing: not a pass, and its config lines are no summary.
    if (
      name === 'test' &&
      result.status === 0 &&
      foundNoTests(`${result.stdout}\n${result.stderr}`)
    ) {
      part.checks.push({
        name,
        status: 'skipped',
        code: 'tests_none',
        message: 'The test script found no test files',
      });
      continue;
    }
    part.checks.push({
      name,
      status: result.status === 0 ? 'passed' : 'failed',
      ...(name === 'test' ? { message: testSummary(`${result.stdout}\n${result.stderr}`) } : {}),
    });
    if (result.status !== 0)
      fail(
        part,
        `EP_${name.toUpperCase()}`,
        [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n') ||
          `${name} failed`
      );
  }
  return part;
}

type WorkflowsPart = CheckPart & {
  manifests: Record<string, WorkflowManifest>;
  /** The project files each workflow imports as references, project-relative (`ProjectBundle.projectFiles`). */
  filesBy: Record<string, string[]>;
};

/**
 * SDK 1.0.0 workflows: the text rules of eigenpal check, then the project bundle must load and describe
 * every workflow. Nothing is compiled to a definition any more.
 */
async function checkWorkflows(repo: RepoContext): Promise<WorkflowsPart> {
  const part: WorkflowsPart = { ...emptyPart(), manifests: {}, filesBy: {} };
  const workflowFiles: Record<string, string> = {};
  for (const automation of repo.automations) {
    if (automation.kind !== 'workflow') continue;
    const file = join(repo.root, automation.entry);
    let findings: ReturnType<typeof checkWorkflowSource> = [];
    try {
      findings = checkWorkflowSource(await readFile(file, 'utf8'), file);
    } catch (e) {
      fail(part, 'EP_CHECK', e, automation.entry);
    }
    for (const f of findings)
      part.diagnostics.push({
        code:
          f.severity === 'locked'
            ? 'EP_STUDIO_READ_ONLY'
            : `EP_CHECK_${f.rule.toUpperCase().replace(/-/g, '_')}`,
        severity: f.severity === 'error' ? 'error' : 'warning',
        message: f.message,
        file: automation.entry,
        line: f.line,
      });
    const bad = findings.some((f) => f.severity === 'error');
    if (!bad) workflowFiles[automation.name] = file;
    part.automations.push({
      name: automation.name,
      kind: automation.kind,
      ok: !bad,
      status: bad ? 'failed' : 'passed',
      ...(bad ? { error: 'eigenpal check found errors' } : {}),
    });
  }
  if (!Object.keys(workflowFiles).length) return part;
  const out = await mkdtemp(join(tmpdir(), 'eigenpal-check-bundle-'));
  try {
    const installed = existsSync(
      join(repo.root, 'node_modules/@eigenpal/automations/package.json')
    );
    const sdk = installed ? undefined : monorepoSdk();
    const built = await bundleProject(repo.root, {
      outDir: out,
      workflows: workflowFiles,
      agents: {},
      check: false,
      // A check reads the project; it never reinstalls the author's node_modules.
      compile: { install: installIfOutdated },
      ...(sdk ? { sdkSource: dirname(sdk) } : {}),
    });
    part.manifests = built.manifests as Record<string, WorkflowManifest>;
    part.filesBy = Object.fromEntries(
      Object.entries(built.projectFiles).map(([id, files]) => [
        id,
        files.map((file) => relative(repo.root, file).split(sep).join('/')),
      ])
    );
    part.checks.push({ name: 'bundle', status: 'passed' });
  } catch (e) {
    fail(part, 'EP_BUNDLE', e);
    part.checks.push({ name: 'bundle', status: 'failed' });
  } finally {
    await rm(out, { recursive: true, force: true });
  }
  return part;
}

type AgentsPart = CheckPart & {
  /** What each agent imports, as the build captures it (its imported files and skill folders included). */
  sources: string[][];
  /** The server's compile of each agent, by entry. */
  details: Map<string, LocalDetails>;
};

/** Agents (and other non-workflow automations): what the build packages with them, and the server's compile. */
async function checkAgents(repo: RepoContext, config?: CliConfig): Promise<AgentsPart> {
  const part: AgentsPart = { ...emptyPart(), sources: [], details: new Map() };
  for (const automation of repo.automations) {
    if (automation.kind === 'workflow') continue;
    // Compiling an agent needs the server, but what the build packages with it does not: an import
    // the build would refuse (a file outside the project) fails here, signed in or not.
    try {
      part.sources.push(
        captureAgentSourceFiles(join(repo.root, automation.dir), 'agent.ts', {
          projectRoot: repo.root,
        }).projectFiles
      );
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      part.automations.push({
        name: automation.name,
        kind: automation.kind,
        ok: false,
        status: 'failed',
        error,
      });
      fail(part, 'EP_COMPILE', error, automation.entry);
      continue;
    }
    if (automation.kind === 'agent' && !config) {
      part.automations.push({
        name: automation.name,
        kind: automation.kind,
        ok: false,
        status: 'skipped',
        skipped: 'agents compile on the EigenPal server, and this CLI is not signed in',
      });
      continue;
    }
    // A folder linked to no project (before `projects create`) compiles its agents in the
    // organization, so its first build never puts an unchecked agent live. A server older than
    // that answers "Name a project": then the agent is not checked, and the warning says so.
    const detail = await localDetails(repo, automation, config);
    if (!config?.project && detail.error && /name a project/i.test(detail.error)) {
      part.automations.push({
        name: automation.name,
        kind: automation.kind,
        ok: false,
        status: 'skipped',
        skipped: NOT_LINKED,
      });
      continue;
    }
    part.details.set(automation.entry, detail);
    if (detail.unavailable) {
      // Not a fault of the source: the server could not compile it, so it is not checked.
      part.automations.push({
        name: automation.name,
        kind: automation.kind,
        ok: false,
        status: 'skipped',
        skipped: `the server did not compile it: ${detail.error}`,
        unavailable: true,
      });
      continue;
    }
    const error = detail.error;
    part.automations.push({
      name: automation.name,
      kind: automation.kind,
      ok: !error,
      status: error ? 'failed' : 'passed',
      ...(error ? { error } : {}),
    });
    if (error) fail(part, 'EP_COMPILE', error, automation.entry);
  }
  return part;
}

/**
 * The project files workflows and agents import, as the server build checks them: each within the size
 * a build stores, a skill in a folder of its own; a File template a .docx or .xlsx; instructions
 * text files within the characters an AI step or agent takes.
 */
function checkImportedFiles(
  repo: RepoContext,
  workflows: Pick<WorkflowsPart, 'manifests' | 'filesBy'>,
  agentSources: string[][]
): CheckPart {
  const part = emptyPart();
  for (const error of projectFileEntries(
    repo.root,
    importedProjectFiles(
      [...Object.values(workflows.filesBy).flat(), ...agentSources.flat()].filter(
        (file) => !file.startsWith('../')
      )
    )
  ).errors)
    fail(part, 'EP_COMPILE', new Error(error.message), error.file);
  for (const automation of repo.automations) {
    const manifest = workflows.manifests[automation.name];
    if (automation.kind !== 'workflow') continue;
    for (const message of workflowSkillProblems(workflows.filesBy[automation.name] ?? []))
      fail(part, 'EP_COMPILE', new Error(message), automation.entry);
    if (!manifest) continue;
    for (const message of projectFileProblems(manifest, (path) => readProjectText(repo.root, path)))
      fail(part, 'EP_COMPILE', new Error(message), automation.entry);
  }
  return part;
}

type RemoteInvoke = { entry: string; step: string; target: string };

/**
 * What a workflow invokes outside this repository: another project's workflow, a workflow or an agent
 * that exists only on the instance. `eigenpal check`'s rules refuse a local target that is not there.
 * With `--connected` and a sign-in, the targets to look up on the instance are returned in `remote`.
 */
function checkWorkflowDependencies(
  repo: RepoContext,
  manifests: Record<string, WorkflowManifest>,
  config: CliConfig | undefined,
  opts: CheckOptions
): CheckPart & { remote: RemoteInvoke[] } {
  const part = emptyPart();
  let graphIncomplete = false;
  const remote: RemoteInvoke[] = [];
  for (const automation of repo.automations) {
    const manifest = manifests[automation.name];
    if (automation.kind !== 'workflow' || !manifest) continue;
    // A target without a name cannot start, here or on the instance; the server build refuses it too.
    for (const { field, message } of unloadableSchemas(manifest))
      part.diagnostics.push({
        code: 'EP_SCHEMA_UNLOADABLE',
        severity: 'error',
        file: automation.entry,
        field,
        message,
      });
    const nameless = unresolvedInvokes(manifest);
    for (const { step, message } of nameless)
      part.diagnostics.push({
        code: 'EP_INVOKE_TARGET_UNNAMED',
        severity: 'error',
        file: automation.entry,
        field: step,
        message,
      });
    for (const { step, target } of invokeTargets(manifest.outline ?? [])) {
      if (nameless.some((n) => n.step === step)) continue;
      // A workflow of another project ('billing/post', pinned or not) is like calling another API: the project
      // is an isolation boundary, so nothing about it is looked up here. Whether it exists, whether the caller
      // may run it and which release a pin picks are decided when the child run starts.
      if (!target.startsWith('agents.') && target.includes('/')) continue;
      const local = target.startsWith('agents.')
        ? repo.automations.some(
            (a) => a.kind === 'agent' && a.name === target.slice('agents.'.length).split('@')[0]
          )
        : target.startsWith('(') ||
          repo.automations.some((a) => a.kind === 'workflow' && a.name === target);
      if (local) continue;
      if (opts.connected && config) {
        remote.push({ entry: automation.entry, step, target });
        continue;
      }
      graphIncomplete = true;
      part.diagnostics.push({
        code: target.startsWith('agents.')
          ? 'EP_AGENT_CONTRACT_UNRESOLVED'
          : 'EP_INSTANCE_REQUIRED',
        severity: 'warning',
        file: automation.entry,
        field: step,
        message: `${step} invokes ${target}, which is not in this repository; use --connected to check the instance.`,
      });
    }
  }
  part.checks.push({
    name: 'workflow-dependencies',
    status: part.diagnostics.some((d) => d.severity === 'error')
      ? 'failed'
      : graphIncomplete
        ? 'skipped'
        : 'passed',
  });
  return { ...part, remote };
}

/** With `--connected`: every invoked target that is not in this repository exists on the instance. */
async function checkInstance(
  config: CliConfig | undefined,
  remote: readonly RemoteInvoke[]
): Promise<CheckPart> {
  const part = emptyPart();
  if (!config) {
    part.checks.push({
      name: 'instance',
      status: 'skipped',
      message: 'Sign in to validate against the instance',
    });
    return part;
  }
  const client = new ApiClient(config);
  let passed = true;
  for (const { entry, step, target } of remote) {
    const path = target.replace(/^agents\./, '');
    try {
      await client.get(`/v1/automations/${encodeURIComponent(path.split('@')[0]!)}`);
    } catch (error) {
      passed = false;
      if (error instanceof ApiError && error.status === 404)
        part.diagnostics.push({
          code: 'EP_INVOKE_TARGET_NOT_FOUND',
          severity: 'error',
          file: entry,
          field: step,
          message: `${step} invokes ${target}, which is neither in this repository nor on the instance.`,
        });
      else fail(part, 'EP_INSTANCE', error, entry);
    }
  }
  part.checks.push({ name: 'instance', status: passed ? 'passed' : 'failed' });
  return part;
}

/**
 * Why the server cannot read `eigenpal.config.ts` as it reads it (as text, never run), or null: a
 * value it cannot read (computed, imported), or environments that cannot all hold (two on one
 * branch). The environment names are checked against the server with `--connected`.
 */
export function staticConfigProblem(text: string): string | null {
  const read = readProjectConfig(text, { strict: true });
  if (!read.ok) return read.message;
  const problems = projectEnvironmentProblems(read.config);
  return problems.length ? problems.join('; ') : null;
}
