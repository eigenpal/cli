import type { PublicAutomationKind } from '@eigenpal/types';
import {
  CliError,
  confirm,
  defineCommand,
  DRY_RUN,
  emitChange,
  emitStarted,
  progress,
  resolveContext,
  TIMEOUT,
  timeoutOf,
  WAIT,
  waitFor,
  warning,
  type HandlerContext,
  type ResolvedContext,
} from '../../kernel';
import type { ApiClient } from '../../lib/client';
import {
  clock,
  exactVersion,
  findEnvironment,
  getOperation,
  nextCommand,
  notAVersion,
  operationError,
  operationOpen,
  operationStep,
  planOf,
  postStep,
  projectPath,
  projectStatus,
  releasesUrl,
  short,
  WaitLog,
  type EnvironmentStatus,
  type ProjectOperation,
} from './lib/shared';

/** How often a wait asks again (the server caches Git host answers for a minute). */
const POLL_MS = 10_000;

export const promote = defineCommand({
  path: 'promote',
  sdk: {
    op: 'projects.promote',
    custom: true,
    also: ['projects.status', 'projects.operations.get'],
  },
  lane: 'L',
  group: 'project',
  summary:
    'Open the request that moves the latest release into the next environment. Merging the request is the approval.',
  description:
    'Run it where releases are made (Dev, the first environment), signed in there only: the request opens in the target repository, and nobody signs in to the target environment. It promotes one thing: the latest release of that environment, the newest release that is not withdrawn on the branch the environment tracks. An older release, a commit or a branch is not promoted, and without a release there is nothing to promote: make one first with `eigenpal release` on a branch, or with New release in Studio. Whether the release passed a pull request check is not asked: an unchecked release is promoted. A release with no build yet is built first (the plan says so); a withdrawn release is passed over until `eigenpal releases restore`. A newer promotion closes the older open request. When the target already runs the same code under an older release (one commit released twice), promoting re-labels it: the request changes no files, and once merged the target shows the new release (`relabel` names both). It ends when the request is open (exit 0; `note` says where the check of the receiving environment stands): a person approves by merging it, so your part ends there. --wait follows it until it is live in the target. The default --timeout of 30m covers a check queued behind other requests (a Prod check takes about one a minute); on a terminal each step is a line as it happens, piped the final document lists them in `waited`.',
  args: [
    {
      name: 'version',
      summary:
        'The release you expect to promote: refused unless it is the latest (default: the latest)',
    },
  ],
  flags: [
    {
      name: 'to',
      type: 'string',
      value: '<environment>',
      summary: 'Target environment (default: the next of the chain)',
    },
    {
      name: 'create-branch',
      type: 'boolean',
      summary:
        "Create the target environment's branch from its repository's default branch when it does not exist yet",
    },
    WAIT,
    TIMEOUT,
    DRY_RUN,
  ],
  examples: [
    'eigenpal promote --dry-run',
    'eigenpal promote 1.7.0 --to staging --yes',
    'eigenpal promote --to prod --wait --yes',
    'eigenpal promote --to staging --create-branch --yes',
  ],
  result: [
    'project',
    'version',
    'environment',
    'from',
    'request{url,state,check}',
    'status',
    'note',
    'jump{from,to,releases[],withdrawn[]}',
    'relabel{from,to}',
    'closed[]{number,url}',
    'changed',
    'url',
    'waited{durationMs,steps[]{atMs,message}}',
    'next[]',
  ],
  exitCodes: {
    0: "the request is open: merging it is a person's step (with --wait: live there)",
    2: 'needs --yes without a terminal',
    3: 'with --wait: not live when the timeout ran out; still building the source: run the command in next',
    4: 'not allowed by the release rules: ask an organization admin',
    5: 'no such release or environment: eigenpal releases list',
    6: "with --wait: the receiving environment's verification failed; no release yet; the release named is not the latest; or the target branch does not exist (add --create-branch) or could not be created: follow the hint",
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal status', 'eigenpal rollback'],
  handler: runPromote,
});

/** `ProjectPromotion`: the dry run's answer, and a promotion operation's `result`. */
interface Promotion {
  status: 'build_needed' | 'planned' | 'requested' | 'unchanged' | 'up_to_date';
  project: { id: string; slug: string };
  environment: { name: string; label: string };
  source: {
    commit: string;
    kind: 'default' | 'tag' | 'commit' | 'branch' | 'next_hop';
    tag: string | null;
    branch: string | null;
  };
  refusal?: string | null;
  record?: { source: string; tag: string | null; digest: string; compiler: string };
  changedFiles?: number;
  /** A dry run: the files the request would change, relative to the project folder. */
  files?: Array<{ path: string; change: 'added' | 'modified' | 'deleted' }>;
  /** A dry run: the automations and verification queues those files belong to. */
  automationsHidden?: boolean;
  automations?: Array<{
    kind: PublicAutomationKind | 'queue';
    name: string;
    change?: 'added' | 'modified' | 'deleted';
  }>;
  branch?: string;
  /**
   * The target runs the same code under another release (`from`, a tag): the request changes no
   * file and only records this release there.
   */
  relabel?: { from: string | null };
  /** The target environment's branch from the project's config: whether it exists yet. */
  targetBranch?: {
    name: string;
    repository: string;
    exists: boolean;
    from: string | null;
    created?: boolean;
  };
  request?: { number: number; url: string; branch: string };
  superseded?: Array<{ number: number; url: string; branch: string }>;
}

type Phase = 'open' | 'merged' | 'live' | 'closed' | 'failed';

async function runPromote(ctx: HandlerContext): Promise<void> {
  const versionArg = (ctx.args.version as string | undefined)?.trim() || undefined;

  let resolved = await resolveContext(ctx, { needProject: true });
  let status = await projectStatus(resolved.client, resolved.project!.ref);
  const chain = status.environments;
  const here = chain.findIndex((e) => e.current);

  // The target, and the installation it is promoted from: the one before it.
  const toName = ctx.flags.to as string | undefined;
  let target: EnvironmentStatus | undefined;
  if (toName) {
    target = findEnvironment(chain, toName);
    if (!target && chain.length)
      throw new CliError('not_found', `The project has no environment named "${toName}".`, {
        hint: `Its environments are: ${chain.map((e) => e.name).join(', ')}.`,
      });
  } else if (chain.length) {
    target = here >= 0 ? chain[here + 1] : undefined;
    // Runs only here: its eigenpal.config.ts does not say where it lives next yet.
    if (!target && status.setup)
      throw new CliError(
        'environments_not_set_up',
        `${status.project?.slug ?? resolved.project!.slug ?? resolved.project!.ref} runs only in ${status.setup.current.label}: its eigenpal.config.ts does not say where it lives in ${status.setup.environment.label} yet.`,
        {
          hint: `Add environments.${status.setup.environment.name} ({ repo, branch, path }) to eigenpal.config.ts next to environments.${status.setup.current.name}, commit and push, then promote; or promote it in Studio, which asks for the branch and commits it for you.`,
        }
      );
    if (!target && status.routeProblem?.includes('eigenpal.config.ts'))
      throw new CliError('environments_invalid', status.routeProblem, {
        hint: 'Run `eigenpal check`: it names the setting. Fix it, commit and push.',
      });
    if (!target)
      throw new CliError(
        'not_found',
        here >= 0
          ? `${chain[here]!.label} is the last environment: there is nothing to promote to.`
          : 'The server does not say which environment this is.',
        { hint: 'Name the target with --to <environment> (see `eigenpal status`).' }
      );
  }
  if (target && chain.length && chain.indexOf(target) === 0)
    throw new CliError(
      'invalid_value',
      `${target.label} is the first environment; releases start there.`,
      {
        hint: 'Promote into a later environment: `eigenpal promote --to <environment>`.',
      }
    );
  const source = target ? chain[chain.indexOf(target) - 1] : undefined;
  if (source && !source.current && !ctx.global.env && !ctx.global.baseUrl && !ctx.global.profile) {
    // Promote runs against the installation it promotes from.
    progress(`Promoting into ${target!.label} runs from ${source.label}: using its sign-in.`);
    resolved = await resolveContext(
      { global: { ...ctx.global, env: source.name } },
      { needProject: true }
    );
    status = await projectStatus(resolved.client, resolved.project!.ref);
  }
  const { client, baseUrl } = resolved;
  const project = resolved.project!;
  const slug = status.project?.slug ?? project.slug ?? project.ref;

  // What is promoted: the latest release. A named one only says which the caller expects: the
  // server refuses it (`not_latest_release`) when the latest is another.
  let version: string | null = null;
  let ref: string | undefined;
  if (versionArg) {
    version = exactVersion(versionArg);
    if (!version)
      throw notAVersion(versionArg, chain, (name) => ({
        hint: `Write \`eigenpal promote --to ${name}\`. Nothing was promoted.`,
        next: nextCommand(ctx, ['promote', '--to', name]),
      }));
    ref = status.releases.find((r) => r.version === version)?.tag ?? `v${version}`;
  } else if (status.project && !status.releases.some((r) => !r.withdrawn)) {
    throw new CliError('not_released', `${slug} has no release to promote.`, {
      hint: 'Make one first with `eigenpal release`, then promote it.',
      next: [nextCommand(ctx, ['release', '--dry-run'])],
    });
  }
  // Without a version the server picks the latest release (the newest on the branch the
  // environment tracks, which the status list does not say), and the real call below names the
  // one the plan showed.

  const targetName = target?.name;
  const path = projectPath(project.ref, '/promote');
  const createBranch = ctx.flags.createBranch === true;
  const body = {
    ...(targetName ? { environment: targetName } : {}),
    ...(ref ? { ref } : {}),
    ...(createBranch ? { createBranch: true } : {}),
  };
  // One form, the skill's: `promote <version> --to <environment>`, the target named once the plan knows it.
  let to = targetName;
  const sameAgain = (extra: string[] = []) =>
    nextCommand(ctx, [
      'promote',
      ...(version ? [version] : []),
      ...(to ? ['--to', to] : []),
      ...(createBranch && !extra.includes('--create-branch') ? ['--create-branch'] : []),
      ...extra,
    ]);

  // The plan, once a build in progress finished. A dry run asks for no build: a source not built
  // yet answers `build_needed`, and the real call below builds it first.
  const log = new WaitLog();
  const plan = (await postStep<Promotion>(client, path, { ...body, dryRun: true })).body;
  if (plan.refusal)
    throw new CliError('forbidden', plan.refusal, {
      hint: "The organization's release rules do not let you promote. Ask an organization admin.",
    });
  const environment = plan.environment.name;
  to ??= environment;
  const promotedVersion = version ?? exactVersion(plan.record?.tag ?? plan.source.tag);
  // The commands this one suggests name the release the plan showed.
  version ??= promotedVersion;
  const url = releasesUrl(baseUrl, slug);
  if (plan.status === 'up_to_date') {
    emitChange(
      {
        ...record(
          slug,
          promotedVersion,
          environment,
          source?.name ?? null,
          'up_to_date',
          null,
          url
        ),
        waited: log.result(),
      },
      {
        changed: false,
        message: `${plan.environment.label} already has ${slug} ${promotedVersion ?? short(plan.source.commit)}. Nothing to request.`,
        url,
        next: [nextCommand(ctx, ['status'])],
      }
    );
    return;
  }
  // The target branch the project's config names does not exist yet: created only when asked.
  const missingBranch = plan.targetBranch && !plan.targetBranch.exists ? plan.targetBranch : null;
  if (missingBranch && !createBranch && ctx.flags.dryRun !== true)
    throw new CliError(
      'target_branch_missing',
      `${missingBranch.name} does not exist in ${missingBranch.repository}, where the project's eigenpal.config.ts places it in ${plan.environment.label}. Nothing was promoted.`,
      {
        hint: `Add --create-branch to create it from ${missingBranch.from ?? "the repository's default branch"} with ${source?.label ?? 'this environment'}'s Git credential, or ask your Git admin to create it.`,
        next: [sameAgain(['--create-branch', '--yes'])],
        data: { targetBranch: missingBranch },
      }
    );

  // What the target gets: every release between what it runs and this one.
  const targetNow = exactVersion(target?.release);
  const inJump =
    targetNow && promotedVersion && targetNow !== promotedVersion
      ? status.releases
          .filter(
            (r) =>
              compareVersions(r.version, targetNow) > 0 &&
              compareVersions(r.version, promotedVersion) <= 0
          )
          .sort((a, b) => compareVersions(a.version, b.version))
      : null;
  const jump =
    inJump && targetNow && promotedVersion
      ? {
          from: targetNow,
          to: promotedVersion,
          releases: inJump.map((r) => r.version),
          // Withdrawn here (a rollback left it): its changes still ship with the jump.
          withdrawn: inJump.filter((r) => r.withdrawn).map((r) => r.version),
        }
      : null;
  // An open request into the target for another source: opening this one closes it.
  const older = target?.request;
  const closes =
    plan.status !== 'unchanged' && older && older.source !== plan.source.commit
      ? [{ number: older.number, url: older.url, version: exactVersion(older.version) }]
      : [];
  // Where the project lives in the target (its eigenpal.config.ts, or a server route).
  const into =
    target?.branch && status.mapping
      ? {
          repository: target.repository,
          branch: target.branch,
          path: target.folder || '.',
          from: status.mapping,
        }
      : null;
  // The same code under another release: nothing changes but the number it runs as.
  const relabel = plan.relabel
    ? { from: exactVersion(plan.relabel.from) ?? plan.relabel.from, to: promotedVersion }
    : null;
  const summary = [
    `Promote ${slug} ${promotedVersion ?? short(plan.source.commit)} to ${plan.environment.label}`,
    relabel
      ? `: ${plan.environment.label} runs the same code${relabel.from ? ` as ${relabel.from}` : ''}, so it only re-labels it (no files change)`
      : jump
        ? ` (${jump.from} -> ${jump.to}${jump.releases.length > 1 ? `: ${jump.releases.map((v) => (jump.withdrawn.includes(v) ? `${v} (withdrawn)` : v)).join(', ')}` : ''})`
        : '',
    ...closes.map(
      (c) => `; closes the older request #${c.number}${c.version ? ` (${c.version})` : ''}`
    ),
    // A dry run asks for no build; promoting builds it first.
    plan.status === 'build_needed' ? `; ${short(plan.source.commit)} is built first` : '',
    missingBranch
      ? createBranch
        ? `; creates ${missingBranch.name} from ${missingBranch.from ?? 'the default branch'} first`
        : `; ${missingBranch.name} does not exist yet (add --create-branch)`
      : '',
  ].join('');
  const ok = await confirm(
    ctx,
    planOf(
      summary,
      {
        project: slug,
        version: promotedVersion,
        from: source?.name ?? null,
        to: environment,
        source: { commit: plan.source.commit, kind: plan.source.kind, branch: plan.source.branch },
        changedFiles: plan.changedFiles,
        automations: plan.automations?.map((a) => a.name),
        ...(plan.automationsHidden ? { automationsHidden: true } : {}),
        ...(plan.automations?.some((a) => a.kind === 'queue' && a.change)
          ? {
              queueChanges: plan.automations
                .filter((a) => a.kind === 'queue' && a.change)
                .map(({ name, change }) => ({ name, change })),
            }
          : {}),
        files: plan.files?.map((f) => `${f.change} ${f.path}`),
        branch: plan.branch,
        relabel,
        ...(into ? { into } : {}),
        ...(plan.targetBranch
          ? {
              targetBranch: {
                name: plan.targetBranch.name,
                exists: plan.targetBranch.exists,
                from: plan.targetBranch.from,
                create: !plan.targetBranch.exists && createBranch,
              },
            }
          : {}),
        openRequest: plan.status === 'unchanged' ? (target?.request?.url ?? null) : null,
        jump,
        closes,
        next: [sameAgain(missingBranch ? ['--create-branch', '--yes'] : ['--yes'])],
      },
      ['changedFiles', 'automations', 'files', 'branch']
    ),
    { next: [sameAgain(missingBranch ? ['--create-branch', '--yes'] : ['--yes'])] }
  );
  if (!ok) return;

  // The same source the plan showed, whatever the branch's head is by now (a release by its tag).
  const opened = await untilOpened(
    ctx,
    client,
    project.ref,
    path,
    { ...body, ref: plan.record?.tag ?? plan.source.tag ?? plan.source.commit },
    log
  );
  if (opened.value.state === 'failed' || opened.value.state === 'waiting')
    throw operationError(opened.value);
  if (opened.value.state !== 'succeeded' || !opened.value.result)
    return emitBuilding(
      opened.value,
      slug,
      promotedVersion,
      environment,
      sameAgain(['--yes']),
      log
    );
  const done = opened.value.result;
  for (const older of done.superseded ?? []) log.note(`Closed the older request ${older.url}`);
  // What the target gets, and the older requests this one replaced (also in the plan).
  const closed = (done.superseded ?? []).map((o) => ({ number: o.number, url: o.url }));
  const extras = { jump, closed, relabel };
  const told = [
    relabel
      ? ` It re-labels ${done.environment.label}${relabel.from ? `'s ${relabel.from}` : ''} as ${relabel.to ?? 'this release'}: the code is the same, no files change.`
      : jump
        ? ` ${done.environment.label} goes from ${jump.from} to ${jump.to}.`
        : '',
    ...closed.map((c) => ` Closed the older request #${c.number}.`),
  ].join('');
  const changed = done.status === 'requested';
  const sourceCommit = done.source.commit;
  const followCommand = sameAgain(['--wait', '--yes']);

  if (!ctx.flags.wait) {
    // The receiving environment's check, as it reported on the request so far.
    const view = await projectStatus(client, project.ref)
      .then((s) => findEnvironment(s.environments, environment))
      .catch(() => undefined);
    const request = requestOf(done, view, 'open');
    const note = openNote(request, followCommand, environment);
    emitChange(
      {
        ...record(
          slug,
          promotedVersion,
          environment,
          source?.name ?? null,
          'open',
          request,
          done.request?.url ?? url
        ),
        note,
        ...extras,
        waited: log.result(),
      },
      {
        changed,
        message: `${changed ? 'Promotion requested' : `The promotion into ${done.environment.label} is open already; nothing new was opened`}.${told} ${note}`,
        url: done.request?.url ?? url,
        next: [followCommand, nextCommand(ctx, ['status'])],
      }
    );
    return;
  }

  // --wait: follow the request until it is live there.
  log.note(
    `Waiting until ${done.environment.label} runs ${promotedVersion ?? short(sourceCommit)}...`
  );
  let seenOpen = false;
  let saidPassed = false;
  let gone = 0;
  let targetClient: ApiClient | null | undefined;
  let notSignedIn = false;
  const followed = await waitFor<{ phase: Phase; view: EnvironmentStatus | undefined }>({
    poll: async () => {
      const view = findEnvironment(
        (await projectStatus(client, project.ref)).environments,
        environment
      );
      // A re-label runs the same source already: it is there once it runs as this release.
      const fromHere = phaseOf(view, sourceCommit, relabel ? (done.record?.tag ?? null) : null);
      if (fromHere === 'open') {
        seenOpen = true;
        gone = 0;
        if (view?.request?.check === 'passed' && !saidPassed) {
          saidPassed = true;
          log.note(
            `The check passed. Waiting for a person to merge ${view.request.url} (merging is the approval); the request stays open if this wait ends.`
          );
        }
      }
      if (fromHere === 'merged') {
        // Live only the receiving installation can say.
        if (targetClient === undefined) {
          targetClient = await targetInstallation(ctx, environment).catch(() => null);
          if (!targetClient) notSignedIn = true;
        }
        if (!targetClient) return { phase: 'merged', view };
        const there = (await projectStatus(targetClient, project.ref)).environments.find(
          (e) => e.current
        );
        const live =
          there?.running?.state === 'live' &&
          (there.running.source === sourceCommit ||
            (!!promotedVersion && exactVersion(there.running.version) === promotedVersion));
        return { phase: live ? 'live' : 'merged', view };
      }
      if (fromHere === 'none' && seenOpen) gone += 1;
      return { phase: fromHere === 'none' ? (gone >= 2 ? 'closed' : 'open') : fromHere, view };
    },
    done: ({ phase }) => phase !== 'open' && (phase !== 'merged' || notSignedIn),
    timeoutMs: timeoutOf(ctx),
    intervalMs: POLL_MS,
    describe: ({ phase, view }, ms) =>
      `${phase}${view?.request?.check ? ` (check ${view.request.check})` : ''} ${Math.round(ms / 1000)}s`,
    sleep: clock.sleep,
    now: clock.now,
  });
  const { phase, view } = followed.value;
  const requestUrl = done.request?.url ?? view?.request?.url ?? null;
  if (phase === 'failed')
    throw new CliError(
      'check_not_passed',
      `${done.environment.label}'s check of the promotion failed: ${requestUrl ?? 'see the request'}.`,
      {
        hint: 'Read the check on the request, fix the cause, release again and promote the new release.',
        next: [nextCommand(ctx, ['status'])],
        data: { request: requestOf(done, view, 'open') },
      }
    );
  if (phase === 'closed')
    throw new CliError(
      'conflict',
      `The promotion request into ${done.environment.label} was closed without merging: ${requestUrl ?? ''}`.trim(),
      {
        hint: 'A newer promotion may have replaced it (`eigenpal status`). Promote again to open a new one.',
        next: [nextCommand(ctx, ['status']), sameAgain(['--yes'])],
      }
    );
  if (phase === 'merged' && notSignedIn && !followed.timedOut)
    warning(
      'live_state_unknown',
      `Merged into ${done.environment.label}. Not signed in there, so whether it is live is not known: ${nextCommand(ctx, ['status'])} shows it.`
    );
  const state = phase === 'live' ? 'live' : phase === 'merged' ? 'merged' : 'open';
  const out = record(
    slug,
    promotedVersion,
    environment,
    source?.name ?? null,
    state,
    requestOf(done, view, state === 'open' ? 'open' : 'merged'),
    requestUrl ?? url
  );
  if (followed.timedOut) {
    const note =
      state === 'open'
        ? openNote(out.request as Record<string, unknown> | null, followCommand, environment)
        : null;
    emitStarted(
      { ...out, note, ...extras, changed, waited: log.result() },
      { timedOut: true, next: [followCommand] }
    );
    return;
  }
  if (phase === 'merged') log.note(`Merged into ${done.environment.label}.`);
  if (phase === 'live')
    log.note(
      done.environment.label.toLowerCase() === 'live'
        ? 'Live.'
        : `Live in ${done.environment.label}.`
    );
  emitChange(
    { ...out, ...extras, waited: log.result() },
    {
      changed,
      message:
        state === 'live'
          ? `${slug} ${promotedVersion ?? short(sourceCommit)} is live in ${done.environment.label}.`
          : `${slug} ${promotedVersion ?? short(sourceCommit)} is merged into ${done.environment.label}.`,
      url: requestUrl ?? url,
      next: [nextCommand(ctx, ['status'])],
    }
  );
}

/**
 * Ask for the promotion once (the server stores an operation and builds the source commit first when
 * it has to), then follow the operation until it ends or --timeout passes.
 */
async function untilOpened(
  ctx: HandlerContext,
  client: ApiClient,
  projectRef: string,
  path: string,
  body: Record<string, unknown>,
  log: WaitLog
): Promise<{ value: ProjectOperation<Promotion>; timedOut: boolean }> {
  const started = (await postStep<ProjectOperation<Promotion>>(client, path, body)).body;
  let announced = false;
  const announce = (op: ProjectOperation<Promotion>) => {
    if (operationStep(op).name === 'building' && !announced) {
      log.note(`Building the source commit first...`);
      announced = true;
    }
  };
  announce(started);
  let first: ProjectOperation<Promotion> | null = started;
  return waitFor<ProjectOperation<Promotion>>({
    poll: async () => {
      if (first) {
        const value = first;
        first = null;
        return value;
      }
      const next = await getOperation<Promotion>(client, projectRef, started.id);
      announce(next);
      return next;
    },
    done: (op) => !operationOpen(op),
    timeoutMs: timeoutOf(ctx),
    intervalMs: POLL_MS,
    describe: (op, ms) => {
      const step = operationStep(op);
      return `${step.name} ${step.detail ?? ''} ${Math.round(ms / 1000)}s`;
    },
    sleep: clock.sleep,
    now: clock.now,
  });
}

function emitBuilding(
  op: ProjectOperation<Promotion>,
  slug: string,
  version: string | null,
  environment: string,
  next: string,
  log: WaitLog
): void {
  const step = operationStep(op);
  emitStarted(
    {
      ...record(slug, version, environment, null, 'building', null, null),
      operation: op.id,
      build: step.name === 'building' ? { status: step.detail ?? 'queued' } : null,
      changed: false,
      waited: log.result(),
    },
    { timedOut: true, next: [next] }
  );
}

function record(
  project: string,
  version: string | null,
  environment: string,
  from: string | null,
  status: string,
  request: Record<string, unknown> | null,
  url: string | null
): Record<string, unknown> {
  return { project, version, environment, from, status, request, note: null, url };
}

/** What an open request means for the caller: the check so far, and that a person merges it. */
function openNote(
  request: Record<string, unknown> | null,
  follow: string,
  environment: string
): string {
  const check = request?.check;
  const checkSays =
    check === 'passed'
      ? 'its check passed'
      : check === 'building'
        ? 'its check is still running'
        : check === 'held'
          ? 'its check is held'
          : check === 'failed'
            ? `its check "EigenPal / ${environment}" failed`
            : 'its check has not reported yet';
  const named =
    typeof request?.number === 'number' ? `The request #${request.number}` : 'The request';
  return `${named} is open and ${checkSays}. Merging it is the approval, a person's step: do not merge it yourself. Nothing more to do now; \`${follow}\` follows it until it is live.`;
}

function requestOf(
  done: Promotion,
  view: EnvironmentStatus | undefined,
  state: 'open' | 'merged'
): Record<string, unknown> | null {
  const url = done.request?.url ?? view?.request?.url;
  if (!url) return null;
  return {
    number: done.request?.number ?? view?.request?.number ?? null,
    url,
    state,
    check: view?.request?.check ?? null,
  };
}

/** Where the promotion of `source` stands in the receiving environment, seen from the sending one. */
function phaseOf(
  view: EnvironmentStatus | undefined,
  source: string,
  /** The release it must run as (a re-label), when the source alone does not tell. */
  tag: string | null = null
): Phase | 'none' {
  if (!view) return 'none';
  if (view.running?.source === source && (!tag || view.running.version === tag))
    return view.running.state === 'live' ? 'live' : 'merged';
  if (view.request && (view.request.source === source || view.request.source === null))
    return view.request.check === 'failed' ? 'failed' : 'open';
  return 'none';
}

/** The client of the receiving installation, from its saved sign-in. */
async function targetInstallation(ctx: HandlerContext, environment: string): Promise<ApiClient> {
  const there: ResolvedContext = await resolveContext(
    { global: { ...ctx.global, env: environment, baseUrl: undefined, profile: undefined } },
    { needProject: true }
  );
  return there.client;
}

/** Order of two release numbers (`1.10.0` after `1.9.2`). */
function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
