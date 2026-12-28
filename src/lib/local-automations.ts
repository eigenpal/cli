/**
 * Automations of the source repository the CLI runs in: resolving names,
 * reading their inputs, their state against the tracked branch, and running
 * local source as a dev draft that never goes live.
 */
import type { LocalAgent } from '@eigenpal/project-compiler';
import type {
  DiscoveredAutomation,
  DiscoveredQueue,
  DiscoveryDiagnostic,
  DiscoveryResult,
  PublicAutomationKind,
} from '@eigenpal/types';
import { automationFamily } from '@eigenpal/types';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentErrorText, buildLocalAgents } from './agent-build';
import { uploadAgentDraft } from './agent-draft';
import { fieldsFromJsonSchema, type InputField } from './automation-inputs';
import { ApiError, type ApiClient } from './client';
import type { CliConfig } from './config';
import { draftLabel, uploadWorkflowDraft } from './dev-draft';
import { git, gitText } from './git';
import { discoverRepo, findRepoRoot } from './repo';
import { buildLocalWorkflows, invokedNames, type WorkflowManifest } from './workflow-build';

/**
 * Local comparison baseline, not proof of deployment to any environment: the
 * remote's default branch (`origin/HEAD`, set by clone), else `origin/main`.
 * An imported project's default branch need not be main.
 */
/** What `state` of a local automation compares with: the tracked branch as this clone last fetched it. */
export function localBaselineRef(root: string): string {
  return (
    gitText(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']) || 'origin/main'
  );
}

type AutomationState = 'new' | 'changed' | 'unchanged' | 'deployed' | 'removed' | 'unknown';

export type RepoContext = {
  root: string;
  automations: DiscoveredAutomation[];
  /** The verification queues (`queue.ts`): definitions of the project that never run. */
  queues: DiscoveredQueue[];
  diagnostics: DiscoveryDiagnostic[];
};

/** What people call an automation: a parser and an extractor run as workflows inside. */
export function publicKind(
  automation: Pick<DiscoveredAutomation, 'kind' | 'documentKind'>
): PublicAutomationKind {
  return automation.documentKind ?? automation.kind;
}

export async function loadRepo(start?: string): Promise<RepoContext | undefined> {
  const found = findRepoRoot(start);
  if (!found) return undefined;
  return { ...found, ...(await discoverRepo(found.root)) };
}

/**
 * Find the automation a target names: its name (`kyc-check`) or its folder's path
 * (`invoices/kyc-check`). A version (`@...`) means a deployed version, never local source.
 */
export function resolveLocalAutomation(
  repo: RepoContext,
  target: string
): DiscoveredAutomation | undefined {
  if (target.includes('@')) return undefined;
  const path = (a: DiscoveredAutomation) => (a.folder ? `${a.folder}/${a.name}` : a.name);
  return (
    repo.automations.find((a) => a.name === target) ??
    repo.automations.find((a) => a.dir === target || path(a) === target)
  );
}

/** The names a mistyped one is up against, as a sentence for a `not_found` hint. */
export function knownAutomations(repo: RepoContext): string {
  const names = repo.automations.map((a) => a.name);
  if (!names.length) return 'This project has no automations yet.';
  const more = names.length > 20 ? ` and ${names.length - 20} more` : '';
  return `Its automations are: ${names.slice(0, 20).join(', ')}${more}.`;
}

function hasTrackedRef(root: string): boolean {
  return git(root, ['rev-parse', '--verify', '--quiet', `${localBaselineRef(root)}^{commit}`]).ok;
}

/** Repository-relative paths that differ from the tracked branch (edited, staged or untracked). */
function changedPaths(root: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const diff = git(root, ['diff', '--name-only', '-z', localBaselineRef(root), '--', ...paths]);
  const untracked = git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...paths]);
  return [
    ...new Set([...diff.stdout.split('\0'), ...untracked.stdout.split('\0')].filter(Boolean)),
  ];
}

/**
 * State against the tracked branch. `files`: the repository files the
 * automation is built from (a workflow's bundle inputs, so shared helpers
 * count); defaults to its folder.
 */
export function automationState(
  root: string,
  automation: DiscoveredAutomation,
  files?: readonly string[]
): AutomationState {
  if (!hasTrackedRef(root)) return 'unknown';
  const onBranch = git(root, [
    'cat-file',
    '-e',
    `${localBaselineRef(root)}:./${automation.entry}`,
  ]).ok;
  if (!onBranch) return 'new';
  const paths = files && files.length > 0 ? files : [automation.dir];
  return changedPaths(root, paths).length > 0 ? 'changed' : 'unchanged';
}

