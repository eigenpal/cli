import {
  NEW_PROJECT_FIRST_RELEASE_VERSION as FIRST_RELEASE_VERSION,
  hiddenItemsText,
} from '@eigenpal/types';
import {
  CliError,
  confirm,
  defineCommand,
  DRY_RUN,
  emitChange,
  emitStarted,
  NO_WAIT,
  readValue,
  resolveContext,
  TIMEOUT,
  timeoutOf,
  waitFor,
  warning,
  withNulls,
  type HandlerContext,
} from '../../kernel';
import { buildFailureHint } from '../../lib/build-failure';
import { sayBuildWarnings } from '../../lib/build-warnings';
import { isServerUnavailable, type ApiClient } from '../../lib/client';
import { git, gitText, shownPaths } from '../../lib/git';
import {
  automationState,
  discoverAtRef,
  localBaselineRef,
  publicKind,
  removedAutomations,
} from '../../lib/local-automations';
import { discoverRepo } from '../../lib/repo';
import { localGitState } from './lib/git-state';
import { compareServerBranch } from './lib/server-branch';
import {
  BUMPS,
  clock,
  exactVersion,
  getJson,
  getOperation,
  nextCommand,
  operationError,
  operationOpen,
  operationStep,
  planOf,
  postStep,
  projectPath,
  projectStatus,
  releasesUrl,
  serverCode,
  short,
  WaitLog,
  withAdvice,
  type ProjectOperation,
  type ProjectRelease,
  type ReleaseAnswer,
} from './lib/shared';

/** Between calls while the build is not live, when the server names no Retry-After. */
const DEFAULT_RETRY_S = 5;

