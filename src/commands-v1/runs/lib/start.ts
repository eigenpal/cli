/**
 * Starting and following runs: which version a name means (local source as a
 * draft, what is live, or a release), the run-start request with its files,
 * and the wait that ends at a final state or at `waiting` (CLI_SPEC 15.7).
 */
import {
  automationNameProblem,
  ExecutionTagsSchema,
  isPreviewVersionRef,
  parseWorkflowVersionSelector,
  runStartBody,
  versionSelectorProblem,
  type DiscoveredAutomation,
  type RunAddress,
} from '@eigenpal/types';
import { basename, join } from 'node:path';
import {
  CliError,
  emitLine,
  emitStarted,
  isJson,
  pipedNowLine,
  progress,
  setExitCode,
  toCliError,
  waitFor,
  withPipedWait,
  withWarnings,
  type PipedClock,
  type ResolvedContext,
} from '../../../kernel';
import { isAutomationId } from '../../../lib/automation-id';
import { fieldsFromJsonSchema, type InputField } from '../../../lib/automation-inputs';
import { buildFailureHint } from '../../../lib/build-failure';
import { ApiError, LINKED_PROJECT_UNSEEN, type ApiClient } from '../../../lib/client';
import type { CliConfig } from '../../../lib/config';
import { guessMimeType } from '../../../lib/fs-helpers';
import { git, gitText, gitTopLevel } from '../../../lib/git';
import {
  draftPhaseText,
  knownAutomations,
  loadRepo,
  localDetails,
  prepareDevRun,
  publicKind,
  resolveLocalAutomation,
  type DraftPhase,
  type LocalDetails,
  type RepoContext,
} from '../../../lib/local-automations';
import { createRunEventTail } from '../../../lib/run-events';
import { newIdempotencyKey, uploadReusableFile } from '../../../lib/upload-reusable-file';
import { assertDependenciesInstalled } from '../../project/lib/dependencies';
import { replaceNestedFiles } from './inputs';
import { buildPreparedRunRequest } from './run-form-data';
import {
  FINAL_STATES,
  renderRun,
  runNext,
  runState,
  runWaitInfo,
  waitedRunIds,
  waitingFor,
} from './view';

type Obj = Record<string, unknown>;

export type Resolved =
  | {
      mode: 'draft';
      name: string;
      repo: RepoContext;
      automation: DiscoveredAutomation;
      details: LocalDetails;
      fields: InputField[] | undefined;
      /** The input JSON Schema, when known. */
      inputSchema: unknown;
    }
  | {
      mode: 'live' | 'release';
      name: string;
      /** What the run start sends. */
      address: RunAddress;
      version: string | null;
      fields: InputField[] | undefined;
      /** The input JSON Schema, when known. */
      inputSchema: unknown;
      repo: RepoContext | undefined;
      automation: DiscoveredAutomation | undefined;
    };

/** `payment-review@1.4.0` as name and version. */
export function splitVersion(text: string): { name: string; version: string | null } {
  const at = text.indexOf('@');
  if (at <= 0) return { name: text, version: null };
  return { name: text.slice(0, at), version: text.slice(at + 1) || null };
}

/** Refuses a version or a name the run grammar does not take, naming the new form. */
export function checkRunText(name: string, version: string | null): void {
  const nameProblem = automationNameProblem(name.split('/').at(-1)!);
  if (nameProblem) throw new CliError('invalid_value', nameProblem);
  if (version !== null && !parseWorkflowVersionSelector(version) && !isPreviewVersionRef(version))
    throw new CliError('invalid_value', versionSelectorProblem(version), {
      hint: 'A preview runs by its branch name or the commit of its newest build: <automation>@<branch> or <automation>@<commit> (7 or more characters).',
    });
}

/**
 * The name a command works with for what it was given: a name stays as it is. An id goes to the server as an id,
 * except one of a live automation of this clone's own project, which becomes its name so the clone runs its own
 * source. An id of another project, an archived automation or one the server does not know is never turned into a
 * name here: the server answers for it.
 */
export async function nameOfAutomationRef(resolved: ResolvedContext, ref: string): Promise<string> {
  const bare = ref.split('/').at(-1)!;
  if (!isAutomationId(bare)) return ref;
  const here = resolved.project?.slug ?? resolved.project?.ref;
  if (!here) return ref;
  const found = (await resolved.client
    .get(`/v1/automations/${encodeURIComponent(bare)}`)
    .catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    })) as Obj | null;
  const project = found?.project as { id?: string; slug?: string } | undefined;
  const ofThisClone = here === project?.slug || here === project?.id;
  return found && found.status === 'active' && typeof found.name === 'string' && ofThisClone
    ? found.name
    : ref;
}