/** The definitions of the project at a Git ref, as discovery finds them there. Throws when Git cannot list it. */
export async function discoverAtRef(root: string, ref: string): Promise<DiscoveryResult> {
  // The whole tree (paths relative to the project folder): discovery finds
  // automations in every layout, not only under `workflows/` and `agents/`.
  const listed = git(root, ['ls-tree', '-r', '-z', '--name-only', ref]);
  if (!listed.ok) throw new Error(`Git could not list the files at ${ref}.`);
  const { discoverAutomations } = await import('@eigenpal/types');
  return discoverAutomations(listed.stdout.split('\0').filter(Boolean), {
    read: (path) => {
      const shown = git(root, ['show', `${ref}:./${path}`]);
      return shown.ok ? shown.stdout : undefined;
    },
  });
}

/** Automations on the tracked branch whose folder is gone locally. */
export async function removedAutomations(repo: RepoContext): Promise<DiscoveredAutomation[]> {
  if (!hasTrackedRef(repo.root)) return [];
  const local = new Set(repo.automations.map((automation) => automation.entry));
  const { automations } = await discoverAtRef(repo.root, localBaselineRef(repo.root));
  return automations.filter((automation) => !local.has(automation.entry));
}

export type LocalDetails = {
  automation: DiscoveredAutomation;
  inputs: InputField[] | undefined;
  inputSchema?: unknown;
  outputSchema?: unknown;
  /** The compiled evaluator plan (`.defineEvaluator()` ... `.defineEvalPass()`), when it has one. */
  evaluation?: unknown;
  /** A workflow's manifest: what `describe()` gives, from the local build (SDK 1.0.0). */
  manifest?: WorkflowManifest;
  /** What the source says the automation does. */
  description?: string;
  /** The variables it reads: what its steps, or the agent's shell, declare in `env`. */
  env?: string[];
  /** Repository-relative files the automation is built from. */
  files: string[];
  /** A workflow: sha256 of its manifest and of every file its bundle reads; equal digests build the same. */
  digest?: string;
  error?: string;
};

/** sha256 of a manifest and the contents of the files a build read. */
async function buildDigest(
  root: string,
  manifest: WorkflowManifest,
  files: readonly string[]
): Promise<string> {
  const hash = createHash('sha256').update(JSON.stringify(manifest));
  for (const file of [...files].sort()) {
    hash.update(`\0${file}\0`);
    hash.update(await readFile(join(root, file)).catch(() => Buffer.from('-')));
  }
  return hash.digest('hex');
}

/**
 * Read one automation as the local build gives it: its inputs, output, evaluator and the files it is made of.
 * Nothing is sent anywhere; the server builds what a deploy and a draft run.
 */
