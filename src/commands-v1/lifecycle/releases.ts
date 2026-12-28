import { hiddenItemsText, scoreLabel } from '@eigenpal/types';
import {
  CliError,
  confirm,
  defineCommand,
  DRY_RUN,
  emitChange,
  emitList,
  emitRecord,
  isJson,
  LIST_FLAGS,
  offsetSource,
  paginate,
  readValue,
  resolveContext,
  warning,
  type HandlerContext,
} from '../../kernel';
import {
  exactVersion,
  getJson,
  liveIn,
  nextCommand,
  postStep,
  projectPath,
  projectStatus,
  releasesUrl,
  serverCode,
  short,
  type EnvironmentStatus,
  type ProjectRelease,
} from './lib/shared';

const VERSION_ARG = { name: 'version', summary: 'Release number (1.8.0)', required: true };

export const releasesList = defineCommand({
  path: 'releases list',
  sdk: { op: 'projects.releases.list', also: ['projects.status'] },
  lane: 'L',
  group: 'records',
  summary: 'The releases of the project, newest first, with where each is live.',
  flags: [...LIST_FLAGS],
  examples: [
    'eigenpal releases list',
    'eigenpal releases list --limit 5',
    'eigenpal releases list --all',
  ],
  result: [
    'items[]{id,version,tag,commit,createdAt,origin,by,withdrawn,liveIn[],url}',
    'nextCursor',
  ],
  exitCodes: { 0: 'listed', 5: 'no project: pass --project' },
  confirm: 'read',
  seeAlso: ['eigenpal releases get <version>', 'eigenpal release'],
  handler: runList,
});

export const releasesGet = defineCommand({
  path: 'releases get',
  sdk: { op: 'projects.releases.get', also: ['projects.status'] },
  lane: 'L',
  group: 'records',
  summary: 'A release: the commit, build, notes, automations, eval scores and where it is live.',
  description:
    'evals lists the eval results recorded when the release went live: per workflow and per agent, the experiment that ran its dataset on the live version, with passed, failed, errored and the average score (`eigenpal experiments get <experimentId>` shows each example). One not listed ran no eval at that build: it has no dataset (an agent also needs an evaluator), it was unchanged since an earlier build (those results stand), or it reads project variables that were not set yet. While the experiment runs its counts grow.',
  args: [VERSION_ARG],
  examples: [
    'eigenpal releases get 1.8.0',
    'eigenpal releases get 1.8.0 --env prod',
    'eigenpal releases get 1.8.0 --json',
  ],
  result: [
    'id',
    'version',
    'tag',
    'commit',
    'buildId',
    'origin',
    'by',
    'createdAt',
    'createdBy',
    'notes',
    'queues[]',
    'automations[]',
    'hidden[]{kind,count,removed}',
    'evals[]{automation,kind,experimentId,state,total,completed,passed,failed,errored,avgScore,summary}',
    'liveIn[]',
    'withdrawn',
    'url',
  ],
  exitCodes: {
    0: 'shown',
    2: 'not a release number',
    5: 'no such release: eigenpal releases list',
  },
  confirm: 'read',
  seeAlso: ['eigenpal promote <version>', 'eigenpal releases list'],
  handler: runGet,
});