/**
 * Whether a version names a preview build (a branch, or a commit of its build; a full sha may also be a
 * live version, which the server prefers): not a release, a range or live.
 */
export function namesPreview(version: string | null): version is string {
  return version !== null && isPreviewVersionRef(version);
}

/** The project a `<project>/<automation>` name starts with, or null for a bare name. */
export function projectPrefix(name: string): string | null {
  const parts = name.split('/');
  return parts.length === 2 && parts[0] && parts[1] ? parts[0] : null;
}

/** The project folder, unless --project or EIGENPAL_PROJECT names another project. */
export async function projectRepo(resolved: ResolvedContext): Promise<RepoContext | undefined> {
  if (!resolved.root) return undefined;
  const project = resolved.project;
  const link = resolved.link?.connection.project;
  if (project && (project.source === 'flag' || project.source === 'env') && link)
    if (project.ref !== link.slug && project.ref !== link.id) return undefined;
  if (project && (project.source === 'flag' || project.source === 'env') && !link) return undefined;
  return loadRepo(resolved.root);
}

/**
 * The file an evaluator of `name` goes in (its entry file, such as `workflow.ts`, absolute) and the automation's
 * kind, when this folder is a clone that holds it; otherwise null.
 */
export async function evaluatorPlaceOf(
  resolved: ResolvedContext,
  name: string | null
): Promise<{ evaluatorFile: string; kind: string } | null> {
  if (!name) return null;
  const repo = await projectRepo(resolved).catch(() => undefined);
  const local = repo ? resolveLocalAutomation(repo, name) : undefined;
  if (!repo || !local) return null;
  // Absolute (F12): the step names the one file to edit, wherever the agent runs it from.
  return { evaluatorFile: join(repo.root, local.entry), kind: publicKind(local) };
}

/** The live automation of a name (or an id), as the server has it in the project. */
export async function liveAutomation(
  client: ApiClient,
  name: string,
  project: string | null,
  /** A preview build (`namesPreview`): its preview of `name`, which need not be live yet. */
  preview?: string,
  /** Wait for a branch's newest commit to be previewed first (`awaitBranchPreview`). */
  wait?: PreviewWait
): Promise<Obj> {
  if (preview && wait && project) await awaitBranchPreview(client, project, preview, wait);
  return preview
    ? getPreview(client, name, project, preview)
    : getAutomation(client, name, project);
}

async function getAutomation(
  client: ApiClient,
  name: string,
  project: string | null,
  /** Another project than the one the client is on. */
  otherProject?: string
): Promise<Obj> {
  const query = otherProject ? `?project=${encodeURIComponent(otherProject)}` : '';
  try {
    return (await client.get(`/v1/automations/${encodeURIComponent(name)}${query}`)) as Obj;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      throw (await unknownProject(client, project)) ?? notLive(name, project);
    throw err;
  }
}

/** The preview `ref` (a branch, or a commit of its newest build) of automation `name`, or the live one at a full commit. */
async function getPreview(
  client: ApiClient,
  name: string,
  project: string | null,
  ref: string
): Promise<Obj> {
  const query = new URLSearchParams({ version: ref, ...(project ? { project } : {}) });
  try {
    return (await client.get(`/v1/automations/${encodeURIComponent(name)}?${query}`)) as Obj;
  } catch (err) {
    // A branch without a preview is answered as a version that does not exist (400), with that code.
    const code = err instanceof ApiError ? toCliError(err).code : null;
    if (code === 'not_found' || (code === 'validation_failed' && looksLikeBranch(err))) {
      const unknown = await unknownProject(client, project);
      if (unknown) throw unknown;
      const pending = await pendingPreview(client, project, ref);
      if (pending) throw pending;
      throw new CliError(
        code,
        `No preview of ${name} at ${ref}${project ? ` in project ${project}` : ''}.`,
        {
          hint: 'A preview is the newest build of a pushed branch other than the production branch that changes this project. A branch pushed a moment ago shows up in `eigenpal status` (previews[]) within a minute, first as building. Name one by its branch or the commit of its newest build.',
          next: ['eigenpal status'],
        }
      );
    }
    throw err;
  }
}

/** `"<ref>" is not a version ...`, the server's answer for a branch it has no preview of. */
function looksLikeBranch(err: unknown): boolean {
  return err instanceof Error && err.message.includes('is not a version');
}

