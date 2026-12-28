/**
 * `eigenpal dev`: keep every automation of the repository uploaded as a dev
 * draft while the developer edits, so Studio can run the local source.
 *
 * A save rebuilds only what it touched: a workflow whose bundle inputs
 * changed is built again locally (its bundle and manifest, to report errors
 * and inputs); an agent draft is a commit of the working tree and is reused
 * while nothing outside `workflows/` changed. A workflow draft is the server's
 * build of a working-tree commit, uploaded only when what the workflow is built
 * from differs, so saving without a real change costs nothing.
 */
import { importedProjectFiles } from '@eigenpal/project-compiler';
import {
  DATASET_DIR,
  isSkillEntry,
  SKILL_ENTRY,
  type DiscoveredAutomation,
  type DocumentKind,
} from '@eigenpal/types';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { stageLocalDataset } from '../commands-v1/datasets/lib/eval-dataset';
import { pinnedTarget } from '../evals/experiment';
import { buildLocalAgents } from './agent-build';
import { uploadAgentDraft, type AgentDraft } from './agent-draft';
import type { ApiClient } from './client';
import type { CliConfig } from './config';
import { draftLabel, uploadWorkflowDraft } from './dev-draft';
import {
  agentDetails,
  AgentNotRunnableError,
  ensureAgentDraftRunnable,
  localAgentsInvoked,
  localDetails,
  type LocalDetails,
  type RepoContext,
} from './local-automations';
import type { WorkflowManifest } from './workflow-build';

/** One automation as the dev session reports it to Studio. */
export type SessionAutomation = {
  kind: 'workflow' | 'agent';
  /** The public kind for a document draft built by the workflow runner. */
  documentKind?: DocumentKind;
  name: string;
  /** The latest good draft, pinned: `<id>@<version>` (an agent's version is its commit); null until one exists. */
  target: string | null;
  /** Why the latest source does not build (the target, if any, is older). */
  error: string | null;
  updatedAt: string;
  inputSchema?: Record<string, unknown> | null;
  evalSuite?: DevEvalSuite | null;
  /** Why the local dataset did not reach the draft (the suite, if any, is older). */
  evalError?: string | null;
};

/** Studio groups drafts by public kind. */
export function sessionWire(automations: readonly SessionAutomation[]) {
  return automations.map(({ documentKind, ...automation }) => ({
    ...automation,
    kind: documentKind ?? automation.kind,
  }));
}

/** The draft's dataset as Studio shows it: one case per example folder, by the example it ran as. */
export type DevEvalSuite = {
  id: string;
  /** Changes whenever the examples or the draft they belong to change. */
  revision: string;
  cases: Array<{ id: string; name: string; example: string }>;
};

/** Put the automation's `dataset/` folder into the draft `target`'s dataset; null when the server cannot. */
export type StageDevDataset = (args: {
  root: string;
  dir: string;
  name: string;
  target: string;
}) => Promise<DevEvalSuite | null>;

/**
 * The dataset of a dev draft goes through the draft dataset route, as `eigenpal eval` sends it: the
 * examples are written for the draft and never committed. (Creating them one by one as ordinary
 * examples was a dataset edit, which is a commit on the tracked branch: a draft is not on it, so
 * every sync failed with `dataset_not_reachable`.)
 */
function stageDevDataset(client: ApiClient): StageDevDataset {
  return async ({ root, dir, name, target }) => {
    const { automationId, sourceRef } = pinnedTarget(target);
    const staged = await stageLocalDataset(
      client,
      { root, dir, name, automationId, sourceRef },
      { quiet: true }
    );
    if (!staged)
      throw new Error(
        'This EigenPal server cannot take local dataset examples yet. Run `eigenpal eval` instead.'
      );
    return {
      id: name,
      revision: hashOf([automationId, sourceRef, staged.digest]),
      cases: staged.examples.map((example) => ({
        id: example.name,
        name: example.name,
        example: staged.draftNames.get(example.name) ?? example.name,
      })),
    };
  };
}