export const releasesWithdraw = defineCommand({
  path: 'releases withdraw',
  sdk: { op: 'projects.releases.withdraw', also: ['projects.releases.get'] },
  lane: 'L',
  group: 'records',
  summary: 'Withdraw a release so it is no longer promoted; what is live stays live.',
  description:
    'Version ranges such as ^1 skip a withdrawn release; its exact number still resolves (reruns, audits). Its tag stays in Git.',
  args: [VERSION_ARG],
  flags: [
    { name: 'reason', type: 'string', value: '<text|@file|->', summary: 'Why it is withdrawn' },
    DRY_RUN,
  ],
  examples: [
    'eigenpal releases withdraw 1.8.0 --dry-run',
    'eigenpal releases withdraw 1.8.0 --reason "Wrong limit" --yes',
    'eigenpal releases withdraw 1.8.0 --yes',
  ],
  result: ['version', 'withdrawn', 'reason', 'changed', 'url'],
  exitCodes: {
    0: 'withdrawn (or it was already)',
    2: 'needs --yes without a terminal',
    4: 'not allowed: ask an organization admin',
    5: 'no such release',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal releases restore <version>'],
  handler: (ctx) => change(ctx, 'withdraw'),
});

export const releasesRestore = defineCommand({
  path: 'releases restore',
  sdk: { op: 'projects.releases.restore', also: ['projects.releases.get', 'projects.status'] },
  lane: 'L',
  group: 'records',
  summary: 'Restore a withdrawn release.',
  args: [VERSION_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal releases restore 1.8.0 --dry-run',
    'eigenpal releases restore 1.8.0 --yes',
    'eigenpal releases restore 1.8.0 --yes --json',
  ],
  result: ['version', 'withdrawn', 'changed', 'url'],
  exitCodes: {
    0: 'restored (or it was not withdrawn)',
    2: 'needs --yes without a terminal',
    4: 'not allowed: ask an organization admin',
    5: 'no such release',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal releases list'],
  handler: (ctx) => change(ctx, 'restore'),
});

export const releasesCommands = [releasesList, releasesGet, releasesWithdraw, releasesRestore];

/** The environments, for `liveIn`; empty when the server cannot say (then the release's own flag answers for here). */
async function environmentsOf(
  client: Parameters<typeof projectStatus>[0],
  project: string
): Promise<EnvironmentStatus[]> {
  return projectStatus(client, project)
    .then((s) => s.environments)
    .catch(() => []);
}

/** Who made a release, as Studio's Releases card says it: the person, else where it came from. */
function releaseBy(release: Pick<ProjectRelease, 'createdByName' | 'origin'>): string {
  if (release.createdByName) return release.createdByName;
  if (release.origin === 'git') return 'tag pushed in Git';
  if (release.origin === 'promotion') return 'promotion';
  return release.origin;
}

function view(release: ProjectRelease, environments: EnvironmentStatus[], url: string) {
  return {
    id: release.id,
    version: release.version,
    tag: release.tag,
    commit: release.commit,
    buildId: release.buildId,
    origin: release.origin,
    notes: release.notes,
    createdAt: release.createdAt,
    createdBy: release.createdBy,
    // Who made it, as Studio shows it: the person, else where it came from.
    by: releaseBy(release),
    withdrawn: release.withdrawn,
    // One field says where it is live (`live` was the server's flag for one environment, and read as a
    // contradiction next to liveIn).
    liveIn: liveIn(release, environments),
    url,
  };
}

async function runList(ctx: HandlerContext): Promise<void> {
  const { client, baseUrl, project } = await resolveContext(ctx, { needProject: true });
  const ref = project!.ref;
  const slug = project!.slug ?? ref;
  const url = releasesUrl(baseUrl, slug);
  let all: ReturnType<typeof view>[] | undefined;
  const page = await paginate(
    ctx,
    offsetSource(async ({ limit, offset }) => {
      if (!all) {
        // The route answers every release at once; the CLI pages it (CLI_SPEC 6).
        const [list, environments] = await Promise.all([
          getJson<{ data?: ProjectRelease[] }>(client, projectPath(ref, '/releases')),
          environmentsOf(client, ref),
        ]);
        all = (list.data ?? []).map((r) => view(r, environments, url));
      }
      return { items: all.slice(offset, offset + limit), total: all.length };
    })
  );
  emitList(
    {
      ...page,
      items: page.items.map(
        ({ id, version, tag, commit, createdAt, origin, by, withdrawn, liveIn, url }) => ({
          id,
          version,
          tag,
          commit,
          createdAt,
          origin,
          by,
          withdrawn,
          liveIn,
          url,
        })
      ),
    },
    {
      noun: 'releases',
      columns: [
        { key: 'version', header: 'VERSION' },
        {
          key: 'liveIn',
          header: 'LIVE',
          // The environments it is live in under LIVE (`● dev, prod`), or nothing; "live in live" read
          // oddly for a project whose one environment is named live.
          format: (v: unknown) => (Array.isArray(v) && v.length ? `● ${v.join(', ')}` : ''),
        },
        { key: 'commit', header: 'COMMIT', format: (v: unknown) => short(String(v)) ?? '' },
        {
          key: 'createdAt',
          header: 'RELEASED',
          format: (v: unknown) =>
            String(v ?? '')
              .replace('T', ' ')
              .slice(0, 16),
        },
        { key: 'by', header: 'BY' },
        {
          key: 'withdrawn',
          header: 'STATE',
          format: (v: unknown) => (v ? 'withdrawn' : ''),
        },
      ],
    }
  );
}

function versionArg(ctx: HandlerContext): string {
  const raw = String(ctx.args.version ?? '');
  const exact = exactVersion(raw);
  if (!exact)
    throw new CliError('invalid_value', `Name the release by its number (X.Y.Z), not "${raw}".`, {
      hint: 'See the releases with `eigenpal releases list`.',
      next: [nextCommand(ctx, ['releases', 'list'])],
    });
  return exact;
}

async function getRelease(
  ctx: HandlerContext,
  client: Parameters<typeof getJson>[0],
  project: string,
  version: string
): Promise<ProjectRelease> {
  try {
    return await getJson<ProjectRelease>(client, projectPath(project, `/releases/${version}`));
  } catch (err) {
    const e = err as CliError;
    if (e.code === 'not_found')
      throw new CliError('not_found', `There is no release ${version} of this project here.`, {
        hint: 'See the releases with `eigenpal releases list`.',
        next: [nextCommand(ctx, ['releases', 'list'])],
        status: e.status,
        requestId: e.requestId,
      });
    throw e;
  }
}

async function runGet(ctx: HandlerContext): Promise<void> {
  const version = versionArg(ctx);
  const { client, baseUrl, project } = await resolveContext(ctx, { needProject: true });
  const ref = project!.ref;
  const [release, environments] = await Promise.all([
    getRelease(ctx, client, ref, version),
    environmentsOf(client, ref),
  ]);
  const record = {
    ...view(release, environments, releasesUrl(baseUrl, project!.slug ?? ref)),
    // Every workflow and agent of the build, `changed` since the release numbered before it;
    // null from a server that does not list them.
    ...(release.queues?.length ? { queues: release.queues } : {}),
    ...(release.hidden ? { hidden: release.hidden } : {}),
    automations: release.automations ?? null,
    // The eval results recorded when it went live (dogfood R7 #31); null from a server that does not say.
    evals:
      release.evals?.map((item) => ({
        ...item,
        kind: item.kind ?? 'workflow',
        // The score in plain words: what passed of what was scored, and what errored unscored.
        summary: evalSummary(item),
      })) ?? null,
  };
  const automationLine = (items: typeof record.automations) =>
    items === null
      ? 'not known: this server does not say'
      : [
          ...items.map(
            (a) =>
              `${a.name} (${a.kind}${a.removed ? ', removed' : a.added ? ', new' : a.changed ? ', changed' : ''})`
          ),
          ...(release.hidden ? [`${hiddenItemsText(release.hidden)} you cannot open`] : []),
        ].join(', ') || 'none';
  const evalLines = (items: typeof record.evals) =>
    items === null
      ? 'not known: this server does not say'
      : items.length
        ? items.map((e) => `${e.automation}: ${e.summary} (${e.experimentId})`).join('; ')
        : release.hidden?.some((item) => item.kind !== 'queue')
          ? 'none that you can open'
          : 'none recorded for this build (no dataset, or unchanged since an earlier build)';
  // A person reads the automations and evals as one line each; JSON keeps the lists.
  emitRecord(
    isJson()
      ? record
      : {
          ...record,
          automations: automationLine(record.automations),
          evals: evalLines(record.evals),
        },
    {
      title: `Release ${release.version}`,
      fields: [
        ['tag', 'tag'],
        ['commit', 'commit'],
        ['build', 'buildId'],
        ['released', 'createdAt'],
        ['by', 'by'],
        ['notes', 'notes'],
        ['automations', 'automations'],
        ['evals', 'evals'],
        ['live in', 'liveIn'],
        ['withdrawn', 'withdrawn'],
        ['url', 'url'],
      ],
    }
  );
}

/** `9 of 9 passed, average score 0.97`, `running: 4 of 12 done`, with errored runs named. */
function evalSummary(e: {
  state: string;
  total: number;
  completed: number;
  passed: number;
  failed: number;
  errored: number;
  avgScore: number | null;
}): string {
  if (e.completed < e.total) return `${e.state}: ${e.completed} of ${e.total} done`;
  // An errored run did not pass and is 0 in the average, as on the experiment.
  const graded = e.passed + e.failed + e.errored;
  return `${e.passed} of ${graded} passed${e.avgScore !== null ? `, average score ${scoreLabel(e.avgScore)}` : ''}${e.errored ? `, ${e.errored} errored (counted as 0)` : ''}`;
}

async function change(ctx: HandlerContext, verb: 'withdraw' | 'restore'): Promise<void> {
  const version = versionArg(ctx);
  const { client, baseUrl, project } = await resolveContext(ctx, { needProject: true });
  const ref = project!.ref;
  const slug = project!.slug ?? ref;
  const url = releasesUrl(baseUrl, slug);
  // The release as it is now: an unknown number is refused before anything is asked.
  const current = await getRelease(ctx, client, ref, version);
  // Withdrawn by a rollback only: a person can still withdraw it, so undoing the rollback keeps it so.
  const byRollback = current.withdrawn?.reason === 'rolled_back';
  const already =
    verb === 'withdraw' ? current.withdrawn !== null && !byRollback : current.withdrawn === null;
  const reason =
    typeof ctx.flags.reason === 'string'
      ? readValue(ctx.flags.reason).trim() || undefined
      : undefined;
  const result = (r: ProjectRelease) => ({
    version: r.version,
    withdrawn: r.withdrawn,
    ...(verb === 'withdraw' ? { reason: r.withdrawn?.reason ?? null } : {}),
    url,
  });
  const nothing = () =>
    emitChange(result(current), {
      changed: false,
      message:
        verb === 'withdraw'
          ? `${slug} ${version} is withdrawn already. Nothing changed.`
          : `${slug} ${version} is not withdrawn. Nothing changed.`,
      url,
    });
  if (already && ctx.flags.dryRun !== true) return nothing();
  const ok = await confirm(ctx, {
    summary: verb === 'withdraw' ? `Withdraw ${slug} ${version}` : `Restore ${slug} ${version}`,
    project: slug,
    version,
    tag: current.tag,
    effect: already
      ? 'Nothing: it is so already.'
      : verb === 'withdraw' && byRollback
        ? 'A rollback withdrew it already; it now stays withdrawn when that rollback is undone.'
        : verb === 'withdraw'
          ? `Ranges such as ^${version.split('.')[0]} skip it from then on; the exact number still resolves. What is live stays live.`
          : 'Ranges match it again.',
    ...(verb === 'withdraw' ? { reason: reason ?? null } : {}),
    next: [
      nextCommand(ctx, [
        'releases',
        verb,
        version,
        ...(reason ? ['--reason', reason] : []),
        '--yes',
      ]),
    ],
  });
  if (!ok) return;
  if (reason)
    warning(
      'reason_not_recorded',
      'The server records no reason text yet; the release is marked withdrawn.'
    );
  let done: ProjectRelease;
  try {
    done = (
      await postStep<ProjectRelease>(
        client,
        projectPath(ref, `/releases/${version}/${verb}`),
        reason ? { reason } : {}
      )
    ).body;
  } catch (err) {
    if (serverCode(err) === `${verb}_unchanged`) return nothing();
    throw err;
  }
  // Promote only where an environment follows this one, as after `eigenpal release`.
  const environments = verb === 'restore' ? await environmentsOf(client, ref) : [];
  const here = environments.findIndex((env) => env.current);
  const promotes = here >= 0 && here + 1 < environments.length;
  emitChange(result(done), {
    changed: true,
    message: `${verb === 'withdraw' ? 'Withdrew' : 'Restored'} ${slug} ${done.version}.`,
    url,
    next:
      verb === 'withdraw'
        ? [nextCommand(ctx, ['releases', 'restore', version])]
        : [
            nextCommand(
              ctx,
              promotes ? ['promote', version, '--dry-run'] : ['releases', 'get', version]
            ),
          ],
  });
}