/** The error for a project that does not exist (or that this key cannot see); null when it is there. */
async function unknownProject(client: ApiClient, project: string | null): Promise<CliError | null> {
  if (!project) return null;
  try {
    await client.get(`/v1/projects/${encodeURIComponent(project)}`);
    return null;
  } catch (err) {
    // Only the server's own answer about the project counts, not a 404 of anything else.
    const { code, message, hint } = toCliError(err);
    if (code !== 'not_found' || !/^Project .*not found/.test(message)) return null;
    return new CliError('not_found', `Project ${project} not found.`, {
      hint: hint === LINKED_PROJECT_UNSEEN ? hint : PROJECTS_HINT,
      next: ['eigenpal projects list'],
      cause: err,
    });
  }
}

/** A branch preview as `GET /v1/projects/{id}/status` lists it (the fields the CLI reads). */
export interface PreviewStatus {
  branch: string;
  headCommit: string;
  /** The newest build asked for. `failureCause`: whose problem a failed build is; an older server does not say. */
  build: {
    status?: string;
    commitSha?: string;
    failureCause?: string | null;
    warnings?: string[];
  } | null;
  previewed: boolean;
  waitingForSlot: boolean;
  problem: string | null;
  workflows?: Array<{ name: string }>;
  agents?: string[];
}

/** Where a branch preview stands: ready to run, still building, waiting for a slot, or failed. */
export function previewState(
  preview: PreviewStatus
): 'ready' | 'building' | 'waiting_for_slot' | 'failed' {
  if (preview.build?.status === 'failed' || (preview.problem && !preview.previewed))
    return 'failed';
  if (preview.waitingForSlot) return 'waiting_for_slot';
  // `previewed` is about the newest build. It may be of an older commit than the head: a commit that
  // changes no project file builds nothing.
  return preview.previewed ? 'ready' : 'building';
}