/** The first uncommitted files, so a refusal says what to commit. */
function changedFiles(files: string[]): string {
  const shown = shownPaths(files.slice(0, 3)).join(', ');
  return `${shown}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
}

export const release = defineCommand({
  path: 'release',
  sdk: {
    op: 'projects.releases.create',
    custom: true,
    also: [
      'projects.status',
      'projects.operations.get',
      'projects.releases.list',
      'projects.releases.get',
    ],
  },
  lane: 'L',
  group: 'project',
  summary:
    'Release this branch: it is built, merged only when the build passes (it never waits for evals), goes live and is tagged; on GitHub and GitLab its evals then score the live build.',
  description:
    'The one way to ship a change: edit on a branch, `eigenpal check`, commit, `git push -u origin <branch>`, then `eigenpal release patch` on that branch (never push to the tracked branch yourself). On GitHub and GitLab it opens (or reuses) the request into the tracked branch, builds the branch head first (compile, type check and the `eigenpal check` rules, as `eigenpal check` runs them; a head built already is not built again) and merges it only when that build passed and the branch rules let you; a head that does not build is never merged: it stops with build_failed (exit 1), the first error with its file and line, the request left open and what is live unchanged. Then it waits until the build is live and tags the commit that landed it on the tracked branch (a merge commit where the repository allows one, so the branch shares its history and the next change can go on from it; where the repository allows only squash merges, a squash commit, and the next change starts from the tracked branch). It does not wait for evals: the build goes live before any eval scores it, and on GitHub and GitLab the evals of the release then score the live build. To see scores first, run `eigenpal eval <automation>@<branch>` before releasing. The project check EigenPal / <project> (its evals) is shown in the plan and the result (`check`: status, summary, commit, url) but never waited for, so a pending or failed check does not hold the release. Piped, stdout stays empty while it waits (stderr gets a `waiting: ...` line after 10s, then every 30s) and the final document lists what happened in `waited` (building the head, the build passed, merging, waiting until it is live). When the Git host is still preparing the request (status merging, waiting host; also while it lists the request at an older head than the branch, `request.head`), or runs a pipeline it requires before a merge (waiting pipeline), the server keeps trying. The server works on the release on its own once asked (a release operation): --no-wait, a timeout or Ctrl+C leaves it running, and the same command again follows the same release. When the branch rules leave merging to a person it stops with approval_required, the request URL and the rule or the reason the Git host gave (the plan warns of it up front): once a person merged it (that merge is the approval, whatever the check says), the server numbers it on its own, and the same command run again follows it at once. A commit that was released already answers that release (changed false) instead of numbering it twice. Then `eigenpal promote --to <environment>` from this environment ships the release on (no sign-in to the other environment; merging the promotion request there is its approval). When the tracked branch moved since the branch left it, release merges it into the branch first (as Update in Studio), says so in `waited`, then lands the new head; only a real conflict stops (conflict, exit 6, with the files and the commands to merge by hand). On the tracked branch itself it numbers what is live. The size is required, for the plan (--dry-run) too: patch for a fix, minor for a new capability, major for a breaking change, or the exact X.Y.Z; without one it exits 2 (missing_argument) and next holds the command with each size. The plan counts aheadOfTracked and behindTracked: the commits of the branch the tracked branch lacks, and the commits of the tracked branch (in any folder) the branch lacks, which release merges in itself. They differ from the behindLive of `eigenpal status`, which counts against the commit live in this environment. A dry run with uncommitted changes in the project folder still shows the plan, and plan.blockedBy says the release itself would be refused. Merged through a request, `commit` is the commit on the tracked branch (live and tagged): a squash commit that holds the files of request.head, or a merge commit that holds request.head itself; note says which. What the released build warned about is in warnings (code build_warning). When the tracked branch moved and changed the same files as the branch, the plan says so (warning release_conflicts, blockedBy conflict) before anything merges.',
  usage: '<patch|minor|major|X.Y.Z>',
  args: [
    {
      name: 'version',
      // Required, but checked by the command so the error lists the sizes with the caller's flags.
      summary:
        'Required: patch (a fix), minor (a new capability), major (a breaking change) or X.Y.Z',
    },
  ],
  flags: [
    {
      name: 'notes',
      type: 'string',
      value: '<text|@file|->',
      summary: 'Release notes: the text, @file to read a file, or - for stdin',
    },
    {
      name: 'ref',
      type: 'string',
      value: '<commit>',
      summary: 'Number a commit that is or was live here, instead of this branch',
    },
    DRY_RUN,
    NO_WAIT,
    TIMEOUT,
  ],
  examples: [
    'eigenpal release patch --dry-run',
    'eigenpal release patch --yes',
    'eigenpal release minor --notes "Limit raised to 7,500" --yes',
    'eigenpal release 2.0.0 --notes @CHANGES.md --yes',
    'eigenpal release patch --ref 9f8e7d6 --yes',
  ],
  result: [
    'version',
    'project',
    'commit',
    'status',
    'changed',
    'request',
    'check{name,status,summary,commit,url} (shown, never waited for)',
    'note (merged through a request: commit is the squash or merge commit, live and tagged)',
    'url',
    'waited{durationMs,steps[]{atMs,message}}',
    'next[]',
  ],
  exitCodes: {
    0: 'released (or the plan, with --dry-run; with --no-wait: merging or building)',
    1: 'the build failed (the head before the merge: nothing merged, the request left open): eigenpal check',
    2: 'needs --yes without a terminal: read the plan, add --yes',
    3: 'still verifying, merging or building when the timeout ran out (commit names the commit it waits for): run the command in next',
    4: 'not allowed: ask an organization admin',
    6: 'what is live changed after the plan was shown (nothing was released), uncommitted or unpushed work, a merge conflict with the tracked branch, a person must approve and merge the request, or the head or the landed commit was not built and live within 45 minutes (not_live, naming the commit): follow the hint',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal promote', 'eigenpal releases list', 'eigenpal status'],
  handler: runRelease,
});

/** `patch|minor|major|X.Y.Z` (a leading `v` is dropped), or undefined to let the server pick. */
function requestedVersion(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().replace(/^v(?=\d)/, '');
  if ((BUMPS as readonly string[]).includes(v) || exactVersion(v) === v) return v;
  throw new CliError(
    'invalid_value',
    `A release is patch, minor, major or X.Y.Z (three numbers, no leading zeros), not "${value}".`,
    { hint: 'Write `eigenpal release patch`, or name the number: `eigenpal release 1.8.0`.' }
  );
}

function notesOf(ctx: HandlerContext): string | undefined {
  const value = ctx.flags.notes as string | undefined;
  return value === undefined ? undefined : readValue(value).trim() || undefined;
}

/** `--notes` again for `next`; notes read from stdin cannot be repeated. */
function notesTokens(ctx: HandlerContext): string[] {
  const value = ctx.flags.notes;
  return typeof value === 'string' && value !== '-' ? ['--notes', value] : [];
}

/** The tokens of this same command, for `next`: `release patch --notes ... --yes`. */
function again(ctx: HandlerContext, version: string | undefined): string {
  const tokens = ['release'];
  if (version) tokens.push(version);
  if (ctx.flags.ref) tokens.push('--ref', String(ctx.flags.ref));
  tokens.push(...notesTokens(ctx));
  tokens.push('--yes');
  return nextCommand(ctx, tokens);
}

/** This command with a size in front of the caller's own flags, for `next` of a missing size. */
function withSize(ctx: HandlerContext, size: string): string {
  const tokens = ['release', size];
  if (ctx.flags.ref) tokens.push('--ref', String(ctx.flags.ref));
  tokens.push(...notesTokens(ctx));
  if (ctx.flags.dryRun === true) tokens.push('--dry-run');
  if (ctx.global.yes) tokens.push('--yes');
  return nextCommand(ctx, tokens);
}

async function runRelease(ctx: HandlerContext): Promise<void> {
  const requested = requestedVersion(ctx.args.version as string | undefined);
  // One way: the size is named every time, for the plan too, never picked silently.
  if (!requested)
    throw new CliError(
      'missing_argument',
      'Name the size of the release: patch, minor, major or X.Y.Z.',
      {
        hint: 'patch for a fix, minor for a new capability, major for a breaking change, or the exact number (1.8.0). `--dry-run` needs it too: the plan shows the number it makes.',
        next: BUMPS.map((size) => withSize(ctx, size)),
      }
    );
  const notes = notesOf(ctx);
  const ref = (ctx.flags.ref as string | undefined)?.trim() || undefined;
  const resolved = await resolveContext(ctx, { needProject: true });
  const { client, baseUrl } = resolved;
  const project = resolved.project!;
  const slug = project.slug ?? project.ref;
  const path = projectPath(project.ref, '/releases');
  const size = requested;
  const retry = again(ctx, size);

  // Branch form: the branch checked out in this project folder, clean and pushed.
  let blockedBy: { code: string; message: string } | null = null;
  let branch: string | undefined;
  let head: string | null = null;
  if (!ref && resolved.root) {
    const local = localGitState(resolved.root);
    if (local) {
      if (!local.branch)
        throw new CliError('usage', 'HEAD is detached: there is no branch to release.', {
          hint: 'Check out the branch to release, or number a commit that is live here with --ref <commit>.',
        });
      branch = local.branch;
      head = local.head;
      if (local.uncommitted.length) {
        const changes = `The project folder has ${local.uncommitted.length} uncommitted change${local.uncommitted.length === 1 ? '' : 's'} (${changedFiles(local.uncommitted)}); a release holds only what is pushed`;
        // A dry run still shows the plan, and says up front that the release itself would be refused.
        if (ctx.flags.dryRun === true) {
          blockedBy = {
            code: 'uncommitted_changes',
            message: `${changes}, so \`--yes\` would be refused.`,
          };
          warning(
            'release_blocked',
            `${blockedBy.message} Commit them (\`git add\`, \`git commit\`) and \`git push\` first.`
          );
        } else
          throw new CliError('uncommitted_changes', `${changes}.`, {
            hint: 'Commit them (`git add`, `git commit`) and `git push`, then run `eigenpal release` again.',
            next: ['git status', 'git push', retry],
          });
      }
      if (!local.upstream) {
        // A name someone else already pushed is theirs: a fresh one carries this commit's short hash.
        const fresh = `${branch}-${(head ?? '').slice(0, 7) || 'new'}`;
        throw new CliError('unpushed_commits', `The branch ${branch} is not on the server yet.`, {
          hint: `Run \`git push -u origin ${branch}\`, then \`eigenpal release\` again. If git rejects the push because ${branch} already exists on the server with other commits, that branch is someone else's: pick another name (\`git switch -c ${fresh}\`, \`git push -u origin ${fresh}\`) instead of pulling theirs.`,
          next: [`git push -u origin ${branch}`, retry],
        });
      }
      // Both sides have commits the other lacks: the server's branch of that name is not this one.
      if (local.unpushed && local.behind) {
        const fresh = `${branch}-${(head ?? '').slice(0, 7) || 'new'}`;
        throw new CliError(
          'branch_diverged',
          `The branch ${branch} on the server has ${local.behind} commit${local.behind === 1 ? '' : 's'} yours does not have (and yours has ${local.unpushed} it does not): git push cannot update it.`,
          {
            hint: `If ${local.upstream} is someone else's work, pick another name: \`git switch -c ${fresh}\`, \`git push -u origin ${fresh}\`, then \`eigenpal release\` again. If it is yours, rebase on it (\`git pull --rebase\`) and push.`,
            next: [`git switch -c ${fresh}`, `git push -u origin ${fresh}`, retry],
          }
        );
      }
      if (local.unpushed)
        throw new CliError(
          'unpushed_commits',
          `The branch ${branch} has ${local.unpushed} commit${local.unpushed === 1 ? '' : 's'} that ${local.unpushed === 1 ? 'is' : 'are'} not on the server.`,
          {
            // A release merges the tracked branch into the branch on the server: a commit made
            // after it is refused by `git push` until that merge is pulled in.
            hint: 'Run `git push`, then `eigenpal release` again. When Git refuses the push because the branch moved on the server (an earlier release merged the tracked branch into it), run `git pull --no-rebase` first.',
            next: ['git push', retry],
          }
        );
    }
  }

  const body = {
    ...(requested ? { version: requested } : {}),
    ...(ref ? { ref } : {}),
    ...(branch ? { branch } : {}),
    ...(notes ? { notes } : {}),
  };
  const refuse = (err: unknown): never => {
    throw releaseRefusal(err, ctx, retry);
  };

  const planned = (
    await postStep<ReleaseAnswer>(client, path, { ...body, dryRun: true }).catch(refuse)
  ).body;
  // The server answers `branch` only when it lands one; on the tracked branch it numbers what is live.
  const fromBranch =
    branch && planned.branch && branch !== planned.branch.trackedBranch ? branch : null;
  const tracked =
    planned.branch?.trackedBranch ??
    planned.trackedBranch ??
    (branch && !fromBranch ? branch : null);
  if (!fromBranch && branch && head && planned.commit && planned.commit !== head) {
    // Newer examples than what is live, pushed or saved in Studio, which the release would build first.
    if (planned.steps?.includes('build') && planned.live)
      throw new CliError(
        'behind_live',
        `Your ${branch} is at ${short(head)}. The server's has newer examples (${short(planned.commit)}), which a release builds and puts live first.`,
        {
          hint: `Run \`git pull\` first to release them too; or number what is live with \`--ref ${short(planned.live.commit)}\`.`,
          next: ['git pull', retry],
        }
      );
    // After a release from another branch the local tracked branch still lacks the merged commit: waiting
    // never helps, `git pull` does. A push that is still building holds what is live in its history
    // (a shallow clone, as in CI, cannot tell).
    const root = resolved.root ?? process.cwd();
    const holdsLive = git(root, ['merge-base', '--is-ancestor', planned.commit, head]).ok;
    if (!holdsLive && gitText(root, ['rev-parse', '--is-shallow-repository']) !== 'true')
      throw new CliError(
        'behind_live',
        `Your ${branch} is at ${short(head)} and does not have the commit that is live, ${short(planned.commit)}.`,
        {
          hint: `Run \`git pull\` first. To ship a change, edit on a new branch (\`git switch -c <branch>\`), push it and release it from there; or number what is live with \`--ref ${short(planned.commit)}\`.`,
          next: ['git pull', retry],
        }
      );
    // A failed or refused build never goes live: say why instead of asking to wait for it.
    const latest = (
      await projectStatus(client, project.ref, { environments: false }).catch(() => null)
    )?.live;
    const build = (latest?.headCommit ?? latest?.build?.commitSha) === head ? latest?.build : null;
    const problem = latest?.problem ?? null;
    if (build?.status === 'failed')
      throw releaseRefusal(
        new CliError(
          'build_failed',
          // Someone who may not see the whole project gets a text that names no build.
          problem?.includes(build.commitSha.slice(0, 7))
            ? problem
            : `The build of ${short(build.commitSha)} (${branch}) failed${build.error ? `: ${build.error}` : '.'}`,
          {
            hint: buildFailureHint(build.failureCause, ''),
            data: {
              build: { id: build.id, status: build.status, failureCause: build.failureCause },
            },
          }
        ),
        ctx,
        retry
      );
    // Built, but the server refuses it (an email address another project uses, for example).
    if (build?.status === 'succeeded' && problem?.startsWith('This build cannot go live'))
      throw new CliError('not_live', problem, {
        hint: `Fix what the message says and push again; waiting does not help. Or number what is live with \`--ref ${short(planned.commit)}\`.`,
        next: [nextCommand(ctx, ['status']), retry],
      });
    // Held by a rollback: a push would put live again what it took off, so say how to undo it instead.
    // A newer push's own build goes live by itself: the rollback stays on record until then.
    if (
      build?.status === 'succeeded' &&
      !problem &&
      latest?.rolledBack &&
      build.commitSha === planned.commit
    )
      throw new CliError(
        'not_live',
        `A rollback holds ${short(planned.commit)} live, so ${branch} at ${short(head)} does not go live.`,
        {
          hint: `To undo the rollback, run \`eigenpal rollback\`, then release again. To keep it, number what is live with \`--ref ${short(planned.commit)}\`. A new push goes live with everything on ${branch}, so fix or revert there what must stay out.`,
          next: [nextCommand(ctx, ['status']), retry],
        }
      );
    // A commit that changes nothing to build: no build is on its way.
    if (build?.status === 'succeeded' && !problem && build.commitSha === planned.commit)
      throw new CliError(
        'not_live',
        `${branch} is at ${short(head)}, but what is live is ${short(planned.commit)}, and no newer build is on its way.`,
        {
          hint: `Waiting does not help. Number what is live with \`--ref ${short(planned.commit)}\`, or push a change to an automation to build again.`,
          next: [nextCommand(ctx, ['status']), retry],
        }
      );
    throw new CliError(
      'not_live',
      `${branch} is at ${short(head)}, but what is live is ${short(planned.commit)}: the build of ${short(head)} is not live yet.${build && problem ? ` ${problem}` : ''}`,
      {
        hint: `${problem?.includes('project admin') ? 'Ask a project admin why it is not live: waiting may not help' : 'Wait until it is live (`eigenpal status`), then release again'}; or number what is live with \`--ref ${short(planned.commit)}\`.`,
        next: [nextCommand(ctx, ['status']), retry],
      }
    );
  }
  const version = planned.version ?? requested ?? null;
  // A size names the step from the release before; the first release has none, so it is 0.1.0 whatever
  // the size (a size never reaches 0.1.0 after it). Said in the plan, so `version 0.1.0` next to
  // `size minor` does not read as a conflict.
  const firstRelease =
    version === FIRST_RELEASE_VERSION && (BUMPS as readonly string[]).includes(size);
  const shown = firstRelease
    ? `${FIRST_RELEASE_VERSION} (the first release is ${FIRST_RELEASE_VERSION} whatever the size)`
    : (exactVersion(version) ?? `next ${size}`);
  // The commit was numbered already (a person merged the request, or the server numbered it):
  // that release is the answer, no second number is made.
  const already = planned.changed === false;
  // The release lands the branch as it is on the server, which can have moved since this clone last
  // fetched: never land commits the person does not have. What landed already is only numbered or
  // answered, so there it matters only that it holds what is checked out here.
  const landed =
    already || (!!planned.steps && !planned.steps.some((s) => s === 'merge' || s === 'approval'));
  const moved =
    fromBranch && tracked && head && planned.branch && resolved.root
      ? serverBranchMoved(resolved.root, {
          branch: fromBranch,
          head,
          serverHead: planned.branch.head,
          tracked,
          landed,
          retry,
        })
      : null;
  if (moved) {
    if (ctx.flags.dryRun !== true) throw moved;
    warning('release_blocked', `${moved.message} ${moved.hint}`);
    if (!blockedBy) blockedBy = { code: moved.code, message: moved.message };
  }
  // The tracked branch moved and the release merges it into the branch first: a merge Git cannot
  // make stops the release (conflict, exit 6). Predicted here from this clone, before anything merges
  // (dogfood R7 #3: a squash-merged first commit left the branch and main without shared history).
  const conflict =
    fromBranch &&
    tracked &&
    resolved.root &&
    !already &&
    !moved &&
    (planned.branch?.behind ?? 0) > 0
      ? predictConflict(resolved.root, tracked)
      : null;
  if (conflict) {
    const steps = [`git pull --no-rebase origin ${tracked}`, 'git push'];
    const message = `${tracked} moved and does not merge cleanly into ${fromBranch}${conflict.files.length ? `: both changed ${someFiles(conflict.files)}` : conflict.unrelated ? ': they share no history' : ''}. The release would stop with a conflict. Merge it now and keep your side where they differ: ${steps.map((c) => `\`${c}\``).join(', then ')}, then release.`;
    warning('release_conflicts', message);
    if (!blockedBy) blockedBy = { code: 'conflict', message };
  }
  // A real call would stop at approval: say so in the plan, with the rule that refuses the merge.
  if (!blockedBy && planned.steps?.includes('approval')) {
    blockedBy = {
      code: 'approval_required',
      message: `EigenPal may not merge ${fromBranch ?? 'the branch'} into ${tracked ?? 'the tracked branch'}${planned.approvalReason ? `: ${planned.approvalReason}` : ''}, so a person must approve and merge the request before it is released.`,
    };
    warning('release_needs_approval', blockedBy.message);
  }
  // What the release holds. The server reads it from the build of the branch head; before that build
  // is done, this clone's source says it (each against the tracked branch as fetched here).
  // Also when the server leaves out what this person cannot open: a short list is no reason to warn.
  // Not when it numbers another commit, such as a newer push: this clone does not say what that holds.
  const otherCommit =
    fromBranch && planned.commit && planned.commit !== head ? planned.commit : null;
  const source = fromBranch && !otherCommit ? resolved.root : undefined;
  const fromSource =
    (planned.automations == null || planned.automationsHidden) && source
      ? await sourceAutomations(source)
      : null;
  // Gone from the tracked branch already but still live: only the server knows it, so its list adds those.
  const goneBefore = (planned.automations ?? []).filter(
    (item) =>
      item.removed && !fromSource?.some((own) => own.kind === item.kind && own.name === item.name)
  );
  const automations = fromSource ? [...fromSource, ...goneBefore] : planned.automations;
  // A project may hold verification queues alone: nothing runs, but its build is not empty.
  const local =
    planned.queues == null && source ? await discoverRepo(source).catch(() => null) : null;
  const namedQueues = planned.queues ?? local?.queues.map((queue) => queue.name);
  // The server names queues only when the build has some. None named is none, unless it holds one this
  // person cannot open or its contents are not known.
  const queuesKnown =
    (namedQueues || planned.automations != null) &&
    !planned.hidden?.some((item) => item.kind === 'queue' && item.count > (item.removed ?? 0));
  const queues = namedQueues?.length ? namedQueues : queuesKnown ? [] : null;
  const queueChanges =
    planned.queueChanges ??
    (local && source ? await sourceQueueChanges(source, local.queues) : undefined);
  const offline = (automations ?? []).filter((a) => a.removed).map((a) => a.name);
  const held = (automations ?? []).filter((a) => !a.removed);
  // An empty build never retires everything that is live: the server refuses to put it live and
  // keeps the previous build, so such a release merges and then waits for a build that never goes live.
  // What this clone's source names is not hidden. Something it does not name can still go offline.
  const hidden = planned.hidden?.flatMap((item) => {
    if (!fromSource || item.kind === 'queue') return [item];
    const named = fromSource.filter(
      (own) =>
        own.removed &&
        own.kind === item.kind &&
        !planned.automations?.some((seen) => seen.kind === own.kind && seen.name === own.name)
    ).length;
    const removed = (item.removed ?? 0) - named;
    return removed > 0 ? [{ ...item, count: removed, removed }] : [];
  });
  const partial =
    planned.automationsHidden && (!fromSource || hidden?.some((item) => item.kind !== 'queue'));
  const hiddenHeld = (hidden ?? []).filter((item) => item.count > (item.removed ?? 0));
  const hiddenRuns = hiddenHeld.some((item) => item.kind !== 'queue');
  const othersLive =
    (hidden ?? []).some((item) => item.removed) ||
    (queueChanges ?? []).some((queue) => queue.change === 'deleted');
  if (hidden?.length)
    warning(
      'release_covers_hidden_items',
      `This release also covers ${hiddenItemsText(hidden)} that the plan does not name: you cannot open them, or they are new in this release. A project admin can see which.`
    );
  if (
    (automations || hidden?.length) &&
    (!partial || hidden) &&
    !held.length &&
    fromBranch &&
    !already &&
    !queues?.length &&
    !hiddenHeld.length
  )
    warning(
      'release_holds_no_automations',
      offline.length || othersLive
        ? `${fromBranch} holds nothing that runs. EigenPal does not put a build with none live while ${offline.length ? listNames(offline) : 'others'} ${offline.length === 1 ? 'is' : 'are'} live, so the release would merge it and then wait for a build that never goes live (the live build stays). Keep at least one automation before you release.`
        : `${fromBranch} holds no automation and no verification queue: once it is live nothing runs. Add one (or keep the starter) before you release.`
    );
  else if (offline.length && fromBranch && !already)
    warning(
      'release_takes_offline',
      `This release takes ${listNames(offline)} offline: ${offline.length === 1 ? 'it is' : 'they are'} live now but not in ${fromBranch}. Runs, API calls, email routes and workflows that use ${offline.length === 1 ? 'it' : 'them'} stop working.`
    );
  const mergeLater = fromBranch && !planned.commit;
  /** Only its examples are newer than what is live: the server builds it before it numbers it. */
  const buildsFirst = !fromBranch && !!planned.steps?.includes('build');
  // `--ref` with another commit live: said, since the release offers that commit to version ranges.
  const notLive =
    ref && !buildsFirst && planned.live && planned.commit && planned.live.commit !== planned.commit
      ? `, which is not live (${short(planned.live.commit)} is)`
      : '';
  const plan = planOf(
    already
      ? `${slug} ${shown} is released already: it numbers ${short(planned.commit)}. Nothing new is numbered`
      : fromBranch
        ? `Release ${slug} ${shown} from ${fromBranch} onto ${tracked}${!planned.commit && planned.branch?.head ? ` (lands ${short(planned.branch.head)} on ${tracked} with a merge commit, or a squash commit where the repository allows only that; the tag goes on it)` : ''}. ${mergesFirst(fromBranch, (otherCommit && !automations) || (hiddenRuns && !held.length) ? null : held)}`
        : `Release ${slug} ${shown}: ${buildsFirst ? `build ${short(planned.commit)} (the newest commit${tracked ? ` of ${tracked}` : ''}, which has newer examples than what is live) and number it once it is live` : `number ${ref ? `commit ${short(ref)}${notLive}` : 'what is live'}`}`,
    {
      project: slug,
      version,
      size: (BUMPS as readonly string[]).includes(size) ? size : null,
      sizeReason: firstRelease
        ? `named on the command line; the first release is ${FIRST_RELEASE_VERSION} whatever the size, and the size counts from the next release on (${size} after ${FIRST_RELEASE_VERSION} is ${size === 'major' ? '1.0.0, the usual number for the first version in production' : size === 'minor' ? '0.2.0' : '0.1.1'})`
        : 'named on the command line',
      tag: planned.tag,
      commit: planned.commit,
      buildId: planned.buildId,
      branch: fromBranch,
      // The branch commit the release lands; `commit` is the commit tagged, known once it landed.
      head: fromBranch ? (planned.branch?.head ?? head) : null,
      trackedBranch: tracked,
      // Against the tracked branch, not against what is live (`status` counts behindLive).
      aheadOfTracked: planned.branch?.ahead,
      behindTracked: planned.branch?.behind,
      steps: planned.steps ?? ['tag'],
      request: planned.request,
      // The request's check as it stands: shown, it does not hold the release.
      check: planned.check ?? null,
      notes,
      // Each marked `changed` against the newest release, and `removed` when it is live now and the
      // release takes it out; from this clone's source while the branch head is not built yet.
      automations: automations ?? null,
      // Workflows this person cannot open are left out, and no clone says which.
      ...(partial ? { automationsHidden: true } : {}),
      // The verification queues of this clone's source; null where there is none to read.
      queues,
      ...(queueChanges?.length ? { queueChanges } : {}),
      ...(hidden?.length ? { hidden } : {}),
      automationsFrom: fromSource ? 'source' : planned.automations ? 'build' : null,
      // Why a field is still null: a person reads these words instead of a bare "-".
      pending: present({
        commit: mergeLater
          ? `the commit that lands ${short(planned.branch?.head ?? head)} on ${tracked ?? 'the tracked branch'} (a merge commit, or a squash commit where the repository allows only that), made when the release merges`
          : null,
        request:
          !planned.request && planned.steps?.includes('request')
            ? `the release opens one from ${fromBranch} into ${tracked ?? 'the tracked branch'}`
            : null,
        check:
          !planned.check && planned.steps?.includes('request')
            ? 'shown once the request is open; it never holds the release'
            : null,
        buildId:
          !planned.buildId && (mergeLater || buildsFirst || otherCommit)
            ? 'the build of that commit'
            : null,
        automations:
          !automations && fromBranch && !partial
            ? `known once ${short(otherCommit ?? head)} is built`
            : null,
      }),
      // What would refuse the release itself (a dry run only): fix it first.
      blockedBy,
      next:
        blockedBy?.code === 'uncommitted_changes'
          ? ['git status', 'git push', retry]
          : blockedBy?.code === 'conflict' && tracked
            ? [`git pull --no-rebase origin ${tracked}`, 'git push', retry]
            : moved && blockedBy?.code === moved.code
              ? moved.next
              : [retry],
    },
    [
      'automations',
      'automationsFrom',
      'queues',
      'tag',
      'commit',
      'buildId',
      'size',
      'head',
      'trackedBranch',
      'aheadOfTracked',
      'behindTracked',
      'request',
      'check',
      'notes',
    ]
  );
  if (!(await confirm(ctx, plan, { next: [retry] }))) return;

  // The number the plan showed, whatever was released in between (a later
  // call answers tag_exists instead of silently taking the next number).
  const exact = exactVersion(planned.version);
  const { branch: _branch, ...withoutBranch } = body;
  const realBody = fromBranch
    ? {
        ...body,
        ...(exact ? { version: exact } : {}),
        // The commit the plan showed: a push since then is refused, never released with it.
        ...(planned.branch?.head ? { head: planned.branch.head } : {}),
      }
    : // The commit the plan numbered, whatever went live in between.
      {
        ...withoutBranch,
        ...(exact ? { version: exact } : {}),
        ...(planned.commit ? { ref: planned.commit } : {}),
        // Only while what the plan saw is still live. An older server refuses the field and sends no `live`.
        ...(planned.live
          ? {
              planned: {
                live: planned.live.buildId,
                ...(planned.steps?.includes('build') ? { builds: true } : {}),
              },
            }
          : {}),
      };
  const wait = ctx.flags.wait !== false;
  const log = new WaitLog();
  // One POST stores the release operation; the server advances it on its own, this only polls it.
  // A 502/503/504 or a lost connection does not say whether the server stored it: read it back.
  const started = await postRelease(client, path, realBody).catch(async (err: unknown) => {
    if (!isServerUnavailable(err)) return refuse(err);
    log.note(
      'The server did not answer the release request, so it may or may not have started. Reading back what it did...'
    );
    const { value } = await waitFor<ProjectOperation<ReleaseAnswer>>({
      poll: () =>
        readBack(
          client,
          project.ref,
          path,
          realBody,
          exact,
          already ? (planned.commit ?? null) : null
        ),
      done: () => true,
      timeoutMs: timeoutOf(ctx),
      intervalMs: DEFAULT_RETRY_S * 1000,
      sleep: clock.sleep,
      now: clock.now,
    }).catch(refuse);
    return value;
  });
  // The host lists the request at another head than the branch: it has not processed the last push yet.
  const lagging = (a: ReleaseAnswer) =>
    a.request?.head && a.branch?.head && a.request.head !== a.branch.head
      ? ` (the Git host still lists ${a.request.number !== undefined ? `#${a.request.number}` : 'the request'} at ${short(a.request.head)}, the branch is at ${short(a.branch.head)})`
      : '';
  /** The commit a running step names (verifying: the head it builds; building: the landed commit). */
  const stepCommit = (op: ProjectOperation<ReleaseAnswer>) =>
    (op.result as { commit?: string } | null)?.commit ?? null;
  const stepNote = (op: ProjectOperation<ReleaseAnswer>) => {
    const step = operationStep(op);
    if (step.name === 'verifying')
      return `Building ${short(stepCommit(op) ?? head)} (${fromBranch ?? 'the branch'}) before it merges: compile, type check and the \`eigenpal check\` rules...`;
    if (step.name === 'merging')
      return step.detail === 'update'
        ? `${tracked ?? 'The tracked branch'} moved: merging it into ${fromBranch ?? 'the branch'} first. Run \`git pull --no-rebase\` before your next change (it merges the server's commit into yours, also when you committed meanwhile).`
        : step.detail === 'pipeline'
          ? `Opened ${step.url ?? 'the request'}; the Git host merges it only after ${awaitedChecks(step.url)} succeeded. Waiting for that...`
          : `Opened ${step.url ?? 'the request'}; the Git host is still preparing it to merge...`;
    if (step.name === 'building')
      return fromBranch
        ? `Merged ${fromBranch} onto ${tracked ?? 'the tracked branch'}; waiting until it is live...`
        : `Building the newest commit of ${tracked ?? 'the tracked branch'}, which has newer examples than what is live...`;
    return null;
  };
  let announced: string | null = null;
  const announce = (op: ProjectOperation<ReleaseAnswer>) => {
    const step = operationStep(op);
    // A pipeline the host waits for is news of its own.
    const key = step.detail === 'pipeline' ? 'pipeline' : step.name;
    // The gate's build passed: it merges now (a failed one ends the operation instead).
    if (wait && announced === 'verifying' && key !== 'verifying' && op.state !== 'failed')
      log.note(
        `Build passed: merging ${fromBranch ?? 'the branch'} into ${tracked ?? 'the tracked branch'}.`
      );
    const note = stepNote(op);
    if (wait && note && key !== announced) log.note(note);
    announced = key;
  };
  announce(started);
  let first: ProjectOperation<ReleaseAnswer> | null = started;
  const { value: op, timedOut } = await waitFor<ProjectOperation<ReleaseAnswer>>({
    poll: async () => {
      if (first) {
        const value = first;
        first = null;
        return value;
      }
      const next = await getOperation<ReleaseAnswer>(client, project.ref, started.id);
      announce(next);
      return next;
    },
    done: (o) => !operationOpen(o) || !wait,
    timeoutMs: timeoutOf(ctx),
    intervalMs: DEFAULT_RETRY_S * 1000,
    describe: (o, ms) => {
      const step = operationStep(o);
      const commit = stepCommit(o);
      return step.name === 'verifying'
        ? `building ${short(stepCommit(o) ?? head)} before it merges ${step.detail ?? 'queued'} ${Math.round(ms / 1000)}s`
        : step.name === 'merging'
          ? step.detail === 'update'
            ? `updating the branch with ${tracked ?? 'the tracked branch'} ${Math.round(ms / 1000)}s`
            : `waiting for ${step.detail === 'pipeline' ? awaitedChecks(step.url) : 'the Git host to let the request merge'} ${Math.round(ms / 1000)}s`
          : step.name === 'building'
            ? // Merged already: what it waits for is going live (the build of the merged commit, then applying it).
              `${fromBranch ? 'merged, ' : ''}waiting until ${commit ? short(commit) : 'it'} is live (its build ${step.detail ?? 'queued'}) ${Math.round(ms / 1000)}s`
            : `${o.state} ${Math.round(ms / 1000)}s`;
    },
    sleep: clock.sleep,
    now: clock.now,
  });

  const url = releasesUrl(baseUrl, slug);
  if (op.state === 'failed' && op.error?.code === 'plan_changed')
    throw planChanged(operationError(op), {
      ctx,
      size,
      // The plan as it is now. Without `--ref`: of what is live, whatever this clone is at.
      now: await postStep<ReleaseAnswer>(client, path, { version: size, ref, dryRun: true })
        .then((answer) => answer.body)
        .catch(() => null),
    });
  if (op.state === 'failed' || op.state === 'waiting') throw refuse(operationError(op));
  if (op.state !== 'succeeded' || !op.result) {
    const step = operationStep(op);
    const verifying = step.name === 'verifying';
    const merging = step.name !== 'building' && !verifying;
    // While it builds (the head before the merge, or the landed commit), the server names the
    // commit it waits for (and its build).
    const waitingOn = merging
      ? null
      : ((op.result as { commit?: string; build?: { status?: string } | null } | null) ?? null);
    const building = waitingOn?.commit ?? null;
    emitStarted(
      withNulls(
        {
          status: verifying ? 'verifying' : merging ? 'merging' : 'building',
          operation: op.id,
          version,
          project: slug,
          branch: fromBranch,
          trackedBranch: tracked,
          step: step.name,
          waiting: merging ? (step.detail ?? null) : null,
          commit: building,
          changed: true,
          url: step.url ?? url,
          waited: log.result(),
        },
        ['waiting', 'waited']
      ),
      {
        timedOut,
        next: merging ? [retry, nextCommand(ctx, ['releases', 'list'])] : [retry],
        human: () =>
          verifying
            ? `${timedOut ? 'Still building' : 'Building'}: ${short(building ?? head)} (${fromBranch ?? 'the branch'}) builds before it merges (${waitingOn?.build?.status ? `its build is ${waitingOn.build.status}` : 'its build has not started yet'}), so nothing is on ${tracked ?? 'the tracked branch'} yet. It merges only when the build passes; the server goes on with it for up to 45 minutes, and the same command follows it.\nNext: ${retry}\n`
            : merging
              ? `${timedOut ? 'Still merging' : 'Merging'}: ${
                  step.detail === 'update'
                    ? `${tracked ?? 'the tracked branch'} is being merged into ${fromBranch ?? 'the branch'} first`
                    : step.detail === 'pipeline'
                      ? `the Git host merges ${step.url ?? 'the request'} only after ${awaitedChecks(step.url)} succeeded`
                      : `the Git host is still preparing ${step.url ?? 'the request'} to merge`
                }, so nothing is on ${tracked ?? 'the tracked branch'} yet. The server goes on with it; the same command follows it.\nNext: ${retry}\n`
              : `${timedOut ? 'Still building' : 'Building'}: ${
                  building
                    ? `${short(building)} on ${tracked ?? 'the tracked branch'} is not live yet (${waitingOn?.build?.status ? `its build is ${waitingOn.build.status}` : 'no build of it has started yet'})`
                    : 'the merged commit is not live yet'
                }, so it has no number. The server goes on with it for up to 45 minutes, then stops and says why; the same command follows it (\`eigenpal status\` shows the build).\nNext: ${retry}\n`,
      }
    );
    return;
  }
  const answer = op.result;
  if (answer.updated)
    log.note(
      `${tracked ?? 'The tracked branch'} moved: merged ${answer.updated.commits ?? 'its new'} commit${answer.updated.commits === 1 ? '' : 's'} into ${fromBranch ?? 'the branch'} (${short(answer.updated.commit)}). Run \`git pull --no-rebase\` before your next change (it merges the server's commit into yours, also when you committed meanwhile).`
    );
  if (lagging(answer)) log.note(`The request${lagging(answer)}.`);
  const released = answer.release;
  const releasedVersion = answer.version ?? released?.version ?? null;
  const changed = answer.changed !== false;
  // The environment after this one in the chain: next names it (`promote <version> --to <env>`),
  // and only then; a project with one environment, or released into its last, has nothing to promote.
  const after = await projectStatus(client, project.ref).catch(() => null);
  const buildId = answer.buildId ?? released?.buildId;
  sayBuildWarnings(
    [after?.live?.build, after?.live?.appliedBuild].find((build) => build && build.id === buildId)
  );
  const chain = after?.environments ?? [];
  const here = chain.findIndex((env) => env.current);
  const promoteTo = here >= 0 ? (chain[here + 1]?.name ?? null) : null;
  // Runs only here on a server with later environments: say what promoting it needs first.
  const setUp = after?.setup
    ? `To promote it to ${after.setup.environment.label}, first add environments.${after.setup.environment.name} ({ repo, branch, path }) to eigenpal.config.ts (or promote it in Studio, which asks for the branch and commits it).`
    : null;
  // Merged through a request: the tag and what is live is the commit on the tracked branch (a squash
  // or a merge commit), not the branch head the request showed (T5 Sonnet R8, dogfood R7 #22).
  const liveCommit = answer.commit ?? released?.commit ?? null;
  const requestHead = answer.request?.head ?? null;
  const landedAs =
    liveCommit && requestHead && liveCommit !== requestHead && tracked && resolved.root
      ? howLanded(resolved.root, tracked, requestHead, liveCommit)
      : null;
  const liveNote =
    liveCommit && requestHead && liveCommit !== requestHead && tracked
      ? landedAs === 'squash'
        ? `Live and tagged is ${short(liveCommit)}, the squash commit of your branch head ${short(requestHead)} (request.head) on ${tracked}: it holds the same files, but your branch's commits are not in ${tracked}'s history (the repository allows only squash merges). Start your next change from ${tracked}: \`git switch ${tracked}\`, \`git pull\`, \`git switch -c <new-branch>\`.`
        : landedAs === 'merge'
          ? `Live and tagged is ${short(liveCommit)}, the merge commit on ${tracked}; it holds your branch head ${short(requestHead)} (request.head), so your next change can go on from ${fromBranch ?? 'this branch'}.`
          : `Live and tagged is ${short(liveCommit)}, the commit that landed your branch head ${short(requestHead)} (request.head) on ${tracked}.`
      : null;
  // It merged at once and went live before any eval scored it: say so where it happens (dogfood R7 #11).
  // A live build is scored only when the project is on a Git host whose requests EigenPal checks.
  const provider = after?.project?.provider;
  const evals =
    provider === 'eigenpal'
      ? ', and no evals start by themselves for a project on EigenPal Git'
      : provider
        ? `; they now score the live build (\`eigenpal releases get ${releasedVersion}\` shows them)`
        : '';
  const unscored =
    changed && fromBranch
      ? `It went live without waiting for evals${evals}. Next time, to see scores first, run ${evalCommands(answer.automations ?? null, fromBranch)} before releasing.`
      : null;
  const takenOffline = (answer.automations ?? []).filter((a) => a.removed).map((a) => a.name);
  emitChange(
    withNulls(
      {
        version: releasedVersion,
        tag: answer.tag ?? released?.tag,
        project: slug,
        commit: answer.commit ?? released?.commit,
        buildId,
        status: 'released',
        branch: fromBranch,
        trackedBranch: tracked,
        request: answer.request,
        check: answer.check,
        notes: released?.notes ?? notes,
        ...(answer.queueChanges ? { queueChanges: answer.queueChanges } : {}),
        ...(answer.queues ? { queues: answer.queues } : {}),
        ...(answer.hidden ? { hidden: answer.hidden } : {}),
        automations: answer.automations ?? (answer.automationsHidden ? null : []),
        ...(answer.automationsHidden ? { automationsHidden: true } : {}),
        note: liveNote,
        url,
        waited: log.result(),
      },
      ['tag', 'commit', 'buildId', 'request', 'check', 'notes', 'note', 'waited']
    ),
    {
      changed,
      message: changed
        ? `Released ${slug} ${releasedVersion}: tag ${answer.tag ?? released?.tag} on ${short(answer.commit ?? released?.commit)}.${liveNote ? ` ${liveNote}` : ''}${takenOffline.length ? ` Taken offline: ${listNames(takenOffline)} (live before, not in this release).` : ''}${answer.check ? ` Check ${answer.check.name}: ${answer.check.status} (${answer.check.url ?? answer.request?.url ?? ''}).` : ''}${answer.hidden ? ` It also covers ${hiddenItemsText(answer.hidden)} you cannot open.` : ''}${unscored ? `\n${unscored}` : ''}${setUp ? `\n${setUp}` : ''}`
        : `${slug} ${releasedVersion} was released already: it numbers ${short(answer.commit ?? released?.commit)}.`,
      url,
      // Promote only where an environment follows this one: from the last there is nowhere to go.
      next: [
        ...(promoteTo
          ? [nextCommand(ctx, ['promote', String(releasedVersion), '--to', promoteTo, '--dry-run'])]
          : []),
        nextCommand(ctx, ['releases', 'get', String(releasedVersion)]),
      ],
    }
  );
}