export async function localDetails(
  repo: RepoContext,
  automation: DiscoveredAutomation
): Promise<LocalDetails> {
  const base = { automation, files: [automation.dir] };
  try {
    if (automation.kind === 'agent')
      return agentDetails(
        automation,
        (await buildLocalAgents(repo, [automation.name])).get(automation.name)!
      );
    const built = await buildLocalWorkflows(repo, [automation.name]);
    const manifest = built.manifests.get(automation.name);
    const files = built.files.length > 0 ? built.files : base.files;
    if (!manifest)
      return {
        ...base,
        files,
        inputs: undefined,
        error: built.errors.get(automation.name) ?? `${automation.name} did not build`,
      };
    return {
      ...base,
      manifest,
      ...(manifest.description ? { description: manifest.description } : {}),
      ...(manifest.env ? { env: manifest.env } : {}),
      inputs: fieldsFromJsonSchema(manifest.inputSchema),
      inputSchema: manifest.inputSchema,
      ...(manifest.outputSchema !== undefined ? { outputSchema: manifest.outputSchema } : {}),
      ...(manifest.evaluation !== undefined ? { evaluation: manifest.evaluation } : {}),
      files,
      digest: await buildDigest(repo.root, manifest, files),
    };
  } catch (error) {
    return {
      ...base,
      inputs: undefined,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** {@link localDetails} of an agent, from a compile of one or of every agent (`buildLocalAgents`). */
export function agentDetails(automation: DiscoveredAutomation, agent: LocalAgent): LocalDetails {
  const base = { automation, files: [automation.dir] };
  if (!agent.ok) return { ...base, inputs: undefined, error: agentErrorText(agent) };
  const { manifest, inputSchema, outputSchema, evaluation } = agent.definition;
  return {
    ...base,
    files: [automation.dir, ...agent.projectFiles],
    ...(manifest.description ? { description: manifest.description } : {}),
    ...(manifest.workspace?.env ? { env: manifest.workspace.env } : {}),
    inputs: fieldsFromJsonSchema(inputSchema),
    inputSchema,
    ...(evaluation !== undefined ? { evaluation } : {}),
    outputSchema: outputSchema ?? {
      type: 'object',
      properties: { text: { type: 'string', description: "The agent's final answer" } },
    },
  };
}

type DevRunPlan = {
  /** The draft, pinned: `<id>@<version>`, the version of an agent's draft being its commit. */
  target: string;
  /** What was uploaded, for the terminal. */
  notes: string[];
  /** How long the server's build waited for a worker and a code sandbox. */
  buildWaitMs: number;
};

/** One agent of the source cannot run as a draft; the others can. */
export class AgentNotRunnableError extends Error {}

/**
 * Make agent `name` of this repository runnable at a draft commit. An agent the project has a row for (live,
 * or registered by a preview or an earlier draft) runs at any commit of its repository. One it has never had
 * is registered, not live, from the server's build of the draft commit (`POST /api/agent-drafts`): nothing
 * goes live, and the agent runs at that commit before it has ever been live. The same holds when what is live
 * under the name is a workflow. Returns the agent's id.
 */
export async function ensureAgentDraftRunnable(
  client: Pick<ApiClient, 'get' | 'post'>,
  name: string,
  source: { commit: string; branch: string }
): Promise<string> {
  // The id of the agent of that name, or null: the name of a live workflow this source turns into an
  // agent still means the workflow.
  const agentId = async (): Promise<string | null> => {
    const found = (await client.get(`/v1/automations/${encodeURIComponent(name)}`)) as {
      id: string;
      kind?: PublicAutomationKind;
    };
    return !found.kind || automationFamily(found.kind) === 'agent' ? found.id : null;
  };
  try {
    const known = await agentId();
    if (known) return known;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
  const { agentIds } = (await client.post('/api/agent-drafts', {
    source: { commit: source.commit, branch: source.branch },
  })) as { agentIds?: Record<string, string> };
  const registered = agentIds ? agentIds[name] : await agentId();
  if (!registered)
    throw new AgentNotRunnableError(
      agentIds
        ? `${name} cannot run as a draft: the server did not register it as an agent you can open. Run \`eigenpal check\`, or ask an admin whether you may open the agent ${name}.`
        : `${name} is a live workflow, and this EigenPal server cannot run local source that turns it into an agent. Rename the agent to try it, or update the server.`
    );
  return registered;
}

/** The agents of this repository a workflow invokes by name. */
export function localAgentsInvoked(repo: RepoContext, manifest: WorkflowManifest): string[] {
  const local = new Set(repo.automations.filter((a) => a.kind === 'agent').map((a) => a.name));
  return invokedNames(manifest).filter((name) => local.has(name));
}

/**
 * The local agents a workflow calls, also through the local workflows it invokes (at any depth): a draft
 * runs them all at its own commit, so the draft note names them all (dogfood, 4 Dec: an agent called from
 * an invoked workflow ran as a draft but was left out).
 */
export async function localAgentsInvokedDeep(
  repo: RepoContext,
  manifest: WorkflowManifest,
  /**
   * Repository-relative files the workflow is built from. A sub-workflow it imports is not named in its
   * outline (a local build names only the workflows it builds), but the agents that sub-workflow imports are
   * among these files (b-sonnet R8 #19: an agent reached through an imported sub-workflow was left out).
   */
  files: readonly string[] = []
): Promise<string[]> {
  const agents = new Set(localAgentsInvoked(repo, manifest));
  const reached = new Set(files);
  for (const agent of repo.automations)
    if (agent.kind === 'agent' && reached.has(agent.entry)) agents.add(agent.name);
  const seen = new Set<string>();
  let next = invokedNames(manifest);
  while (next.length) {
    const local = next.filter(
      (name) =>
        !seen.has(name) && repo.automations.some((a) => a.kind === 'workflow' && a.name === name)
    );
    for (const name of local) seen.add(name);
    if (!local.length) break;
    const built = await buildLocalWorkflows(repo, local);
    next = [];
    for (const child of built.manifests.values()) {
      for (const agent of localAgentsInvoked(repo, child)) agents.add(agent);
      next.push(...invokedNames(child));
    }
  }
  return [...agents].sort();
}

/** Where a draft build stands while the CLI waits for it (F12). */
export type DraftPhase =
  { stage: 'uploading' } | { stage: 'queued'; ahead: number } | { stage: 'building' };

/** The phase as the wait line says it: "waiting for a build slot, 3 ahead", "building". */
export function draftPhaseText(phase: DraftPhase): string {
  if (phase.stage === 'uploading') return 'uploading the local source';
  if (phase.stage === 'queued')
    return `waiting for a build slot${phase.ahead > 0 ? `, ${phase.ahead} ahead` : ''}`;
  return 'building';
}

/**
 * While the server builds `commit`, ask every `everyMs` where its build stands
 * (`GET /v1/projects/{project}/builds?commit=`) and report it. A server without the route (or any error)
 * ends the watch quietly: the wait goes on without a phase. Returns the stop function.
 */
export function watchDraftBuild(
  client: Pick<ApiClient, 'get'>,
  project: string,
  commit: string,
  onPhase: (phase: DraftPhase) => void,
  everyMs = 2_000
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    try {
      const body = (await client.get(`/v1/projects/${encodeURIComponent(project)}/builds`, {
        commit,
      })) as { data?: Array<{ status?: string; ahead?: number }> };
      const row = body.data?.[0];
      if (stopped) return;
      if (row?.status === 'queued') onPhase({ stage: 'queued', ahead: row.ahead ?? 0 });
      else if (row?.status === 'running') onPhase({ stage: 'building' });
    } catch {
      stopped = true;
    }
    if (!stopped) timer = setTimeout(tick, everyMs);
  };
  timer = setTimeout(tick, Math.min(everyMs, 500));
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/**
 * Upload local source as a draft and return the pinned target. The draft is the working tree, committed
 * without touching the developer's branch and pushed to their dev branch on EigenPal Git; the server builds
 * that commit (the same build as a push) and runs it. A workflow's calls to agents of this repository use the
 * agents of the same commit, so the run uses the local agents too.
 */
export async function prepareDevRun(
  repo: RepoContext,
  details: LocalDetails,
  client: Pick<ApiClient, 'get' | 'post'>,
  config: CliConfig,
  /** Report where the draft build stands (`project`: the project slug or id the build route takes). */
  watch?: { project: string; onPhase: (phase: DraftPhase) => void }
): Promise<DevRunPlan> {
  const { automation } = details;
  if (automation.kind === 'agent') {
    const draft = await uploadAgentDraft(repo.root, config);
    const id = await ensureAgentDraftRunnable(client, automation.name, draft);
    return {
      target: `${id}@${draft.commit}`,
      // Worded like a workflow's draft note (b-sonnet R8 #19): what runs, where it was uploaded, and that
      // nothing live changes.
      notes: [
        `agent ${automation.name}, draft ${draft.commit.slice(0, 12)} of the local source (on ${draft.branch}, uploaded to EigenPal, not to your Git host); nothing live changes`,
      ],
      buildWaitMs: 0,
    };
  }
  if (!details.manifest) throw new Error(details.error ?? `Could not build ${automation.name}`);
  // The agents it invokes need nothing here: the server registers the ones the project has never had when it
  // builds the draft, and the draft runs them at its own commit.
  const agents = await localAgentsInvokedDeep(repo, details.manifest, details.files);
  watch?.onPhase({ stage: 'uploading' });
  const source = await uploadAgentDraft(repo.root, config);
  const stop = watch
    ? watchDraftBuild(client, watch.project, source.commit, watch.onPhase)
    : () => {};
  const draft = await uploadWorkflowDraft(client, automation.name, source).finally(stop);
  const notes = [
    draft.created
      ? // Dogfood R6 #15: "no live version was created" read as "nothing is live" for a live workflow.
        `${publicKind(automation)} ${automation.name}, ${draftLabel(draft.version)}, a new private draft; nothing live changes`
      : `${publicKind(automation)} ${draftLabel(draft.version)}; the live version is unchanged`,
  ];
  if (agents.length)
    notes.push(`local agents ${agents.join(', ')} at draft ${source.commit.slice(0, 12)}`);
  return { target: draft.target, notes, buildWaitMs: draft.buildWaitMs };
}