/** How `eval` and `run` wait for the preview a branch name means (`awaitBranchPreview`). */
export interface PreviewWait {
  timeoutMs: number;
  /** The clone, when the command runs in one: its `origin/<branch>` is the commit just pushed. */
  root?: string | null;
  /** The command that starts it again, for `next` when the wait runs out. */
  again: string;
  /** The command that runs what is live instead, for `next` when the branch has no preview to wait for. */
  liveCommand?: string;
  clock?: PipedClock;
  /** Test hooks. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  intervalMs?: number;
}

const waitedFor = (ms: number) =>
  ms < 1000
    ? `${ms}ms`
    : ms < 120_000
      ? `${Math.round(ms / 1000)}s`
      : `${Math.round(ms / 60_000)} minutes`;

/**
 * How long EigenPal may take to see a push before the CLI goes on with what it has seen: a project is polled
 * every 50 seconds or more, longer when the organization's pass is busy. `--timeout` still bounds the wait.
 */
export const PUSH_SEEN_GRACE_MS = 5 * 60_000;

/** The commit `git push` last sent for `branch` from this clone (its `origin/<branch>`), if any. */
function pushedCommit(root: string | null | undefined, branch: string): string | null {
  if (!root) return null;
  const sha = gitText(root, [
    'rev-parse',
    '--verify',
    '--quiet',
    `refs/remotes/origin/${branch}^{commit}`,
  ]);
  return sha && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/** What `GET /v1/projects/{id}/status` says about the live branch (the fields the CLI reads). */
interface LiveStatus {
  branch?: string;
  headCommit?: string;
  live?: boolean;
  build?: { commitSha?: string } | null;
  appliedBuild?: { commitSha?: string } | null;
}

async function previewStatuses(
  client: ApiClient,
  project: string
): Promise<{ previews: PreviewStatus[]; live: LiveStatus | null } | null> {
  try {
    const body = (await client.get(`/v1/projects/${encodeURIComponent(project)}/status`)) as {
      previews?: PreviewStatus[];
      live?: LiveStatus | null;
    };
    return { previews: body.previews ?? [], live: body.live ?? null };
  } catch (err) {
    // A restart is ridden out by the wait; anything else leaves the decision to the lookup.
    if (err instanceof ApiError && err.status >= 500) throw err;
    return null;
  }
}

/**
 * The live commit (or the live branch's head) that already holds `pushed`, when this clone can tell:
 * `pushed` is in its history (a release merged the branch), or this project's folder is the same in
 * both (a squash merge). EigenPal builds no preview of such a branch, so there is nothing to wait for
 * (dogfood R10 E2: right after a release, `eval x@<branch>` waited 30 minutes for one).
 */
function liveCommitHolding(
  root: string | null | undefined,
  pushed: string,
  live: LiveStatus | null
): string | null {
  if (!root || !live) return null;
  const running = live.live ? live.build : (live.appliedBuild ?? live.build);
  const candidates = [
    running?.commitSha,
    live.headCommit,
    live.branch && `refs/remotes/origin/${live.branch}`,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const sha = gitText(root, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]);
    if (!sha) continue;
    if (git(root, ['merge-base', '--is-ancestor', pushed, sha]).ok) return sha;
    if (git(root, ['diff', '--quiet', '--no-renames', pushed, sha, '--', '.']).ok) return sha;
  }
  return null;
}

/**
 * Wait until the preview a branch name means is the branch's newest build (dogfood R8:
 * `eval invoice@<branch>` 7 s after a push scored the previous commit and said nothing; a push a
 * moment old answered exit 5 "No preview", then exit 6 "still building", although the command takes
 * --timeout). The newest commit is the one this clone pushed (`origin/<branch>`) when EigenPal has not
 * seen it yet (at most `PUSH_SEEN_GRACE_MS`), else the branch head EigenPal reports. A commit sha
 * names one build and is not waited for. A build that fails ends the wait with its problem; a wait
 * that runs out exits 3 with the command to run again.
 */
export async function awaitBranchPreview(
  client: ApiClient,
  project: string,
  ref: string,
  wait: PreviewWait
): Promise<void> {
  if (/^[0-9a-f]{7,40}$/i.test(ref)) return;
  const now = wait.now ?? Date.now;
  const started = now();
  const pushed = pushedCommit(wait.root, ref);
  type Seen = { previews: PreviewStatus[] | null; live?: LiveStatus | null };
  const find = (seen: Seen) => seen.previews?.find((p) => p.branch === ref) ?? null;
  const pushNotSeen = (found: PreviewStatus | null) =>
    !!pushed && (!found || found.headCommit !== pushed) && now() - started < PUSH_SEEN_GRACE_MS;
  const settled = (seen: Seen): boolean => {
    if (seen.previews === null) return true;
    const found = find(seen);
    if (pushNotSeen(found)) return false;
    if (!found) return true;
    return previewState(found) === 'ready' || previewState(found) === 'failed';
  };
  const describe = (seen: Seen, ms: number) => {
    const found = find(seen);
    const commit = (pushed ?? found?.headCommit ?? '').slice(0, 7);
    const what = pushNotSeen(found)
      ? `waiting for EigenPal to see the push of ${ref}${commit ? ` (commit ${commit})` : ''}`
      : found && previewState(found) === 'waiting_for_slot'
        ? `the preview of ${ref} waits for a free preview slot`
        : `building the preview of ${ref}${commit ? ` (commit ${commit})` : ''}`;
    return `${what}, ${Math.round(ms / 1000)}s`;
  };
  const read = async (): Promise<Seen> => {
    const status = await previewStatuses(client, project);
    return { previews: status?.previews ?? null, live: status?.live ?? null };
  };
  const first = await read();
  const current = find(first);
  // A preview of the branch at a commit this clone's push does not hold means EigenPal has newer commits
  // of it than this clone (another clone pushed, this one did not fetch): that preview is the answer, so
  // only a branch with no preview, or one older than this clone's push, is checked against what is live.
  const cloneIsNewest = (sha: string) =>
    !current ||
    (current.headCommit !== sha &&
      !!wait.root &&
      git(wait.root, ['merge-base', '--is-ancestor', current.headCommit, sha]).ok);
  if (pushed && cloneIsNewest(pushed)) {
    const holding = liveCommitHolding(wait.root, pushed, first.live ?? null);
    if (holding) {
      const branch = first.live?.branch ?? 'the live branch';
      const live =
        wait.liveCommand ??
        // `@live`, not the bare name: in a project folder the bare name runs this clone as a draft.
        (wait.again.includes(`@${ref}`) ? wait.again.replace(`@${ref}`, '@live') : null);
      throw new CliError(
        'not_found',
        `${ref} has no preview: its commit ${pushed.slice(0, 7)} is already in what is live on ${branch} (commit ${holding.slice(0, 7)}), so EigenPal builds no preview of it.`,
        {
          hint: `Run what is live instead (@live in place of @${ref}). Push a commit that changes the project to ${ref} to get a new preview of it.`,
          next: [...new Set([...(live ? [live] : []), 'eigenpal status'])],
        }
      );
    }
  }
  if (settled(first) && (!current || previewState(current) === 'ready')) return;
  const result = await waitFor<Seen>({
    poll: read,
    done: settled,
    timeoutMs: wait.timeoutMs,
    intervalMs: wait.intervalMs ?? 2000,
    describe,
    ...(wait.clock ? { pipedClock: wait.clock } : {}),
    ...(wait.sleep ? { sleep: wait.sleep } : {}),
    ...(wait.now ? { now: wait.now } : {}),
  });
  const found = find(result.value);
  if (result.timedOut) {
    const commit = (pushed ?? found?.headCommit ?? '').slice(0, 7);
    throw new CliError(
      'timeout',
      `The preview of ${ref}${commit ? ` (commit ${commit})` : ''} was not ready within ${waitedFor(wait.timeoutMs)}, so nothing was started.`,
      {
        hint: 'It is still building. Run the same command again to keep waiting, or pass a longer --timeout. `eigenpal status` shows each preview (previews[].state).',
        next: [...new Set([wait.again, 'eigenpal status'])],
      }
    );
  }
  if (found && previewState(found) === 'failed') {
    const failed = await pendingPreview(client, project, ref);
    if (failed) throw failed;
  }
}

/**
 * Why `ref` has no preview to run yet, when the project's status knows the branch (or the commit of
 * its head): its build is still running, waits for a slot or failed. Null when the branch is unknown.
 */
async function pendingPreview(
  client: ApiClient,
  project: string | null,
  ref: string
): Promise<CliError | null> {
  if (!project) return null;
  let previews: PreviewStatus[];
  try {
    const body = (await client.get(`/v1/projects/${encodeURIComponent(project)}/status`)) as {
      previews?: PreviewStatus[];
    };
    previews = body.previews ?? [];
  } catch {
    return null;
  }
  const lower = ref.toLowerCase();
  const found = previews.find(
    (p) => p.branch === ref || (lower.length >= 7 && p.headCommit.toLowerCase().startsWith(lower))
  );
  if (!found) return null;
  const state = previewState(found);
  const commit = found.headCommit.slice(0, 7);
  if (state === 'failed') {
    const cause = found.build?.failureCause;
    const theirs = cause === 'eigenpal' || cause === 'other';
    return new CliError(
      'build_failed',
      `The preview of ${found.branch} (commit ${commit}) did not build${found.problem ? `: ${found.problem}` : '.'}`,
      {
        hint: buildFailureHint(
          cause,
          'Run `eigenpal check` on the branch to see what does not build, fix it and push again.'
        ),
        next: [theirs ? 'eigenpal status' : 'eigenpal check'],
      }
    );
  }
  if (state === 'ready') return null;
  return new CliError(
    'not_live',
    state === 'waiting_for_slot'
      ? `The preview of ${found.branch} (commit ${commit}) waits for a free preview slot: the project already previews the most branches it builds at a time.`
      : `The preview of ${found.branch} (commit ${commit}) is still building.`,
    {
      hint:
        state === 'waiting_for_slot'
          ? 'Delete or merge a branch you no longer need, or wait, then run it again. `eigenpal status` shows each preview (previews[]).'
          : 'Run it again when `eigenpal status` shows the preview as ready (previews[].state); a branch name instead of the commit waits for it.',
      next: ['eigenpal status'],
    }
  );
}

const PROJECTS_HINT = 'See the projects you can open with `eigenpal projects list`.';

function notLive(name: string, project: string | null): CliError {
  return new CliError(
    'not_found',
    `No automation named ${name} is live${project ? ` in project ${project}` : ''}.`,
    {
      hint: 'See the automations with `eigenpal automations list --live`.',
      next: ['eigenpal automations list --live'],
    }
  );
}

/** Which version of `automation[@version]` runs (CLI_SPEC 8.3). */
export async function resolveRunTarget(
  resolved: ResolvedContext,
  text: string,
  /** For a preview at a branch: wait until its newest commit is previewed. */
  wait?: Omit<PreviewWait, 'root'>
): Promise<Resolved> {
  const split = splitVersion(text);
  const { version } = split;
  const name = await nameOfAutomationRef(resolved, split.name);
  checkRunText(name, version);
  const repo = await projectRepo(resolved);
  const automation = repo ? resolveLocalAutomation(repo, name) : undefined;
  // A path of this folder wins; otherwise `<project>/<automation>` names another project.
  const other = automation ? null : projectPrefix(name);
  const bare = automation?.name ?? name.split('/').at(-1)!;
  // An id names its own project: it is never read in this folder's project (the server refuses a mismatch).
  const projectLabel =
    other ??
    (isAutomationId(bare) ? null : (resolved.project?.slug ?? resolved.project?.ref)) ??
    null;
  if (repo && automation && version === null) {
    // A draft is a commit of this folder built from its own node_modules: say so before building.
    assertGitClone(repo.root, projectLabel);
    assertDependenciesInstalled(repo.root);
    const details = await localDetails(repo, automation);
    if (details.error)
      throw new CliError('build_failed', `${automation.name} does not build: ${details.error}`, {
        hint: `Run \`eigenpal check ${automation.name}\` to see what to fix.`,
        next: [`eigenpal check ${automation.name}`],
      });
    return {
      mode: 'draft',
      name: automation.name,
      repo,
      automation,
      details,
      fields: details.inputs,
      inputSchema: details.inputSchema,
    };
  }
  if (repo && !automation && !other && version === null) {
    throw new CliError('not_found', `${name} is not an automation of this project.`, {
      hint: `${knownAutomations(repo)} To run what is live${repo.automations.length ? ' elsewhere' : ''}, name it ${name}@live.`,
      next: ['eigenpal automations list'],
    });
  }
  // A preview (`@<branch>`, `@<commit>`) need not be live yet: the server resolves the name in it.
  const preview = namesPreview(version) ? version : undefined;
  const detail = preview
    ? await liveAutomation(
        resolved.client,
        bare,
        other ?? projectLabel,
        preview,
        wait ? { ...wait, root: other ? null : (repo?.root ?? null) } : undefined
      )
    : await getAutomation(resolved.client, bare, projectLabel, other ?? undefined);
  const schema = detail.inputSchema;
  const pinned = version && version !== 'live' ? version : null;
  // Omitted for a project API key outside a folder: the server knows its project.
  const project = projectLabel ?? undefined;
  return {
    mode: pinned ? 'release' : 'live',
    name: bare,
    address: {
      ...(project ? { project } : {}),
      automation: bare,
      ...(pinned ? { version: pinned } : {}),
    },
    version: pinned,
    fields: schema ? fieldsFromJsonSchema(schema) : undefined,
    inputSchema: schema,
    repo,
    automation,
  };
}

/** `not_a_project` when the project folder is not in a Git clone: a draft is a commit of it. */
function assertGitClone(root: string, project: string | null): void {
  if (gitTopLevel(root)) return;
  const slug = project ?? '<project>';
  throw new CliError(
    'not_a_project',
    `${root} holds the project files but is not a Git clone, so its source cannot run as a draft.`,
    {
      hint: `Clone the project with \`eigenpal clone ${slug}\` and work in the project folder it names (copied files are not a clone). To run what is live instead, name it <automation>@live.`,
      next: [`eigenpal clone ${slug}`],
    }
  );
}

/**
 * The server builds the project from its folder in the repository. A draft
 * from a repository whose layout differs (the files copied out of the clone,
 * `git init` at another level) fails with "The folder X does not exist at
 * <commit>": say what that means.
 */
export function layoutError(err: unknown, project: string | null): CliError | null {
  const message = err instanceof Error ? err.message : String(err);
  const match = /The folder (\S+) does not exist at ([0-9a-f]{7,40})/.exec(message);
  if (!match) return null;
  const slug = project ?? '<project>';
  return new CliError('build_failed', message, {
    hint: `The project lives in the folder ${match[1]}/ of its repository, so the Git root must hold ${match[1]}/ and commands run in that folder. Clone it with \`eigenpal clone ${slug}\` and work in the folder its \`path\` names; do not copy the project files out of the clone or run \`git init\` inside it.`,
    next: [`eigenpal clone ${slug}`],
    cause: err,
  });
}

/**
 * What starts the draft `<id>@<version>`: `0.0.<ms>` of a workflow, by its name; the draft commit of an
 * agent, by its id, because its name means the workflow while one of that name is live.
 */
export function draftAddress(
  automation: Pick<DiscoveredAutomation, 'kind' | 'name'>,
  target: string,
  project?: string
): RunAddress {
  const at = target.lastIndexOf('@');
  return {
    ...(project ? { project } : {}),
    automation: automation.kind === 'agent' ? target.slice(0, at) : automation.name,
    version: target.slice(at + 1),
  };
}

/** Upload the local source as a draft; the address that runs it. */
export async function prepareDraft(
  resolved: ResolvedContext,
  target: Extract<Resolved, { mode: 'draft' }>,
  /** The piped wait cadence of the command, when the build is one of several phases (eval). */
  clock?: PipedClock
): Promise<{ target: string; address: RunAddress; buildWaitMs: number }> {
  progress(
    `Running local ${target.automation.kind} ${target.name} as a draft; nothing live changes. Building the draft (it queues for a sandbox when every sandbox is busy)...`
  );
  // Where the build stands (F12): the wait line and, on a terminal, a line when the phase changes.
  let phase: DraftPhase | null = null;
  const project = resolved.project?.ref ?? resolved.project?.slug ?? null;
  const watch = project
    ? {
        project,
        onPhase: (next: DraftPhase) => {
          if (phase?.stage !== next.stage && next.stage !== 'uploading')
            progress(`  ${draftPhaseText(next)}...`);
          phase = next;
        },
      }
    : undefined;
  try {
    const plan = await withPipedWait(
      prepareDevRun(
        target.repo,
        target.details,
        resolved.client,
        resolved.config as CliConfig,
        watch
      ),
      (ms) =>
        `building the draft of ${target.name}${phase ? `: ${draftPhaseText(phase)}` : ''}, ${Math.round(ms / 1000)}s`,
      Date.now,
      clock
    );
    for (const note of plan.notes) progress(`  ${note}`);
    const label = resolved.project?.slug ?? resolved.project?.ref;
    return {
      target: plan.target,
      address: draftAddress(target.automation, plan.target, label),
      buildWaitMs: plan.buildWaitMs,
    };
  } catch (err) {
    const layout = layoutError(err, resolved.project?.slug ?? resolved.project?.ref ?? null);
    if (layout) throw layout;
    if (err instanceof ApiError || err instanceof CliError) throw err;
    throw err;
  }
}

/** POST /v1/runs with the input and files; the start body. */
export async function startRun(
  client: ApiClient,
  address: RunAddress,
  input: { input: Record<string, unknown>; files: string[] },
  tags: string[]
): Promise<Obj> {
  try {
    return await postRun(client, address, input, tags);
  } catch (err) {
    if (
      !(err instanceof ApiError) ||
      !address.version ||
      !err.message.startsWith('Version not found')
    )
      throw err;
    const { code } = toCliError(err);
    const list = `eigenpal releases list${address.project ? ` --project ${address.project}` : ''}`;
    // `@live`: without a version, a name in a project folder means its local source.
    const live = `${address.project ? `${address.project}/` : ''}${address.automation}@live`;
    throw new CliError(
      code,
      `${address.automation} has no version ${address.version}${address.project ? ` in project ${address.project}` : ''}.`,
      {
        hint: `See the releases with \`${list}\`, or run what is live: \`eigenpal run ${live}\`.`,
        next: [list],
        cause: err,
      }
    );
  }
}

async function postRun(
  client: ApiClient,
  address: RunAddress,
  input: { input: Record<string, unknown>; files: string[] },
  tags: string[]
): Promise<Obj> {
  let parsedTags: string[] | undefined;
  if (tags.length) {
    const result = ExecutionTagsSchema.safeParse(tags);
    if (!result.success)
      throw new CliError(
        'invalid_value',
        `--tag: ${result.error.issues[0]?.message ?? 'invalid'}`,
        {
          hint: 'Tags are short words: letters, digits, dashes, dots and colons.',
        }
      );
    parsedTags = result.data;
  }
  const runPath = '/v1/runs';
  // A `$file` below the top of the input (a receipt per claim line) goes up first, as a `$fileId`.
  input = {
    ...input,
    input: (await replaceNestedFiles(input.input, async (filePath) => {
      const uploaded = await uploadReusableFile(client, {
        filePath,
        filename: basename(filePath),
        mimeType: guessMimeType(basename(filePath)) || 'application/octet-stream',
        purpose: 'run_input',
        idempotencyKey: newIdempotencyKey(),
      });
      return { $fileId: uploaded.id };
    })) as Record<string, unknown>,
  };
  if (input.files.length) {
    const prepared = await buildPreparedRunRequest(client, {
      address,
      input: input.input,
      inputFile: input.files,
      tags: parsedTags,
    });
    if (prepared.hasMultipartFiles)
      return (await client.postFormData(runPath, prepared.form)) as Obj;
    const body = JSON.parse(String(prepared.form.get('input') ?? '{}')) as Obj;
    return (await client.post(runPath, {
      ...runStartBody(address, body),
      tags: parsedTags,
    })) as Obj;
  }
  return (await client.post(runPath, {
    ...runStartBody(address, input.input),
    tags: parsedTags,
  })) as Obj;
}

/** Final, or a person must act: both end a wait (CLI_SPEC 15.7). */
export function runSettled(run: Obj): boolean {
  const state = runState(run);
  return FINAL_STATES.has(state) || state === 'waiting';
}

/**
 * Whether a waiting run needs a person: a review step of its own holds it, or one of a run it waits for
 * (an agent or a workflow it started, read up to three levels down). A run that waits only for runs it
 * started, a timer or a retry goes on by itself, so a wait keeps following it. When the record cannot say
 * what holds it, it counts as needing a person, as before.
 */
export async function waitsForPerson(client: ApiClient, run: Obj, depth = 0): Promise<boolean> {
  const info = runWaitInfo(run);
  if (info.reviewTaskId || info.waits === undefined || info.waits.length === 0) return true;
  if (info.waits.some((wait) => wait.kind === 'review')) return true;
  if (depth >= 3) return false;
  for (const id of waitedRunIds(info).slice(0, 5)) {
    const child = await getRun(client, id).catch(() => null);
    if (child && runState(child) === 'waiting' && (await waitsForPerson(client, child, depth + 1)))
      return true;
  }
  return false;
}

/** Final, or waiting for a person: what `--wait` follows a run until. */
export async function runFollowedEnough(client: ApiClient, run: Obj): Promise<boolean> {
  const state = runState(run);
  if (FINAL_STATES.has(state)) return true;
  return state === 'waiting' && waitsForPerson(client, run);
}

export async function getRun(client: ApiClient, id: string, expand = 'steps,input'): Promise<Obj> {
  try {
    return (await client.get(`/v1/runs/${encodeURIComponent(id)}`, { expand })) as Obj;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      throw new CliError('not_found', `No run ${id} here.`, {
        hint: 'See the runs with `eigenpal runs list`.',
        next: ['eigenpal runs list'],
      });
    throw err;
  }
}

/**
 * Follow a run until it is final or waiting for a person (its own review, or one of a run it started), at most
 * `timeoutMs`. Live events go to stderr for a person, or as JSON lines on
 * stdout with `jsonl`. A failure to follow is `outcome_unknown` (exit 3).
 */
export async function followRun(
  client: ApiClient,
  id: string,
  options: {
    timeoutMs: number;
    jsonl?: boolean;
    intervalMs?: number;
    sleep?: (ms: number) => Promise<void>;
  }
): Promise<{ run: Obj; timedOut: boolean }> {
  const tail =
    options.jsonl || !isJson()
      ? createRunEventTail(client, id, {
          jsonl: options.jsonl,
          write: options.jsonl
            ? (text) => {
                for (const lineText of text.split('\n').filter(Boolean))
                  emitLine(JSON.parse(lineText));
              }
            : (text) => {
                process.stderr.write(text);
              },
        })
      : undefined;
  try {
    let settled = false;
    const { value, timedOut } = await waitFor<Obj>({
      poll: async () => {
        const run = await getRun(client, id);
        settled = await runFollowedEnough(client, run);
        await tail?.poll(settled);
        return run;
      },
      done: () => settled,
      timeoutMs: options.timeoutMs,
      intervalMs: options.intervalMs ?? 2000,
      sleep: options.sleep,
      describe: (run, ms) => `${id} ${waitLine(run)} ${Math.round(ms / 1000)}s`,
    });
    return { run: value, timedOut };
  } catch (err) {
    if (err instanceof CliError && err.code === 'not_found') throw err;
    throw new CliError(
      'outcome_unknown',
      `Run ${id} started, but following it failed: ${err instanceof Error ? err.message : String(err)}`,
      { next: [`eigenpal runs get ${id} --wait`], data: { run: { id } }, cause: err }
    );
  }
}

/** The TTY wait line of a run: what it is doing now (queued for a worker or a sandbox, starting, running). */
export function waitLine(run: Obj): string {
  const state = runState(run);
  return waitingFor(state, runWaitInfo(run)) ?? state;
}

export function startedId(body: Obj): string {
  const id = typeof body.id === 'string' ? body.id : '';
  if (!id)
    throw new CliError('server_error', 'The server started the run but did not say its id.', {
      hint: 'See the newest runs with `eigenpal runs list --limit 5`.',
    });
  return id;
}

/** Print the run (one document, or the last JSON line), exit 1 when it failed, 3 on a timeout. */
export function finish(
  record: Record<string, unknown>,
  options: { jsonl: boolean; timedOut: boolean; next?: string[] }
): void {
  const next = options.next ?? runNext(record);
  if (record.status === 'failed' || record.status === 'cancelled') setExitCode(1);
  // Stopped for a person is exit 0 (the run did what it should), not a finished run: say so beside
  // the JSON, so a script reading only the exit code is not the only one told (dogfood R9 B3).
  if (record.status === 'waiting' && !options.timedOut && !options.next)
    pipedNowLine(
      `run ${String(record.id)} is not finished (exit 0, status waiting): it waits for ${String(record.waitingFor ?? 'a person')}, and carries on once that is done. Next: ${next.join(', then ')}`
    );
  if (options.jsonl) {
    if (options.timedOut) setExitCode(3);
    emitLine(withWarnings(next.length ? { ...record, next } : record));
    return;
  }
  emitStarted(record, { next, timedOut: options.timedOut, human: renderRun });
}