type WorkflowState = {
  /** Manifest of the latest good local build. */
  manifest?: WorkflowManifest;
  /** What the latest good build is built from (`LocalDetails.digest`). */
  digest?: string;
  files: string[];
  /** Key of the uploaded draft: the build digest, and the agent draft of the local agents it calls. */
  hash?: string;
  target: string | null;
  /** The latest source does not compile. */
  error: string | null;
  /** The latest upload attempt failed (cleared by the next good one). */
  uploadError: string | null;
  updatedAt: string;
};

type DevSessionDeps = {
  config: CliConfig;
  client: Pick<ApiClient, 'get' | 'post'>;
  uploadAgent?: typeof uploadAgentDraft;
  uploadWorkflow?: typeof uploadWorkflowDraft;
  details?: typeof localDetails;
  agentDetails?: typeof localAgentDetails;
  stageDataset?: StageDevDataset;
  /** The project files and skill folders a workflow draft imports, stamped ({@link importedFilesStamp}). */
  resources?: (root: string, paths: readonly string[]) => string[];
  now?: () => Date;
};

/** Every agent of the repository, compiled in one go, by name. */
async function localAgentDetails(repo: RepoContext): Promise<Map<string, LocalDetails>> {
  const built = await buildLocalAgents(repo);
  return new Map(
    repo.automations.flatMap((a) => {
      const agent = a.kind === 'agent' ? built.get(a.name) : undefined;
      return agent ? [[a.name, agentDetails(a, agent)] as const] : [];
    })
  );
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** How long a failing dataset sync waits before the same draft and folder are sent again: 15 s doubling, at most 10 min. */
export function datasetRetryDelay(failures: number): number {
  return Math.min(15_000 * 2 ** Math.max(0, failures - 1), 10 * 60_000);
}

/** Files up to this size are stamped by their content; larger ones by size and change time. */
const STAMP_CONTENT_MAX_BYTES = 1024 * 1024;

/**
 * The files under `<dir>/dataset/`, stamped so that any edit changes the stamp. Small files (the JSON
 * ones) are stamped by their content: a quick edit that keeps a file's size can keep its change time too
 * (file systems record it with a coarse clock), and would go unseen. Large files (documents,
 * images) are stamped by size and change time, so a save never reads them whole.
 */
function datasetStamp(root: string, dir: string): string[] {
  return folderStamp(join(root, dir, DATASET_DIR), DATASET_DIR);
}

/**
 * The project files a workflow imports as data (`offer-letter.docx`, `style.md`) and the folders of the skills
 * it imports (`skills/checks` for `skills/checks/SKILL.md`), among the files it imports (project-relative).
 */
export function importedFilePaths(files: readonly string[]): string[] {
  const skills = files
    .filter((file) => isSkillEntry(file) && file.includes('/'))
    .map((file) => file.slice(0, -SKILL_ENTRY.length - 1));
  return [
    ...new Set([
      ...importedProjectFiles(files).filter((file) => !skills.some((dir) => under(file, dir))),
      ...skills,
    ]),
  ].sort();
}

/**
 * The imported files and skill folders of a workflow, stamped like a dataset folder. A run reads them from
 * the build of its draft, so editing one (the .docx a template fills, a file of a skill) uploads the
 * workflow again.
 */
export function importedFilesStamp(root: string, paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const abs = join(root, path);
    if (!existsSync(abs)) return [];
    const stat = statSync(abs);
    if (stat.isDirectory()) return folderStamp(abs, path);
    return [
      stat.size <= STAMP_CONTENT_MAX_BYTES
        ? `${path}:${createHash('sha256').update(readFileSync(abs)).digest('hex')}`
        : `${path}:${stat.size}:${stat.mtimeMs}`,
    ];
  });
}

/**
 * Files no build or sync uses, which editors and the OS write next to the real ones: hidden files
 * (`.DS_Store`), Office lock and temporary files while a document is open (`~$offer.docx`, `~WRL0001.tmp`),
 * and Windows thumbnails. Opening a template in Word must not upload a draft.
 */
export function isEditorJunk(name: string): boolean {
  return (
    name.startsWith('.') || name.startsWith('~') || name === 'Thumbs.db' || name === 'desktop.ini'
  );
}