/**
 * The line that says a release builds before it merges and does not wait for evals, with the gate
 * to use instead: an eval of the branch preview before releasing (dogfood R7 #11).
 */
function mergesFirst(branch: string, automations: GateAutomations): string {
  return `It builds the branch head first and merges only when that build passes (compile, type check, the \`eigenpal check\` rules); it does not wait for evals and goes live before any eval scores it${nothingRuns(automations) ? '' : ` (to see scores first, run ${evalCommands(automations, branch)} before releasing)`}`;
}

type GateAutomations = ReadonlyArray<{
  name: string;
  kind?: string;
  changed?: boolean;
  removed?: boolean;
}> | null;

/** How many eval commands a hint names before it says "and N more". */
const GATE_COMMANDS = 3;

/** Known to hold nothing that runs (a project of verification queues): there is nothing to eval. */
function nothingRuns(automations: GateAutomations): boolean {
  return automations !== null && !automations.some((a) => !a.removed);
}

/**
 * The automations the release changes, for the eval commands that score them first: workflows before
 * agents (an agent is mostly reached through the workflow that invokes it; dogfood R8: the hint named
 * the agent `summary-writer`, not the workflow `expense-audit`), each one, not only the first.
 */
function gateNames(automations: GateAutomations): string[] {
  const kept = (automations ?? []).filter((a) => !a.removed);
  const changed = kept.filter((a) => a.changed);
  const pool = changed.length ? changed : kept;
  const rank = (a: { kind?: string }) => (a.kind === 'agent' ? 1 : 0);
  return [...pool].sort((a, b) => rank(a) - rank(b)).map((a) => a.name);
}

