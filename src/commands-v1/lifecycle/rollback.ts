import { createHash } from 'node:crypto';
import {
  CliError,
  confirm,
  defineCommand,
  DRY_RUN,
  emitChange,
  NO_WAIT,
  resolveContext,
  TIMEOUT,
  warning,
  type HandlerContext,
} from '../../kernel';
import {
  exactVersion,
  getJson,
  nextCommand,
  notAVersion,
  planOf,
  postStep,
  projectPath,
  projectStatus,
  releasesUrl,
  serverCode,
  short,
  type ProjectRelease,
} from './lib/shared';

export const rollback = defineCommand({
  path: 'rollback',
  sdk: {
    op: 'projects.rollback',
    custom: true,
    also: ['projects.status', 'projects.releases.list'],
  },
  lane: 'L',
  group: 'project',
  summary: 'Make the previous live build (or a release) live again here.',
  description:
    'It acts in one environment (--env picks it). Git does not change; runs in progress finish on the build they started on. The release it leaves is withdrawn unless --keep-release. The build goes live at once, so --no-wait changes nothing.',
  args: [{ name: 'version', summary: 'Release to go back to (default: the previous live one)' }],
  flags: [
    { name: 'keep-release', type: 'boolean', summary: 'Do not withdraw the release it leaves' },
    {
      name: 'plan',
      type: 'string',
      value: '<id>',
      summary: 'Only do the plan with this id, as --dry-run printed it',
    },
    DRY_RUN,
    NO_WAIT,
    TIMEOUT,
  ],
  examples: [
    'eigenpal rollback --dry-run',
    'eigenpal rollback --env prod --yes',
    'eigenpal rollback 1.7.0 --env staging --yes',
    'eigenpal rollback --keep-release --yes',
  ],
  result: [
    'project',
    'environment',
    'from{release,commit,buildId}',
    'to{release,commit,buildId}',
    'status',
    'changed',
    'withdrawn[]',
    'restored[]',
    'goesLiveNext{commit,buildId}',
    'url',
    'next[]',
  ],
  exitCodes: {
    0: 'rolled back, or that release is live already (or the plan, with --dry-run)',
    2: 'needs --yes without a terminal, or an environment given as the version: use --env',
    4: 'not allowed by the release rules: ask an organization admin',
    5: 'no such release: eigenpal releases list',
    6: 'nothing earlier to go back to, or what is live changed after the plan was shown: nothing was rolled back',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal releases list', 'eigenpal status'],
  handler: runRollback,
});

/** `POST /v1/projects/{id}/rollback` (today's route). */
interface Rollback {
  status: 'planned' | 'rolled_back';
  project: { id: string; slug: string };
  environment: { name: string; label: string } | null;
  from: { id: string; commit: string; digest: string | null };
  to: { id: string; commit: string; digest: string | null };
  changed: string[];
  queueChanges?: import('./lib/shared').QueueChange[];
  /** Workflows and agents only the build left has. Servers that send `undo` also take `planned`. */
  archived?: string[];
  /** `changed` and `archived` leave out workflows or agents this person cannot open. */
  automationsHidden?: boolean;
  /** Whether this takes back an earlier rollback. */
  undo?: boolean;
  note?: string;
  release?: string | null;
  withdrawn?: string[];
  restored?: string[];
  /** A push that goes live next: one the rollback held back, or one made since. Servers that send it take it back. */
  goesLiveNext?: { id: string; commit: string; digest: string | null } | null;
  refusal?: string | null;
}

async function runRollback(ctx: HandlerContext): Promise<void> {
  const versionArg = (ctx.args.version as string | undefined)?.trim() || undefined;
  const {
    client,
    baseUrl,
    project: resolvedProject,
  } = await resolveContext(ctx, {
    needProject: true,
  });
  const project = resolvedProject!;
  let to: string | undefined;
  if (versionArg) {
    const exact = exactVersion(versionArg);
    if (!exact) {
      // `rollback <environment of this project>`: the kernel catches dev, staging and prod.
      const { environments } = await projectStatus(client, project.ref).catch(() => ({
        environments: [],
      }));
      throw notAVersion(versionArg, environments, (name) => ({
        hint: `Write \`eigenpal rollback --env ${name}\`. Nothing was rolled back.`,
        next: nextCommand({ global: { ...ctx.global, env: name } }, ['rollback']),
      }));
    }
    to = exact;
  }
  const path = projectPath(project.ref, '/rollback');
  const body = {
    ...(ctx.global.env ? { environment: ctx.global.env } : {}),
    ...(to ? { to } : {}),
    ...(ctx.flags.keepRelease ? { keepRelease: true } : {}),
  };

  // The project's releases (no Git host calls).
  const releaseList = () =>
    getJson<{ data?: ProjectRelease[] }>(client, projectPath(project.ref, '/releases'))
      .then((r) => r.data ?? [])
      .catch(() => [] as ProjectRelease[]);

  const emitAlreadyLive = async (release: string) => {
    const made = (await releaseList()).find((r) => r.version === release);
    const slug = project.slug ?? project.ref;
    const url = releasesUrl(baseUrl, slug);
    emitChange(
      {
        project: slug,
        environment: ctx.global.env ?? null,
        from: null,
        to: { release, commit: made?.commit ?? null, buildId: made?.buildId ?? null },
        status: 'live',
        withdrawn: [],
        restored: [],
        url,
      },
      {
        changed: false,
        message: `${slug} ${release} is live already. Nothing changed.`,
        url,
        next: [nextCommand(ctx, ['status'])],
      }
    );
  };

  let plan: Rollback;
  try {
    plan = (await postStep<Rollback>(client, path, { ...body, dryRun: true })).body;
  } catch (err) {
    if (serverCode(err) === 'already_live' && to) return emitAlreadyLive(to);
    throw err;
  }
  if (plan.refusal)
    throw new CliError('forbidden', plan.refusal, {
      hint: "The organization's release rules do not let you roll back. Ask an organization admin.",
    });
  if (plan.automationsHidden)
    warning(
      'rollback_covers_hidden_items',
      'This rollback also changes or archives workflows or agents that you cannot open, so the plan does not name them. A project admin can see which.'
    );
  const slug = plan.project.slug;
  const planned = {
    from: plan.from.id,
    to: plan.to.id,
    withdrawn: plan.withdrawn ?? [],
    restored: plan.restored ?? [],
    ...(plan.goesLiveNext === undefined ? {} : { goesLiveNext: plan.goesLiveNext?.id ?? null }),
  };
  const planId = createHash('sha256')
    .update(
      JSON.stringify([
        planned.from,
        planned.to,
        [...planned.withdrawn].sort(),
        [...planned.restored].sort(),
        ...(planned.goesLiveNext ? [planned.goesLiveNext] : []),
      ])
    )
    .digest('hex')
    .slice(0, 12);
  const where = plan.environment?.label ?? 'this environment';
  const command = (...flags: string[]) =>
    nextCommand(ctx, [
      'rollback',
      ...(to ? [to] : []),
      ...(ctx.flags.keepRelease ? ['--keep-release'] : []),
      ...flags,
    ]);
  const planChanged = (cause?: unknown) =>
    new CliError(
      'conflict',
      `What is live in ${where}, or its releases, changed after this plan was made. This command rolled nothing back.`,
      {
        hint: 'Look at the new plan before you roll back.',
        next: [command('--dry-run'), nextCommand(ctx, ['status'])],
        cause,
      }
    );
  if (ctx.flags.plan !== undefined && ctx.flags.plan !== planId) throw planChanged();
  // Release numbers of the two builds.
  const releases = await releaseList();
  const releaseOf = (buildId: string) =>
    releases.find((r) => r.buildId === buildId && !r.withdrawn)?.version ??
    releases.find((r) => r.buildId === buildId)?.version ??
    null;
  const from = {
    release: releaseOf(plan.from.id),
    commit: plan.from.commit,
    buildId: plan.from.id,
  };
  const target = {
    release: plan.release ?? releaseOf(plan.to.id),
    commit: plan.to.commit,
    buildId: plan.to.id,
  };
  const heldBack = (build: { id: string; commit: string }) => ({
    commit: build.commit,
    buildId: build.id,
  });
  const name = (side: { release: string | null; commit: string }) =>
    side.release ?? short(side.commit);
  // Names this plan: run later, it does this one or nothing.
  const again = command('--plan', planId, '--yes');
  const ok = await confirm(
    ctx,
    planOf(
      plan.undo
        ? `Undo the rollback of ${slug} in ${where}: from ${name(from)} back to ${name(target)}`
        : `Roll back ${slug} in ${where} from ${name(from)} to ${name(target)}`,
      {
        project: slug,
        environment: plan.environment?.name ?? null,
        from,
        to: target,
        ...(plan.queueChanges ? { queueChanges: plan.queueChanges } : {}),
        ...(plan.archived?.length ? { archived: plan.archived } : {}),
        ...(plan.automationsHidden ? { automationsHidden: true } : {}),
        withdrawn: plan.withdrawn ?? [],
        restored: plan.restored ?? [],
        ...(plan.goesLiveNext ? { goesLiveNext: heldBack(plan.goesLiveNext) } : {}),
        note: plan.note,
        next: [again],
      },
      ['note']
    ),
    { next: [again] }
  );
  if (!ok) return;

  // Only the plan that was confirmed: by now another build may be live, and "the previous one" would undo
  // somebody else's rollback. An older server refuses the field, so it goes only to one that knows it.
  let done: Rollback;
  try {
    done = (
      await postStep<Rollback>(client, path, {
        ...body,
        ...(plan.undo === undefined ? {} : { planned }),
      })
    ).body;
  } catch (err) {
    // Somebody else made the release asked for live after the plan.
    if (serverCode(err) === 'already_live' && to) return emitAlreadyLive(to);
    if (serverCode(err) === 'plan_changed') throw planChanged(err);
    throw err;
  }
  const url = releasesUrl(baseUrl, slug);
  const withdrawn = done.withdrawn ?? [];
  const restored = done.restored ?? [];
  emitChange(
    {
      project: slug,
      environment: done.environment?.name ?? null,
      from,
      to: {
        ...target,
        release: done.release ?? target.release,
        commit: done.to.commit,
        buildId: done.to.id,
      },
      status: 'live',
      ...(done.queueChanges ? { queueChanges: done.queueChanges } : {}),
      ...(done.automationsHidden ? { automationsHidden: true } : {}),
      withdrawn,
      restored,
      ...(done.goesLiveNext ? { goesLiveNext: heldBack(done.goesLiveNext) } : {}),
      url,
    },
    {
      changed: true,
      message: `${slug} runs ${name(target)} in ${where} again${withdrawn.length ? `; withdrew ${withdrawn.join(', ')}` : ''}${restored.length ? `; restored ${restored.join(', ')}` : ''}. ${done.goesLiveNext ? `The push ${short(done.goesLiveNext.commit)} goes live next, once its build succeeds. ` : ''}Git did not change.`,
      url,
      next: [nextCommand(ctx, ['status']), nextCommand(ctx, ['releases', 'list'])],
    }
  );
}
