import {
  bundleProject,
  checkWorkflowSource,
  compileQueues,
  declarationLine,
  importedProjectFiles,
  invokeTargets,
  locksTypescript,
  NEEDS_TYPESCRIPT,
  projectFileEntries,
  projectFileProblems,
  readProjectText,
  unknownReviewQueue,
  unloadableSchemas,
  unresolvedInvokes,
  workflowSkillProblems,
  WorkflowSourceError,
  type LocalAgent,
} from '@eigenpal/project-compiler';
import {
  agentInstructionsProblem,
  definitionModules,
  isAgentIdRef,
  MODULES,
  projectEnvironmentProblems,
  readProjectConfig,
  ROOT_CONFIG_FILE,
  type TenantModule,
} from '@eigenpal/types';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { getProcessEnv } from '../env';
import { agentErrorText, buildLocalAgents } from './agent-build';
import { ApiClient, ApiError } from './client';
import type { CliConfig } from './config';
import { publicKind, type RepoContext } from './local-automations';
import { monorepoSdk } from './monorepo';
import { loadRootConfig } from './repo';
import { typecheckProject } from './typecheck';
import type { OutlineNode, WorkflowManifest } from './workflow-build';
import { bundleOptions, installIfOutdated } from './workflow-source';

/** The step or invoke with the longest timeout of its own, in every nested block. */
function longestStep(nodes: readonly OutlineNode[]): { id: string; timeout: number } | undefined {
  return nodes
    .flatMap((node) => [
      ...(node.timeout ? [{ id: node.id, timeout: node.timeout }] : []),
      ...(node.groups ?? []).flatMap((group) => longestStep(group.nodes) ?? []),
    ])
    .sort((a, b) => b.timeout - a.timeout)[0];
}

const durationText = (ms: number): string =>
  ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000} s`;

export type Diagnostic = {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  file?: string;
  line?: number;
  column?: number;
  field?: string;
  /** The automation it is about, when its file may be shared. */
  automation?: string;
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
  /** This project on the signed-in server, by id or slug, when it is known. */
  project?: string | null;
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

export async function checkProject(
  repo: RepoContext,
  config?: CliConfig,
  opts: CheckOptions = {}
): Promise<{ report: ProjectReport; agents: Map<string, LocalAgent> }> {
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
  const agents = await checkAgents(repo);
  const queues = await checkQueues(repo);
  const addresses = checkEmailAddresses(repo, workflows.manifests, agents.compiled);
  const files = checkImportedFiles(repo, workflows, agents.sources);
  const dependencies = checkWorkflowDependencies(repo, workflows.manifests, config, opts);
  const parts = [
    configPart,
    typescript,
    scripts,
    workflows,
    agents,
    addresses,
    queues,
    files,
    dependencies,
  ];
  if (opts.connected) {
    if (config && (repo.automations.length || repo.queues.length))
      parts.push(await checkModules(config, repo, workflows.manifests, agents.compiled));
    parts.push(await checkInstance(config, repo, dependencies.remote, opts.project));
  }

  const checks = parts.flatMap((part) => part.checks);
  const automations = parts.flatMap((part) => part.automations);
  const diagnostics = [...discovery, ...parts.flatMap((part) => part.diagnostics)];
  const failed =
    diagnostics.some((d) => d.severity === 'error') || checks.some((c) => c.status === 'failed');
  const incomplete = checks.some((c) => c.status === 'skipped');
  const report: ProjectReport = {
    ok: !failed && !incomplete,
    status: failed ? 'failed' : incomplete ? 'incomplete' : 'passed',
    scope: opts.connected ? 'connected' : 'local',
    checks,
    automations,
    diagnostics,
  };
  return { report, agents: agents.compiled };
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
      findings = checkWorkflowSource(await readFile(file, 'utf8'), file, { wholeProject: true });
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
      kind: publicKind(automation),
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
    part.manifests = Object.fromEntries(
      Object.entries(built.manifests).map(([name, manifest]) => [
        name,
        manifest as WorkflowManifest,
      ])
    );
    for (const [name, manifest] of Object.entries(part.manifests)) {
      const step = longestStep(manifest.outline ?? []);
      if (!manifest.timeout || !step || step.timeout <= manifest.timeout) continue;
      const file = workflowFiles[name]!;
      part.diagnostics.push({
        code: 'EP_STEP_TIMEOUT_OVER_RUN',
        severity: 'warning',
        file: relative(repo.root, file).split(sep).join('/'),
        line: declarationLine(await readFile(file, 'utf8'), step.id),
        message: `Step "${step.id}" may take ${durationText(step.timeout)}, but the workflow's timeout stops the whole run after ${durationText(manifest.timeout)}.`,
      });
    }
    part.filesBy = Object.fromEntries(
      Object.entries(built.projectFiles).map(([id, files]) => [
        id,
        files.map((file) => relative(repo.root, file).split(sep).join('/')),
      ])
    );
    part.checks.push({ name: 'bundle', status: 'passed' });
  } catch (e) {
    // The compiler's own places where it knows them, so each problem names its file and automation.
    if (e instanceof WorkflowSourceError && e.diagnostics.length)
      for (const { file, line, column, message } of e.diagnostics) {
        const path = file && relative(repo.root, resolve(repo.root, file)).split(sep).join('/');
        part.diagnostics.push({
          code: 'EP_BUNDLE',
          severity: 'error',
          message,
          // The generated entry is no file of the project.
          ...(path && !path.startsWith('.eigenpal/') ? { file: path, line, column } : {}),
        });
      }
    else fail(part, 'EP_BUNDLE', e);
    part.checks.push({ name: 'bundle', status: 'failed' });
  } finally {
    await rm(out, { recursive: true, force: true });
  }
  return part;
}