/** "`eigenpal eval a@b`, `eigenpal eval c@b` and 2 more" for the hint. */
function evalCommands(automations: GateAutomations, branch: string): string {
  const names = gateNames(automations);
  if (!names.length) return `\`eigenpal eval <name>@${branch}\``;
  const shown = names.slice(0, GATE_COMMANDS).map((name) => `\`eigenpal eval ${name}@${branch}\``);
  const more = names.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

/** Why the branch on the server is not the one checked out here, or null when the release may go on. */
function serverBranchMoved(
  root: string,
  input: {
    branch: string;
    head: string;
    serverHead: string;
    tracked: string;
    landed: boolean;
    retry: string;
  }
): CliError | null {
  const { branch, head, serverHead, landed, retry } = input;
  const server = compareServerBranch(root, input);
  if (server.state === 'same') return null;
  if (landed && (server.state === 'ahead' || server.state === 'unknown')) return null;
  const at = `The branch ${branch} is at ${short(serverHead)} on the server, but at ${short(head)} here`;
  const commits =
    'count' in server && server.count
      ? `${server.count} commit${server.count === 1 ? '' : 's'}`
      : 'commits';
  // The branch is named in each command: one pushed without `-u` has no upstream to pull from.
  const pull = `git pull origin ${branch}`;
  const push = `git push origin ${branch}`;
  if (server.state === 'behind')
    return new CliError(
      'unpushed_commits',
      `${at}: the server lacks ${commits} of yours, so the release would not hold them.`,
      {
        hint: `Somebody moved the branch back, or the Git host has not processed your last push yet. Run \`${push}\`, then \`eigenpal release\` again.`,
        next: [push, retry],
      }
    );
  if (server.state === 'ahead')
    return new CliError(
      'branch_diverged',
      `${at}: the server has ${commits} you do not have, and the release would put them live too.`,
      {
        hint: `Run \`${pull}\`, look at the new commits, then run \`eigenpal release\` again. A release you started before goes on by itself: \`eigenpal status\` shows what is live.`,
        next: [pull, retry],
      }
    );
  if (server.state === 'unknown')
    return new CliError(
      'branch_diverged',
      `${at}, and that commit could not be fetched from origin: the release would put live what you have not seen.`,
      {
        hint: 'Run `git fetch origin` to see why. Origin must be the repository this project is connected to (`eigenpal status` names it). Then run `eigenpal release` again.',
        next: ['git fetch origin', retry],
      }
    );
  return new CliError(
    'branch_diverged',
    `${at}: the release would put live what is on the server, not what you have here.`,
    {
      hint: `Run \`git fetch origin\` and compare the two. If the branch on the server is right, take it over (\`git pull --rebase origin ${branch}\`); if it is somebody else's, push yours under another name (\`git switch -c <name>\`, \`git push -u origin <name>\`). Then run \`eigenpal release\` again.`,
      next: ['git fetch origin', retry],
    }
  );
}

/**
 * Whether merging the tracked branch (as this clone fetches it) into HEAD conflicts, as the release's
 * update would. Null when it merges cleanly or Git cannot tell (a Git older than 2.38, no network).
 */
function predictConflict(
  root: string,
  tracked: string
): { files: string[]; unrelated: boolean } | null {
  const remote = `refs/remotes/origin/${tracked}`;
  if (!git(root, ['fetch', '-q', 'origin', `refs/heads/${tracked}:${remote}`]).ok) return null;
  if (!git(root, ['merge-base', 'HEAD', remote]).ok) return { files: [], unrelated: true };
  const merged = git(root, [
    'merge-tree',
    '--write-tree',
    '--name-only',
    '--no-messages',
    '-z',
    'HEAD',
    remote,
  ]);
  // Exit 1 is a conflict; anything else (0 clean, 128/129 an old Git) says nothing more.
  if (merged.ok || !/^[0-9a-f]{40,64}\0/.test(merged.stdout)) return null;
  const files = merged.stdout.split('\0').slice(1).filter(Boolean);
  return { files: shownPaths([...new Set(files)]), unrelated: false };
}

/**
 * How the release landed `head` on the tracked branch: `merge` when `commit` contains it, `squash` when
 * it does not (one new commit with its files), null when this clone cannot tell (dogfood R7 #22).
 */
function howLanded(
  root: string,
  tracked: string,
  head: string,
  commit: string
): 'merge' | 'squash' | null {
  git(root, ['fetch', '-q', 'origin', `refs/heads/${tracked}:refs/remotes/origin/${tracked}`]);
  if (!gitText(root, ['rev-parse', '--verify', '-q', `${commit}^{commit}`])) return null;
  if (!gitText(root, ['rev-parse', '--verify', '-q', `${head}^{commit}`])) return null;
  return git(root, ['merge-base', '--is-ancestor', head, commit]).ok ? 'merge' : 'squash';
}

/** The entries that have a value. */
function present(record: Record<string, string | null>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter((entry): entry is [string, string] => entry[1] !== null)
  );
}