function folderStamp(abs: string, rel: string): string[] {
  const out: string[] = [];
  const walk = (at: string, prefix: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (isEditorJunk(entry.name)) continue;
      const path = `${prefix}/${entry.name}`;
      const file = join(at, entry.name);
      if (entry.isDirectory()) walk(file, path);
      else {
        const stat = statSync(file);
        out.push(
          stat.size <= STAMP_CONTENT_MAX_BYTES
            ? `${path}:${createHash('sha256').update(readFileSync(file)).digest('hex')}`
            : `${path}:${stat.size}:${stat.mtimeMs}`
        );
      }
    }
  };
  walk(abs, rel);
  return out.sort();
}

function under(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

export class DevSession {
  /** Staged suites, with the draft target and the folder state they were staged from. */
  private suites = new Map<string, { key: string; suite: DevEvalSuite }>();
  private suiteErrors = new Map<string, string>();
  /** A failing dataset sync: what it was tried for, how often, and when to try the same again. */
  private suiteRetries = new Map<string, { stamp: string; failures: number; retryAt: number }>();
  private agentDraft?: AgentDraft;
  /** The working-tree commit the workflow drafts are built from. */
  private sourceDraft?: AgentDraft;
  private agentError: string | null = null;
  private readonly workflows = new Map<string, WorkflowState>();
  private agentErrors = new Map<string, string | undefined>();
  private readonly agentIds = new Map<string, string>();
  private agentSchemas = new Map<string, Record<string, unknown> | null>();
  private agentsUpdatedAt = new Map<string, string>();
  private readonly deps: Required<DevSessionDeps>;

  constructor(deps: DevSessionDeps) {
    this.deps = {
      uploadAgent: uploadAgentDraft,
      uploadWorkflow: uploadWorkflowDraft,
      details: localDetails,
      agentDetails: localAgentDetails,
      now: () => new Date(),
      stageDataset: stageDevDataset(deps.client as ApiClient),
      resources: importedFilesStamp,
      ...deps,
    };
  }

  /**
   * Bring drafts up to date. `changed`: repository-relative paths saved since
   * the last build; omitted, everything is built.
   */
  async build(
    repo: RepoContext,
    changed?: readonly string[]
  ): Promise<{
    automations: SessionAutomation[];
    uploaded: string[];
  }> {
    const uploaded: string[] = [];
    const now = this.deps.now().toISOString();
    const all = changed === undefined;
    const agents = repo.automations.filter((a) => a.kind === 'agent');
    const workflows = repo.automations.filter((a) => a.kind === 'workflow');
    const touched = (dirs: readonly string[]) =>
      all || changed!.some((path) => dirs.some((dir) => under(path, dir)));

    // Agents: one draft commit for all of them, reused while only workflow folders change.
    const workflowDirs = workflows.map((w) => w.dir);
    const agentsTouched =
      all || changed!.some((path) => !workflowDirs.some((dir) => under(path, dir)));
    if (agents.length > 0 && agentsTouched) {
      try {
        // Shared helpers can affect every agent. Compile them all before a commit is uploaded or
        // dependent workflows are pinned to it; keep the last good draft on failure.
        const details = await this.deps.agentDetails(repo);
        this.agentErrors = new Map([...details].map(([name, { error }]) => [name, error]));
        if ([...details.values()].some(({ error }) => error)) {
          this.agentError = 'Agent draft has build errors; using the last working draft';
        } else {
          const draft = await this.deps.uploadAgent(
            repo.root,
            this.deps.config,
            this.agentDraft,
            workflowDirs
          );
          for (const agent of agents) {
            // Its id stays the same, and asking again can wait for a server build.
            if (this.agentIds.has(agent.name)) continue;
            try {
              const id = await ensureAgentDraftRunnable(this.deps.client, agent.name, draft);
              this.agentIds.set(agent.name, id);
            } catch (err) {
              if (!(err instanceof AgentNotRunnableError)) throw err;
              this.agentErrors.set(agent.name, err.message);
            }
          }
          this.agentError = null;
          if (!draft.reused) {
            uploaded.push(`agents at ${draft.commit.slice(0, 12)}`);
            for (const agent of agents) this.agentsUpdatedAt.set(agent.name, now);
          }
          this.agentDraft = draft;
          this.agentSchemas = new Map(
            [...details].map(([name, { inputSchema }]) => [
              name,
              (inputSchema as Record<string, unknown> | undefined) ?? null,
            ])
          );
        }
      } catch (err) {
        this.agentError = message(err);
      }
    }

    // Workflows: rebuild edited ones; upload a draft when what one is built from, or a local agent it
    // calls, changed. All drafts of one save are built from one commit of the working tree.
    let source: AgentDraft | undefined;
    for (const workflow of workflows) {
      const state = this.workflows.get(workflow.name);
      // A failed build does not know every file the workflow imports (the bundler stopped early), so a
      // broken workflow is rebuilt on every save: the fix may be in a helper outside its folder. A
      // skill it imports counts with every file of its folder.
      if (
        !state ||
        state.error ||
        touched([workflow.dir, ...state.files, ...importedFilePaths(state.files)])
      ) {
        await this.compileWorkflow(repo, workflow, state, now);
      }
      const current = this.workflows.get(workflow.name)!;
      if (!current.manifest) continue;
      current.uploadError = null;
      try {
        const callsAgents = localAgentsInvoked(repo, current.manifest).length > 0;
        if (callsAgents && !this.agentDraft) {
          current.uploadError = this.agentError ?? 'The local agents it calls have no draft yet';
          continue;
        }
        // A broken agent edit keeps the workflows that call it on their last good draft.
        if (callsAgents && this.agentError && current.target) continue;
        // Imported files are read from the draft's build: editing one (the .docx of a template, a file of a
        // skill) uploads it again, so its runs use the file as it is on disk.
        const resources = hashOf(this.deps.resources(repo.root, importedFilePaths(current.files)));
        const hash = hashOf([
          current.digest,
          callsAgents ? this.agentDraft!.tree : null,
          resources,
        ]);
        if (hash === current.hash) continue;
        source ??= this.sourceDraft = await this.deps.uploadAgent(
          repo.root,
          this.deps.config,
          this.sourceDraft,
          [],
          'workflows'
        );
        const draft = await this.deps.uploadWorkflow(this.deps.client, workflow.name, source);
        Object.assign(current, { hash, target: draft.target, updatedAt: now });
        uploaded.push(`${workflow.name} ${draftLabel(draft.version)}`);
      } catch (err) {
        current.uploadError = message(err);
      }
    }
    // Forget automations whose folders are gone.
    const names = new Set(workflows.map((w) => w.name));
    for (const name of this.workflows.keys()) if (!names.has(name)) this.workflows.delete(name);

    const report = this.report(repo, now);
    for (const item of report) {
      const automation = repo.automations.find(
        (a) => a.kind === item.kind && a.name === item.name
      )!;
      const key = `${item.kind}:${item.name}`;
      // No `dataset/` folder: no suite here, and no error.
      if (!existsSync(join(repo.root, automation.dir, DATASET_DIR))) {
        this.suites.delete(key);
        this.suiteErrors.delete(key);
        this.suiteRetries.delete(key);
      } else if (item.target && !item.error) {
        // Staged again only when the draft or the dataset folder changed since the last sync.
        const stamp = hashOf([item.target, datasetStamp(repo.root, automation.dir)]);
        const staged = this.suites.get(key);
        const retry = this.suiteRetries.get(key);
        // A failing sync is tried again at once when the draft or the folder changed, otherwise
        // after a delay that doubles with each failure; its error is reported meanwhile.
        const due = retry
          ? retry.stamp !== stamp || this.deps.now().getTime() >= retry.retryAt
          : !staged || staged.key !== stamp;
        if (due) {
          try {
            const suite = await this.deps.stageDataset({
              root: repo.root,
              dir: automation.dir,
              name: item.name,
              target: item.target,
            });
            if (suite) this.suites.set(key, { key: stamp, suite });
            this.suiteErrors.delete(key);
            this.suiteRetries.delete(key);
          } catch (error) {
            this.suiteErrors.set(key, message(error));
            const failures = retry?.stamp === stamp ? retry.failures + 1 : 1;
            this.suiteRetries.set(key, {
              stamp,
              failures,
              retryAt: this.deps.now().getTime() + datasetRetryDelay(failures),
            });
          }
        }
      }
      item.evalSuite = this.suites.get(key)?.suite ?? null;
      item.evalError = this.suiteErrors.get(key) ?? null;
    }
    return { automations: report, uploaded };
  }

  private async compileWorkflow(
    repo: RepoContext,
    workflow: DiscoveredAutomation,
    previous: WorkflowState | undefined,
    now: string
  ): Promise<void> {
    const details = await this.deps.details(repo, workflow);
    const base: WorkflowState = previous ?? {
      files: [],
      target: null,
      error: null,
      uploadError: null,
      updatedAt: now,
    };
    if (details.error || !details.manifest) {
      // Keep the last good draft runnable; report why the new source is not.
      this.workflows.set(workflow.name, {
        ...base,
        files: details.files.length > 0 ? details.files : base.files,
        error: details.error ?? 'Could not build',
        updatedAt: now,
      });
      return;
    }
    this.workflows.set(workflow.name, {
      ...base,
      manifest: details.manifest,
      digest: details.digest,
      files: details.files,
      error: null,
    });
  }

  private report(repo: RepoContext, now: string): SessionAutomation[] {
    return repo.automations.map((automation): SessionAutomation => {
      if (automation.kind === 'workflow') {
        const state = this.workflows.get(automation.name);
        return {
          kind: 'workflow',
          ...(automation.documentKind ? { documentKind: automation.documentKind } : {}),
          name: automation.name,
          target: state?.target ?? null,
          error: state?.error ?? state?.uploadError ?? null,
          updatedAt: state?.updatedAt ?? now,
        };
      }
      return {
        kind: 'agent',
        name: automation.name,
        inputSchema: this.agentSchemas.get(automation.name),
        target:
          this.agentDraft && this.agentIds.has(automation.name)
            ? `${this.agentIds.get(automation.name)}@${this.agentDraft.commit}`
            : null,
        error: this.agentErrors.get(automation.name) ?? this.agentError,
        updatedAt: this.agentsUpdatedAt.get(automation.name) ?? now,
      };
    });
  }
}

/** Paths the watcher ignores (relative, `/`-separated). */
export function ignoredPath(path: string): boolean {
  const name = path.split('/').at(-1) ?? '';
  // An editor's lock, temporary or thumbnail file is never a change (opening a template in Word).
  if (name === '.DS_Store' || (isEditorJunk(name) && !name.startsWith('.'))) return true;
  return path
    .split('/')
    .some(
      (part) =>
        part === 'node_modules' ||
        part === 'eigenpal_modules' ||
        part === '.git' ||
        part === '.eigenpal' ||
        part === 'dist'
    );
}

/** What a rebuild changed, for the terminal: only transitions, never repeats. */
type SessionChange =
  | { type: 'broken'; automation: SessionAutomation }
  | { type: 'fixed'; automation: SessionAutomation }
  | { type: 'added'; automation: SessionAutomation }
  | { type: 'removed'; automation: SessionAutomation }
  | { type: 'dataset_failed'; automation: SessionAutomation }
  | { type: 'dataset_synced'; automation: SessionAutomation };

/**
 * Compare two reports. An error is reported when it appears or its text
 * changes, and once more when it goes away; an unchanged error stays quiet.
 * A dataset that did not sync is reported the same way, on its own.
 */
export function sessionChanges(
  before: readonly SessionAutomation[],
  after: readonly SessionAutomation[]
): SessionChange[] {
  const key = (a: SessionAutomation) => `${a.kind}:${a.name}`;
  const previous = new Map(before.map((a) => [key(a), a]));
  const changes: SessionChange[] = [];
  for (const automation of after) {
    const old = previous.get(key(automation));
    previous.delete(key(automation));
    if (!old) {
      changes.push({ type: automation.error ? 'broken' : 'added', automation });
    } else if (automation.error && automation.error !== old.error) {
      changes.push({ type: 'broken', automation });
    } else if (!automation.error && old.error) {
      changes.push({ type: 'fixed', automation });
    }
    if (automation.evalError && automation.evalError !== (old?.evalError ?? null)) {
      changes.push({ type: 'dataset_failed', automation });
    } else if (old?.evalError && !automation.evalError) {
      changes.push({ type: 'dataset_synced', automation });
    }
  }
  for (const automation of previous.values()) changes.push({ type: 'removed', automation });
  return changes;
}