type AgentsPart = CheckPart & {
  /** What each agent imports, as the build captures it (its imported files and skill folders included). */
  sources: string[][];
  /** Each agent's compile, by name. */
  compiled: Map<string, LocalAgent>;
};

/** An email address can belong to just one automation in the organization. */
function checkEmailAddresses(
  repo: RepoContext,
  workflows: Record<string, WorkflowManifest>,
  agents: Map<string, LocalAgent>
): CheckPart {
  const part = emptyPart();
  const holders = new Map<string, string>();
  for (const { kind, name, entry } of repo.automations) {
    const agent = agents.get(name);
    const manifest =
      kind === 'workflow' ? workflows[name] : agent?.ok ? agent.definition.manifest : undefined;
    for (const { address } of manifest?.triggers?.email?.aliases ?? []) {
      const holder = holders.get(address);
      if (!holder) holders.set(address, `the ${kind} ${name}`);
      else {
        // Match the source spelling even when the SDK removed a routing suffix or the domain.
        const source = readFileSync(join(repo.root, entry), 'utf8')
          .toLowerCase()
          .replace(/(\+[-.\w]+)?@agent\.eigenpal\.com|\+[-.\w]+(?=['"`])/g, '');
        part.diagnostics.push({
          code: 'EP_EMAIL_ADDRESS_TAKEN',
          severity: 'error',
          message: `The email address ${address} is already used by ${holder}.`,
          file: entry,
          line: declarationLine(source, address),
          automation: name,
        });
      }
    }
  }
  return part;
}

/** Every agent, compiled here in one go: the same definition the server's compile gives. */
async function checkAgents(repo: RepoContext): Promise<AgentsPart> {
  const part: AgentsPart = { ...emptyPart(), sources: [], compiled: new Map() };
  try {
    part.compiled = await buildLocalAgents(repo);
  } catch (error) {
    fail(part, 'EP_COMPILE', error);
    part.checks.push({ name: 'agents', status: 'failed' });
    return part;
  }
  for (const agent of part.compiled.values()) {
    const reviewQueue = agent.ok ? agent.definition.manifest.reviewQueue : undefined;
    if (reviewQueue !== undefined && !repo.queues.some((queue) => queue.name === reviewQueue))
      part.diagnostics.push({
        code: 'EP_REVIEW_QUEUE_UNKNOWN',
        severity: 'error',
        message: unknownReviewQueue(
          reviewQueue,
          repo.queues.map((queue) => queue.name)
        ),
        file: agent.entry,
        line: declarationLine(readFileSync(join(repo.root, agent.entry), 'utf8'), reviewQueue),
        automation: agent.name,
      });
    const noInstructions = agent.ok
      ? agentInstructionsProblem(agent.definition, agent.entry)
      : null;
    if (noInstructions)
      part.diagnostics.push({
        code: 'EP_AGENT_NO_INSTRUCTIONS',
        severity: 'error',
        message: noInstructions,
        file: agent.entry,
        automation: agent.name,
      });
    const error = agent.ok ? noInstructions : agentErrorText(agent);
    part.automations.push({
      name: agent.name,
      kind: 'agent',
      ok: !error,
      status: error ? 'failed' : 'passed',
      ...(error ? { error } : {}),
    });
    if (agent.ok) part.sources.push(agent.projectFiles);
    else
      part.diagnostics.push(
        ...agent.errors.map((error) => ({
          ...error,
          code: 'EP_COMPILE',
          severity: 'error' as const,
          automation: agent.name,
        }))
      );
  }
  return part;
}

/** Every verification queue (`queue.ts`), compiled as the server build compiles it. It never runs. */
async function checkQueues(repo: RepoContext): Promise<CheckPart> {
  const part = emptyPart();
  if (!repo.queues.length) return part;
  try {
    const { errors } = await compileQueues(repo.root, repo.queues, { compile: bundleOptions() });
    for (const error of errors)
      part.diagnostics.push({ ...error, code: 'EP_QUEUE_INVALID', severity: 'error' });
  } catch (error) {
    fail(part, 'EP_QUEUE_INVALID', error);
  }
  part.checks.push({
    name: 'queues',
    status: part.diagnostics.length ? 'failed' : 'passed',
  });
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
    if (automation.kind !== 'workflow') continue;
    const manifest = workflows.manifests[automation.name];
    for (const message of workflowSkillProblems(workflows.filesBy[automation.name] ?? []))
      fail(part, 'EP_COMPILE', new Error(message), automation.entry);
    if (!manifest) continue;
    for (const message of projectFileProblems(manifest, (path) => readProjectText(repo.root, path)))
      fail(part, 'EP_COMPILE', new Error(message), automation.entry);
  }
  return part;
}

type RemoteInvoke = { step: string; target: string; entry: string };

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
    for (const invoke of invokeTargets(manifest)) {
      const { step, target } = invoke;
      if (nameless.some((n) => n.step === step)) continue;
      if (target.startsWith('(')) continue;
      // A workflow of another project ('billing/post', pinned or not) is like calling another API: who may run
      // it and which release a pin picks are decided when the child run starts. The instance is asked only
      // whether the caller could run it today, for a warning.
      if (target.includes('/')) {
        if (opts.connected && config) remote.push({ ...invoke, entry: automation.entry });
        continue;
      }
      if (repo.automations.some((a) => a.name === target.split('@')[0])) continue;
      if (opts.connected && config) {
        remote.push({ ...invoke, entry: automation.entry });
        continue;
      }
      graphIncomplete = true;
      part.diagnostics.push({
        code: 'EP_INSTANCE_REQUIRED',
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

/** Availability is per organization. Separate checks handle the project's own setup. */
async function checkModules(
  config: CliConfig,
  repo: RepoContext,
  workflows: Record<string, WorkflowManifest>,
  agents: Map<string, LocalAgent>
): Promise<CheckPart> {
  const part = emptyPart();
  const enabled = await new ApiClient(config).serverModules();
  if (!enabled) {
    part.checks.push({ name: 'modules', status: 'skipped' });
    part.diagnostics.push({
      code: 'EP_MODULES_UNCHECKED',
      severity: 'warning',
      message:
        'The server did not return a module list. Module availability could not be verified.',
    });
    return part;
  }
  const check = (file: string, required: readonly TenantModule[], automation?: string) => {
    for (const key of required)
      if (!enabled.includes(key))
        part.diagnostics.push({
          code: 'EP_MODULE_DISABLED',
          severity: 'error',
          file,
          automation,
          message: `${automation ?? file} requires ${MODULES[key].label} ("${key}"), which is disabled for this organization.`,
        });
  };
  for (const automation of repo.automations) {
    const { name, entry } = automation;
    const agent = agents.get(name);
    const definition = agent?.ok ? agent.definition : workflows[name];
    check(entry, definitionModules(publicKind(automation), definition), name);
  }
  for (const queue of repo.queues) check(queue.entry, definitionModules('queue'));
  part.checks.push({ name: 'modules', status: part.diagnostics.length ? 'failed' : 'passed' });
  return part;
}

/**
 * Why a workflow of this project cannot run the agent with that id, or null. `agent: 'agent_...'` names an agent
 * of this project, which runs at this commit. The server knows its name and project, the source its folder.
 */
function agentIdProblem(
  repo: RepoContext,
  project: string | null | undefined,
  { step, target }: RemoteInvoke,
  found: { name?: string; project?: { id: string; slug: string } }
): string | null {
  const own = found.project;
  if (project && own && own.id !== project && own.slug !== project)
    return `${step} runs the agent ${target}, which is ${found.name} of the project ${own.slug}. A workflow runs agents of its own project.`;
  const agents = repo.automations.filter((a) => a.kind === 'agent').map((a) => a.name);
  if (!found.name || agents.includes(found.name)) return null;
  return `${step} runs the agent ${target}, and this project has no agent.ts in a folder named ${found.name}. ${agents.length ? `Its agents are: ${agents.join(', ')}.` : 'It has no agents.'}`;
}

/**
 * A target the caller could not run, as a warning: others may, and access is decided when the run starts. One
 * message for a target that is missing, closed to the caller or only open to look at.
 */
function notRunnable({ entry, step, target }: RemoteInvoke): Diagnostic {
  return {
    code: 'EP_INVOKE_TARGET_NOT_RUNNABLE',
    severity: 'warning',
    file: entry,
    field: step,
    message: `${step} invokes ${target}, which does not exist or which you may not run. A run you start fails at this step.`,
  };
}

/** The warning about a workflow of another project ('billing/post'), or null. Nothing here fails the check. */
async function otherProjectWarning(
  client: ApiClient,
  invoke: RemoteInvoke
): Promise<Diagnostic | null> {
  const ref = invoke.target.split('@')[0]!;
  const slash = ref.indexOf('/');
  try {
    const found = (await client.get(`/v1/automations/${encodeURIComponent(ref.slice(slash + 1))}`, {
      project: ref.slice(0, slash),
    })) as FoundAutomation;
    return found.myAccess === 'viewer' || found.kind === 'agent' || found.status === 'archived'
      ? notRunnable(invoke)
      : null;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403))
      return notRunnable(invoke);
    return {
      code: 'EP_INVOKE_TARGET_UNCHECKED',
      severity: 'warning',
      file: invoke.entry,
      field: invoke.step,
      message: `${invoke.step} invokes ${invoke.target}, which could not be checked: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** What the check reads of an automation. `myAccess` is null or absent for who opens it by their role, and on older servers. */
type FoundAutomation = {
  name?: string;
  kind?: string;
  status?: string;
  myAccess?: string | null;
  project?: { id: string; slug: string };
};

/** With `--connected`: every invoked target that is not in this repository exists on the instance. */
async function checkInstance(
  config: CliConfig | undefined,
  repo: RepoContext,
  remote: readonly RemoteInvoke[],
  project: string | null | undefined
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
  for (const invoke of remote) {
    const { entry, step, target } = invoke;
    const id = target.split('@')[0]!;
    try {
      if (target.includes('/')) {
        const warning = await otherProjectWarning(client, invoke);
        if (warning) part.diagnostics.push(warning);
        continue;
      }
      const found = (await client.get(
        `/v1/automations/${encodeURIComponent(id)}`
      )) as FoundAutomation;
      const message = isAgentIdRef(id) && agentIdProblem(repo, project, invoke, found);
      if (!message) {
        // An archived agent whose folder is in the repository comes back with the build.
        const gone = found.status === 'archived' && !isAgentIdRef(id);
        if (found.myAccess === 'viewer' || gone) part.diagnostics.push(notRunnable(invoke));
        continue;
      }
      passed = false;
      part.diagnostics.push({
        code: 'EP_INVOKE_TARGET_NOT_FOUND',
        severity: 'error',
        file: entry,
        field: step,
        message,
      });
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