/** The first 20 files and how many more there are. */
function someFiles(files: string[]): string {
  return files.length > 20
    ? `${files.slice(0, 20).join(', ')} and ${files.length - 20} more`
    : listNames(files);
}

/** `a`, `a and b`, `a, b and c`. */
function listNames(names: string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Before a branch has a build, compare queue folders with the fetched tracked branch. */
async function sourceQueueChanges(root: string, queues: Array<{ name: string; dir: string }>) {
  const ref = localBaselineRef(root);
  const baseline = await discoverAtRef(root, ref).catch(() => null);
  if (!baseline) return undefined;
  const previous = new Map(baseline.queues.map((queue) => [queue.name, queue.dir]));
  const changes: NonNullable<ReleaseAnswer['queueChanges']> = [];
  for (const { name, dir } of queues) {
    if (!previous.has(name)) changes.push({ name, change: 'added' });
    else if (previous.get(name) !== dir || !git(root, ['diff', '--quiet', ref, '--', dir]).ok)
      changes.push({ name, change: 'modified' });
    previous.delete(name);
  }
  for (const name of previous.keys()) changes.push({ name, change: 'deleted' });
  return changes.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What the branch holds, from this clone's source: every workflow and agent, `changed` against the
 * tracked branch as fetched here, then those the tracked branch has and the branch removed. Null when
 * the folder cannot be read.
 */
async function sourceAutomations(root: string): Promise<ReleaseAnswer['automations'] | null> {
  try {
    const repo = { root, ...(await discoverRepo(root)) };
    const { automations } = repo;
    // `new` against the tracked branch reads as added, as the server's plan says it (dogfood R7 #36).
    const held = automations.map((a) => {
      const state = automationState(root, a);
      return {
        name: a.name,
        kind: publicKind(a),
        changed: state !== 'unchanged',
        ...(state === 'new' ? { added: true } : {}),
      };
    });
    const removed = (await removedAutomations(repo)).map((a) => ({
      name: a.name,
      kind: publicKind(a),
      changed: true,
      removed: true,
    }));
    // One that moved to another folder is still there.
    const moved = (a: { name: string; kind: string }) =>
      held.some((own) => own.kind === a.kind && own.name === a.name);
    return [...held, ...removed.filter((a) => !moved(a))];
  } catch {
    return null;
  }
}

/** Ask for the release, or its plan. A server older than this CLI refuses the field `head` and starts nothing. */
async function postRelease<T = ProjectOperation<ReleaseAnswer>>(
  client: ApiClient,
  path: string,
  body: Record<string, unknown>
): Promise<T> {
  const post = async (sent: Record<string, unknown>) =>
    (await postStep<T>(client, path, sent)).body;
  try {
    return await post(body);
  } catch (err) {
    const { head, ...older } = body;
    const said =
      err instanceof CliError && err.status === 400
        ? JSON.stringify([err.message, err.issues])
        : '';
    if (!head || !/unrecognized key[^,]*\bhead\b/i.test(said)) throw err;
    return post(older);
  }
}

/**
 * Somebody rolled back or pushed while the question was open: nothing was released. Says the plan as it
 * is now, with the command that does it: a clone at what was taken off cannot release without `--ref`.
 */
function planChanged(
  err: CliError,
  { ctx, size, now }: { ctx: HandlerContext; size: string; now: ReleaseAnswer | null }
): CliError {
  const status = nextCommand(ctx, ['status']);
  if (!now?.commit) return withAdvice(err, { next: [status] });
  const commit = short(now.commit);
  const releaseOf = (ref: string) =>
    nextCommand(ctx, [...['release', size, '--ref', ref], ...notesTokens(ctx), '--yes']);
  const command = releaseOf(now.commit);
  // Newer examples on the tracked branch: building them puts them live, so what is live comes first.
  if (now.steps?.includes('build') && now.live) {
    const live = releaseOf(now.live.commit);
    return withAdvice(err, {
      hint: `The plan now: ${now.version} builds ${commit}, which has newer examples than what is live, and numbers it once it is live. To number what is live instead (${short(now.live.commit)}, unless it has a release already), run \`${live}\`. To put ${commit} live in its place and number that, run \`${command}\`.`,
      next: [status, live, command],
      data: { plan: { version: now.version, tag: now.tag ?? null, commit: now.commit } },
    });
  }
  return withAdvice(err, {
    hint:
      now.changed === false
        ? `${commit} is released already, as ${now.version}: there is nothing to do for it.`
        : `The plan now: ${now.version} numbers ${commit}, which is ${now.live?.commit === now.commit ? '' : 'not '}live. To release that, run \`${command}\`.`,
    next: now.changed === false ? [status] : [status, command],
    data: { plan: { version: now.version, tag: now.tag ?? null, commit: now.commit } },
  });
}

/**
 * After the release POST got no answer (a 502 while the server restarts): the release, when the server
 * made it already (a succeeded operation built from the record, so it is reported once and never
 * numbered twice), else the same POST again, which answers the operation it stored while that is open
 * and starts it otherwise. Throws while the server is still away; the wait asks again.
 */
async function readBack(
  client: ApiClient,
  projectRef: string,
  path: string,
  body: Record<string, unknown>,
  version: string | null,
  numbered: string | null
): Promise<ProjectOperation<ReleaseAnswer>> {
  const made = await releaseMade(client, projectRef, path, body, version, numbered);
  if (made) return made;
  try {
    return await postRelease(client, path, body);
  } catch (err) {
    // The operation finished between the list and this POST (a new one then refuses the number it
    // just took, tag_exists): that release is the answer, never an error and never a second number.
    if (isServerUnavailable(err)) throw err;
    const late = await releaseMade(client, projectRef, path, body, version, numbered).catch(
      () => null
    );
    if (late) return late;
    throw err;
  }
}

/**
 * The release `body` asked for, as a succeeded operation; null when its number is still free. Somebody
 * else can take the number while the server does not answer: that release is refused, never reported as
 * this one, and the request is not sent again (the server would land the branch before it refuses the number).
 * `numbered`: the commit the release had already when the plan was shown, whoever made it (`changed` false).
 */
async function releaseMade(
  client: ApiClient,
  projectRef: string,
  path: string,
  body: Record<string, unknown>,
  version: string | null,
  numbered: string | null
): Promise<ProjectOperation<ReleaseAnswer> | null> {
  if (version) {
    const listed = await getJson<{ data?: ProjectRelease[] }>(client, path);
    const made = (listed.data ?? []).find((row) => row.version === version && !row.withdrawn);
    const before = !!made && made.commit === numbered;
    if (made && !before && !(await isRelease(client, path, body, made)))
      throw new CliError(
        'already_exists',
        `${version} was released${made.createdByName ? ` by ${made.createdByName}` : ''} at ${short(made.commit)} while the server did not answer, and the server does not count it as the release of ${body.branch ?? short(body.ref as string)} asked for here.`,
        {
          hint: `Look at it with \`eigenpal releases get ${version}\`. Then release again with a size (patch, minor or major): it takes the next free number, and what is on the production branch already is not merged twice.`,
          data: { version, commit: made.commit },
        }
      );
    if (made) {
      const full = await getJson<ProjectRelease>(
        client,
        projectPath(projectRef, `/releases/${encodeURIComponent(made.version)}`)
      ).catch(() => undefined);
      const automationsHidden = full?.hidden?.some((item) => item.kind !== 'queue');
      return {
        id: made.id,
        kind: 'release',
        state: 'succeeded',
        steps: [],
        error: null,
        result: {
          status: 'released',
          version: made.version,
          tag: made.tag,
          commit: made.commit,
          buildId: made.buildId,
          release: made,
          // As the operation says it: null when none of them can be opened.
          automations: automationsHidden && !full?.automations?.length ? null : full?.automations,
          ...(full?.queues ? { queues: full.queues } : {}),
          ...(full?.hidden ? { hidden: full.hidden } : {}),
          ...(automationsHidden ? { automationsHidden } : {}),
          changed: !before,
        },
      };
    }
  }
  return null;
}

/**
 * Whether `made` is the release `body` asked for: of the commit it names, wherever the branch is by now,
 * and asked for by this person. The server knows (`operationId`), and its plan changes nothing. An older
 * server only says that the commit has this release (`changed` false).
 */
async function isRelease(
  client: ApiClient,
  path: string,
  { version, ref, branch, head }: Record<string, unknown>,
  made: ProjectRelease
): Promise<boolean> {
  try {
    const plan = await postRelease<ReleaseAnswer>(client, path, {
      version,
      ref,
      branch,
      head,
      dryRun: true,
    });
    return plan.changed === false && plan.version === made.version && plan.operationId !== null;
  } catch (err) {
    // `not_live`: newer examples that were to be built first, so no release has them.
    // `conflict`: the branch moved before its commit landed, so the number is of something else.
    // Any other failure says nothing about whose release it is.
    if (['taken', 'conflict', 'not_live'].includes(serverCode(err) ?? '')) return false;
    throw err;
  }
}

/** What a merge waits for (`waiting: pipeline`), in the host's own word. */
const awaitedChecks = (url: string | null | undefined) =>
  url?.includes('/merge_requests/') ? 'the pipeline' : 'every required check';

/** A refusal of the release route, with the step that gets past it in `hint` and `next`. */
function releaseRefusal(err: unknown, ctx: HandlerContext, retry: string): CliError {
  const e = err as CliError;
  const code = serverCode(err);
  // Somebody else took the number: the same command plans the next one, unless it names the number.
  if (e.code === 'already_exists' && typeof e.data?.version === 'string')
    return withAdvice(e, {
      next: [
        nextCommand(ctx, ['releases', 'get', e.data.version]),
        ...(exactVersion(ctx.args.version as string) ? [] : [retry]),
      ],
    });
  const request = (e.data?.request ?? null) as { url?: string; number?: number } | null;
  // The server went away and did not come back within the wait: what it did is not known here.
  // The same command follows (or answers) the release it made instead of numbering a second one.
  if (e.code === 'server_unavailable' || e.code === 'network')
    return withAdvice(e, {
      hint: `The release may have been made before the server stopped answering. Once it answers, \`eigenpal releases list\` shows it; \`${retry}\` follows that same release (or answers it, changed false) and never numbers the commit twice.`,
      next: [nextCommand(ctx, ['releases', 'list']), retry],
    });
  // The server names what the request lacks (a failed pipeline, open threads): no approval settles it.
  if (e.code === 'approval_required' && typeof e.data?.mergeState === 'string')
    return withAdvice(e, { hint: e.hint, next: [retry, nextCommand(ctx, ['releases', 'list'])] });
  if (e.code === 'approval_required')
    return withAdvice(e, {
      message: request?.url
        ? // The server names the rule or quotes the host's refusal; a missing App permission is its own code.
          `A person must approve and merge the request ${request.number !== undefined ? `#${request.number} ` : ''}first: ${e.message.includes(request.url) ? e.message : `${request.url}. ${e.message}`}`
        : e.message,
      hint: `Ask a reviewer to approve and merge ${request?.url ?? 'the request'}. Once it is merged the server numbers the merged commit on its own; \`${retry}\` follows the same release, and \`eigenpal releases list\` shows it once it is numbered.`,
      next: [retry, nextCommand(ctx, ['releases', 'list'])],
    });
  const tracked =
    (typeof e.data?.trackedBranch === 'string' ? e.data.trackedBranch : null) ??
    /newest commit of (\S+?)[,.]/.exec(e.message)?.[1] ??
    'main';
  if (e.code === 'behind_live') {
    // The tracked branch moved and the server could not merge it in (its host refused): merge it here.
    const reconcile = [`git pull --no-rebase origin ${tracked}`, 'git push', retry];
    return withAdvice(e, {
      hint: `${tracked} moved since this branch left it. Merge it in and push: ${reconcile.map((c) => `\`${c}\``).join(', then ')}.`,
      next: reconcile,
    });
  }
  // The tracked branch moved and changed the same files: only a person can merge it.
  const files = Array.isArray(e.data?.files) ? (e.data.files as string[]) : null;
  if (e.code === 'conflict' && files) {
    const steps = [`git pull --no-rebase origin ${tracked}`, 'git push', retry];
    return withAdvice(e, {
      hint: `Run \`git pull --no-rebase origin ${tracked}\`, resolve the conflicts${files.length ? ` in ${someFiles(files)}` : ''}, commit, then \`git push\` and \`${retry}\`.`,
      next: steps,
    });
  }
  if (e.code === 'unpushed_commits' || (code === 'not_found' && e.issues[0]?.field === 'branch'))
    return new CliError('unpushed_commits', e.message, {
      hint: 'Push the branch (`git push -u origin <branch>`), then `eigenpal release` again.',
      next: ['git push', retry],
      status: e.status,
      requestId: e.requestId,
    });
  // The server says when the source is not to blame: its hint stands, `check` would find nothing.
  const cause = (e.data?.build as { failureCause?: string } | null | undefined)?.failureCause;
  // After the merge the failed commit may be somebody else's newer one: `check` here says nothing about it.
  // Such a refusal names its request (null on EigenPal Git); the build gate before the merge says `merged: false`.
  const afterMerge = e.data?.request !== undefined && e.data.merged !== false && Boolean(e.hint);
  if (e.code === 'build_failed' && (cause === 'eigenpal' || cause === 'other' || afterMerge))
    return withAdvice(e, { hint: e.hint, next: [nextCommand(ctx, ['status']), retry] });
  if (e.code === 'build_failed')
    return withAdvice(e, {
      hint: 'Run `eigenpal check` to see what does not build, fix it, push, then release again.',
      next: [nextCommand(ctx, ['check']), retry],
    });
  if (e.code === 'conflict' && request?.url)
    return withAdvice(e, {
      hint: `The request does not merge cleanly: ${request.url}. Merge the tracked branch into yours, push, then release again.`,
      next: ['git push', retry],
    });
  return e;
}
