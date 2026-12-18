import {
  CliError,
  confirm,
  defineCommand,
  DRY_RUN,
  emitChange,
  NO_WAIT,
  resolveContext,
  TIMEOUT,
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
    'url',
    'next[]',
  ],
  exitCodes: {
    0: 'rolled back, or that release is live already (or the plan, with --dry-run)',
    2: 'needs --yes without a terminal, or an environment given as the version: use --env',
    4: 'not allowed by the release rules: ask an organization admin',
    5: 'no such release: eigenpal releases list',
    6: 'nothing earlier to go back to',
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
  note?: string;
  release?: string | null;
  withdrawn?: string[];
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

  let plan: Rollback;
  try {
    plan = (await postStep<Rollback>(client, path, { ...body, dryRun: true })).body;
  } catch (err) {
    if (serverCode(err) === 'already_live' && to) {
      const slug = project.slug ?? project.ref;
      const url = releasesUrl(baseUrl, slug);
      emitChange(
        {
          project: slug,
          environment: ctx.global.env ?? null,
          from: null,
          to: { release: to, commit: null, buildId: null },
          status: 'live',
          withdrawn: [],
          url,
        },
        {
          changed: false,
          message: `${slug} ${to} is live already. Nothing changed.`,
          url,
          next: [nextCommand(ctx, ['status'])],
        }
      );
      return;
    }
    throw err;
  }
  if (plan.refusal)
    throw new CliError('forbidden', plan.refusal, {
      hint: "The organization's release rules do not let you roll back. Ask an organization admin.",
    });
  const slug = plan.project.slug;
  const where = plan.environment?.label ?? 'this environment';
  // Release numbers of the two builds, from the release list (no Git host calls).
  const releases = await getJson<{ data?: ProjectRelease[] }>(
    client,
    projectPath(project.ref, '/releases')
  )
    .then((r) => r.data ?? [])
    .catch(() => [] as ProjectRelease[]);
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
  const name = (side: { release: string | null; commit: string }) =>
    side.release ?? short(side.commit);
  const again = nextCommand(ctx, [
    'rollback',
    ...(to ? [to] : []),
    ...(ctx.flags.keepRelease ? ['--keep-release'] : []),
    '--yes',
  ]);
  const ok = await confirm(
    ctx,
    planOf(
      `Roll back ${slug} in ${where} from ${name(from)} to ${name(target)}`,
      {
        project: slug,
        environment: plan.environment?.name ?? null,
        from,
        to: target,
        ...(plan.queueChanges ? { queueChanges: plan.queueChanges } : {}),
        withdrawn: plan.withdrawn ?? [],
        note: plan.note,
        next: [again],
      },
      ['note']
    )
  );
  if (!ok) return;

  const done = (await postStep<Rollback>(client, path, body)).body;
  const url = releasesUrl(baseUrl, slug);
  const withdrawn = done.withdrawn ?? [];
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
      withdrawn,
      url,
    },
    {
      changed: true,
      message: `${slug} runs ${name(target)} in ${where} again${withdrawn.length ? `; withdrew ${withdrawn.join(', ')}` : ''}. Git did not change.`,
      url,
      next: [nextCommand(ctx, ['status']), nextCommand(ctx, ['releases', 'list'])],
    }
  );
}
