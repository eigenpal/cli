/**
 * `eigenpal eval <automation>[@<version>]`: one experiment over the dataset
 * examples, on the local source (a draft) or on what is
 * live or released. Waits by default, reports passed and failed examples, and
 * compares with a baseline (default: the newest finished experiment of what
 * was live).
 *
 * Dataset examples of the local folder reach the server through the dataset
 * manifest upload (CLI_SPEC 12, S7), which lane D adds through
 * `evalHooks.localDataset`. Without it they are not run, and the command says
 * so. The dataset folder is the eval suite; `--example` picks some of it.
 */
import type { DiscoveredAutomation } from '@eigenpal/types';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pinnedTarget } from '../../../evals/experiment';
import {
  CliError,
  emitStarted,
  newPipedClock,
  pipedNowLine,
  progress,
  progressEvent,
  resolveContext,
  rideOutOutage,
  scopedNext,
  setExitCode,
  setInterruptNote,
  setNdjsonProgress,
  timeoutOf,
  warning,
  warningFirst,
  withPipedWait,
  type HandlerContext,
  type PipedClock,
  type ResolvedContext,
} from '../../../kernel';
import { ApiError, isServerUnavailable, type ApiClient } from '../../../lib/client';
import { publicKind, resolveLocalAutomation } from '../../../lib/local-automations';
import { experimentNext, renderExperiment } from './experiment-handlers';
import {
  baselineSummary,
  experimentPath,
  findBaseline,
  followExperiment,
  loadExperiment,
  withPendingRuns,
  type LoadedExperiment,
} from './experiments';
import {
  checkRunText,
  evaluatorPlaceOf,
  liveAutomation,
  nameOfAutomationRef,
  namesPreview,
  prepareDraft,
  projectRepo,
  resolveRunTarget,
  splitVersion,
  type PreviewWait,
} from './start';
import {
  addEvaluator,
  experimentFinal,
  experimentView,
  NOT_CHECKED,
  nothingChecked,
  type NothingCheckedWhy,
} from './view';

type Obj = Record<string, unknown>;

export interface LocalDatasetArgs {
  client: ApiClient;
  resolved: ResolvedContext;
  root: string;
  automation: DiscoveredAutomation;
  /** The experiment's automation (see `isAutomationId`) and the draft it runs. */
  automationId: string;
  sourceRef: string;
  /** Example folder names under `<automation>/dataset/` to include. */
  examples: string[];
}

/**
 * Hooks other lanes fill. `localDataset` uploads the local dataset examples
 * for a draft experiment (S7) and returns the names to run them by.
 */
export const evalHooks: {
  localDataset: ((args: LocalDatasetArgs) => Promise<string[]>) | null;
} = { localDataset: null };

/** Folders under `<dir>/dataset/` that hold an input.json: the dataset examples. */
export function localDatasetExamples(root: string, dir: string): string[] {
  const dataset = join(root, dir, 'dataset');
  if (!existsSync(dataset)) return [];
  return readdirSync(dataset, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dataset, e.name, 'input.json')))
    .map((e) => e.name)
    .sort();
}

interface Planned {
  automationId: string;
  sourceRef: string | undefined;
  examples: string[] | undefined;
  automation: string;
  automationRecord: Obj | null;
}

async function planDraft(
  resolved: ResolvedContext,
  text: string,
  selected: string[],
  clock: PipedClock
): Promise<Planned> {
  const target = await resolveRunTarget(resolved, text);
  if (target.mode !== 'draft')
    throw new CliError(
      'not_a_project',
      'eigenpal eval of local source runs inside a project folder.',
      {
        hint: 'Run it inside the project folder, or name it <automation>@live to evaluate what is live.',
      }
    );
  const { repo, automation } = target;
  const { target: pinned } = await prepareDraft(resolved, target, clock);
  const { automationId, sourceRef } = pinnedTarget(pinned);
  const staged: string[] = [];
  const dataset = localDatasetExamples(repo.root, automation.dir).filter(
    (n) => selected.length === 0 || selected.includes(n)
  );
  if (dataset.length) {
    if (evalHooks.localDataset)
      staged.push(
        ...(await withPipedWait(
          evalHooks.localDataset({
            client: resolved.client,
            resolved,
            root: repo.root,
            automation,
            automationId,
            sourceRef,
            examples: dataset,
          }),
          (ms) =>
            `uploading ${dataset.length} dataset example${dataset.length === 1 ? '' : 's'} of ${automation.name}, ${Math.round(ms / 1000)}s`,
          Date.now,
          clock
        ))
      );
    else
      warning(
        'dataset_not_run',
        `${dataset.length} dataset example${dataset.length === 1 ? '' : 's'} in ${join(automation.dir, 'dataset')} ${dataset.length === 1 ? 'is' : 'are'} not run by this build of the CLI.`
      );
  }
  const missing = selected.filter((n) => !dataset.includes(n));
  if (missing.length)
    throw new CliError('not_found', `${automation.name} has no example ${missing.join(', ')}.`, {
      hint: `Examples are the folders of ${join(automation.dir, 'dataset')}.`,
      next: [`eigenpal automations get ${automation.name}`],
    });
  return {
    automationId,
    sourceRef,
    examples: staged,
    automation: automation.name,
    automationRecord: null,
  };
}

async function planLive(
  resolved: ResolvedContext,
  name: string,
  version: string | null,
  selected: string[],
  wait: PreviewWait
): Promise<Planned> {
  const detail = await liveAutomation(
    resolved.client,
    name,
    resolved.project?.slug ?? resolved.project?.ref ?? null,
    // A preview (`@<branch>`, `@<commit>`) is evaluated on its own preview, on its branch's examples:
    // a branch's once its newest commit is previewed.
    namesPreview(version) ? version : undefined,
    wait
  );
  return {
    automationId: String(detail.id),
    sourceRef: version && version !== 'live' ? version : undefined,
    examples: selected.length ? selected : undefined,
    automation: String(detail.name ?? name),
    automationRecord: detail,
  };
}

export async function evalHandler(ctx: HandlerContext): Promise<void> {
  const concurrency = typeof ctx.flags.concurrency === 'number' ? ctx.flags.concurrency : 5;
  if (concurrency < 1 || concurrency > 50)
    throw new CliError('invalid_value', '--concurrency must be between 1 and 50.', {
      hint: 'The default, 5, suits most automations.',
    });
  // An agent follows a long eval through one JSON event per line on stderr; stdout stays the result.
  setNdjsonProgress(ctx.flags.progress === 'ndjson');
  const resolved = await resolveContext(ctx, { needProject: true });
  // Piped (an agent's tool), one `waiting:` line 10s in and every 30s after, across every phase.
  const clock = newPipedClock();
  const client = resolved.client;
  const split = splitVersion(String(ctx.args.automation));
  const { version } = split;
  const name = await nameOfAutomationRef(resolved, split.name);
  const text = version === null ? name : `${name}@${version}`;
  checkRunText(name, version);
  const selected = (ctx.flags.example as string[]) ?? [];
  const repo = await projectRepo(resolved);
  // Outside a project folder (or for a name it does not hold), what is live is evaluated.
  const local = repo ? resolveLocalAutomation(repo, name) : undefined;
  const live = version !== null || !local;
  // What is evaluated, as failNothingToEvaluate names it: null for this clone as a draft.
  const evaluated = version ?? (local ? null : 'live');
  // A server that restarts mid-eval (HTTP 502/503/504) is ridden out, as a wait is (dogfood, 4 Dec):
  // every step before the wait asks again until --timeout, then says what to run again.
  const deadline = Date.now() + timeoutOf(ctx);
  const evalAgain = [`eigenpal eval ${text}`, ...selected.map((n) => `--example ${n}`)].join(' ');
  let plan: Planned;
  try {
    plan = await rideOutOutage(
      () =>
        live
          ? planLive(resolved, local?.name ?? name, version, selected, {
              timeoutMs: Math.max(0, deadline - Date.now()),
              root: repo?.root ?? null,
              again: evalAgain,
              clock,
            })
          : planDraft(resolved, text, selected, clock),
      { what: live ? `finding ${name}` : `building the draft of ${name}`, deadline }
    );
  } catch (err) {
    throw serverAway(err, 'Nothing was started yet.', [evalAgain]);
  }

  const recorded = plan.automationRecord?.kind;
  const kind = local ? publicKind(local) : typeof recorded === 'string' ? recorded : null;

  // No examples is a state of the automation, not a missing thing: not_checked (exit 4) with how to add one.
  if (plan.examples?.length === 0)
    failNothingToEvaluate(plan.automation, kind, repo?.root, local, evaluated);

  if (version === null && live)
    warningFirst('evaluates_live', testsLiveNotice(resolved, text, !!repo, selected));
  progress(
    `Evaluating ${plan.automation}${live ? (plan.sourceRef ? `@${plan.sourceRef}` : ' (live)') : ' (local source as a draft)'}`
  );
  let created: Obj;
  const startedAt = Date.now();
  try {
    created = await rideOutOutage(
      async () =>
        (await withPipedWait(
          client.post(experimentPath(plan.automationId), {
            ...(plan.examples ? { examples: plan.examples } : {}),
            ...(plan.sourceRef ? { version: plan.sourceRef } : {}),
            concurrency,
          }),
          (ms) => `starting the experiment of ${plan.automation}, ${Math.round(ms / 1000)}s`,
          Date.now,
          clock
        )) as Obj,
      {
        what: `starting the experiment of ${plan.automation}`,
        deadline,
        // Starting twice would run the dataset twice: first look for the experiment the failed attempt started.
        recover: () => experimentStartedSince(client, plan, live, startedAt),
      }
    );
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.status === 400 &&
      /no examples/i.test(`${err.message} ${JSON.stringify(err.body ?? null)}`)
    )
      failNothingToEvaluate(plan.automation, kind, repo?.root, local, evaluated, err.message);
    throw serverAway(
      err,
      `It may have started the experiment: see \`eigenpal experiments list --automation ${plan.automation} --limit 3\` before you run the eval again.`,
      [`eigenpal experiments list --automation ${plan.automation} --limit 3`, evalAgain]
    );
  }
  const id = String(created.id ?? '');
  if (!id)
    throw new CliError(
      'server_error',
      'The server started the experiment but did not say its id.',
      {
        hint: 'See the newest experiments with `eigenpal experiments list --limit 5`.',
      }
    );
  progress(`Started experiment ${id}; it waits for a worker, then runs each example.`);
  // The experiment outlives this command: say its id at once, and again if the command is stopped
  // (dogfood R9 B2: an agent's shell stopped the eval 20s after the start, before any line named it).
  const follow = `eigenpal experiments get ${id} --wait`;
  pipedNowLine(
    `started experiment ${id}; it keeps running if this command stops: ${follow}`,
    clock
  );
  setInterruptNote(
    `Experiment ${id} keeps running on the server. Follow it: ${follow}. Stop it: eigenpal experiments cancel ${id} --yes`
  );
  progressEvent('started', {
    experiment: id,
    automation: plan.automation,
    total: typeof created.total === 'number' ? created.total : (plan.examples?.length ?? null),
  });
  const base = {
    baseUrl: resolved.baseUrl,
    project: resolved.project?.slug ?? resolved.project?.ref ?? null,
  };
  // A draft's or preview's experiment is listed with its live automation. A workflow that was never live
  // has no page yet; an agent has one from its first draft.
  const ranLive = live && !namesPreview(version);
  let hasPage = ranLive || kind === 'agent';
  if (!hasPage) {
    try {
      const home = (await client.get(`/v1/experiments/${encodeURIComponent(id)}`)) as Obj;
      hasPage = typeof home.automationId === 'string' && home.automationId !== plan.automationId;
    } catch {
      // The link to its runs still opens the experiment.
    }
  }
  const loaded: LoadedExperiment = {
    automationId: plan.automationId,
    automation: plan.automationRecord,
    detail: { status: 'queued', ...created, id },
    ctx: {
      ...base,
      automation: plan.automation,
      kind,
      hasPage,
      pageId: kind === 'agent' && !ranLive ? plan.automationId : null,
    },
  };
  if (ctx.flags.wait === false) {
    const view = { ...experimentView(loaded.detail, loaded.ctx), baseline: null };
    return emitStarted(view, {
      next: [`eigenpal experiments get ${id} --wait`],
      human: renderExperiment,
    });
  }
  let followed: { detail: Obj; timedOut: boolean };
  try {
    let last = '';
    followed = await followExperiment(client, loaded, {
      timeoutMs: timeoutOf(ctx),
      pipedClock: clock,
      // One `progress` event each time the counts move (not every poll).
      onPoll: (detail, elapsedMs) => {
        const v = experimentView(detail, loaded.ctx);
        const done = typeof detail.completedCount === 'number' ? detail.completedCount : null;
        const event = {
          experiment: id,
          status: v.status,
          done,
          total: v.total,
          passed: v.passed,
          failed: v.failed,
          summary: v.summary,
        };
        const key = JSON.stringify(event);
        if (key === last) return;
        last = key;
        progressEvent('progress', { ...event, elapsedMs });
      },
    });
  } catch (err) {
    throw serverAway(err, `Experiment ${id} keeps running on the server.`, [
      `eigenpal experiments get ${id} --wait`,
    ]);
  }
  const { detail, timedOut } = followed;
  setInterruptNote(null);
  const view: Obj = experimentView(detail, loaded.ctx);
  view.baseline = null;
  if (timedOut) await withPendingRuns(client, detail, view);
  if (!timedOut) {
    try {
      const baselineId = await findBaseline(
        client,
        plan.automationId,
        id,
        typeof ctx.flags.baseline === 'string' ? ctx.flags.baseline : null
      );
      if (baselineId) {
        const before = await loadExperiment(client, baselineId, base);
        view.baseline = baselineSummary(view, experimentView(before.detail, before.ctx));
      }
    } catch (err) {
      if (typeof ctx.flags.baseline === 'string') throw err;
      warning(
        'baseline_unreadable',
        `Could not read the baseline: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  const finished = experimentFinal(view.status);
  const place = view.checked === false ? await evaluatorPlaceOf(resolved, plan.automation) : null;
  const next = timedOut
    ? [`eigenpal experiments get ${id} --wait`]
    : experimentNext(view, { kind, ...place });
  // The failed examples mix what was wrong before with what this version broke: the comparison tells them apart.
  const baseline = view.baseline as Obj | null;
  if ((baseline?.worse as string[] | undefined)?.length)
    next.push(`eigenpal experiments compare ${id} ${String(baseline!.id)}`);
  // Nothing checked is not a pass (F13, Timur): exit 4, code not_checked; the examples ran and are in `result`.
  if (finished && !timedOut && view.status === NOT_CHECKED)
    throw notChecked(view, plan.automation, 'no evaluator', next);
  if (finished && (Number(view.failed) > 0 || view.status !== 'succeeded')) setExitCode(1);
  emitStarted(view, { next, timedOut, human: renderExperiment });
}

/**
 * Said when nobody asked for `@live` and live is tested all the same: a check of a change in such a folder
 * passes or fails for what is live, whatever the change does. `automation` as it was typed: an id of another
 * project's automation would by its name find one of this project.
 */
function testsLiveNotice(
  resolved: ResolvedContext,
  automation: string,
  inProject: boolean,
  selected: readonly string[]
): string {
  const project = resolved.project?.slug ?? resolved.project?.ref ?? '<project>';
  const [why, local] = !resolved.root
    ? ['this is not a project folder', 'run it inside a clone of the project']
    : inProject
      ? [
          `this project folder has no automation ${automation}`,
          'run it in a clone that has its folder',
        ]
      : resolved.link
        ? [
            `this folder belongs to another project than ${project}`,
            `run it in a clone of ${project}`,
          ]
        : [
            'this folder is not linked to a project',
            `run \`eigenpal link ${project}\`, then the eval again`,
          ];
  const askForLive = [`eigenpal eval ${automation}@live`, ...selected.map((n) => `--example ${n}`)];
  return `This tests the live version of ${automation}, not your local files: ${why}. To test local files, ${local}. If you mean the live version, \`${scopedNext([askForLive.join(' ')])[0]}\` says so.`;
}

/**
 * An outage (HTTP 502/503/504, no connection) that outlasted --timeout: `server_unavailable` that says
 * where the eval stands and what to run when the server is back. Any other error passes through.
 */
function serverAway(err: unknown, where: string, next: string[]): unknown {
  if (!isServerUnavailable(err)) return err;
  const cause = err instanceof Error ? err.message : String(err);
  return new CliError(
    'server_unavailable',
    `The server did not answer until --timeout ran out (${cause}).`,
    {
      hint: `The server is restarting or overloaded. ${where} When it answers again, run next[0].`,
      next: scopedNext(next),
      status:
        typeof (err as { status?: unknown }).status === 'number'
          ? (err as { status: number }).status
          : null,
      cause: err,
    }
  );
}

/**
 * The experiment a start that met an outage may have created anyway: the newest one of this automation
 * created since the start (a minute of clock difference allowed) on the same version and examples.
 */
async function experimentStartedSince(
  client: ApiClient,
  plan: Planned,
  live: boolean,
  startedAt: number
): Promise<Obj | null> {
  const page = (await client.get(experimentPath(plan.automationId), {
    createdAfter: new Date(startedAt - 60_000).toISOString(),
    limit: '5',
  })) as { data?: Obj[] } | null;
  const found = startedExperimentIn(page?.data ?? [], plan, live);
  return found ? { ...found, id: String(found.id) } : null;
}

/**
 * Which listed experiment is the one this eval's start created. The list names what ran by its label, not
 * by the ref the start sent: a draft reads `source: draft` (its version is the label `draft`, never the
 * pinned build), a branch is a preview, a range resolves to a release. Only an exact release version is
 * compared as it was sent.
 */
export function startedExperimentIn(
  experiments: Obj[],
  plan: Pick<Planned, 'sourceRef' | 'examples'>,
  live: boolean
): Obj | undefined {
  const exactVersion =
    live && plan.sourceRef && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(plan.sourceRef)
      ? plan.sourceRef
      : null;
  return experiments.find(
    (e) =>
      (exactVersion ? e.version === exactVersion : true) &&
      (live
        ? Boolean(plan.sourceRef) || e.source === undefined || e.source === 'live'
        : e.source === undefined || e.source === 'draft') &&
      (plan.examples?.length ? e.runCount === plan.examples.length : true)
  );
}

/**
 * An eval that graded nothing (F13): the error `not_checked` (exit 4) whose message is the one sentence
 * "Nothing was checked: <automation> has <why>", whose next is the step that makes it gradable and the eval to
 * rerun, and whose `result` is the whole result (the examples that ran, with their runs). A person sees the
 * examples under the message.
 */
function notChecked(
  view: Obj,
  automation: string,
  why: NothingCheckedWhy,
  next: string[]
): CliError {
  const at = why.startsWith('no examples at ') ? why.slice('no examples at '.length) : null;
  const hint =
    why === 'no evaluator'
      ? `The examples ran, but ${automation} has no evaluator, so none was compared with expected.json. Add the evaluator (next[0]: the two calls, where they go and the file), then run the eval again.`
      : why === 'no live examples'
        ? `What is live has no examples of ${automation} yet: commit, push and release them first, or drop @live to evaluate this clone as a draft.`
        : at && namesPreview(at)
          ? `The preview of ${at} has no examples of ${automation}: commit them, push ${at}, then run the eval again, or drop @${at} to evaluate this clone as a draft.`
          : at
            ? `${at} has no examples of ${automation}: evaluate a newer release, or drop @${at} to evaluate this clone as a draft.`
            : `${automation} has no dataset examples: add an example (next[0]), commit it, then run the eval again.`;
  const rendered = renderExperiment(view).split('\n');
  // The first rendered line repeats the message; the Next line is the error's own.
  const detail =
    why === 'no evaluator'
      ? rendered
          .slice(1)
          .filter((line) => line && !line.startsWith('Next: '))
          .join('\n')
      : `  ${String(view.note ?? '')}`;
  return new CliError('not_checked', nothingChecked(automation, why), {
    hint,
    // Scoped here: the kernel resets the --project of a result before it prints an error.
    next: scopedNext(next),
    detail,
    data: { result: view },
  });
}

/** The result of an eval that had no example to run. */
function emptyResult(automation: string, summary: string, note: string): Obj {
  return {
    id: null,
    automation,
    status: NOT_CHECKED,
    checked: false,
    summary,
    ungraded: 0,
    passed: 0,
    failed: 0,
    total: 0,
    note,
    suspicions: [],
    examples: [],
    baseline: null,
    url: null,
  };
}

/** Whether a source file registers an evaluator (`.defineEvaluator(`); null when it cannot be read. */
function definesEvaluator(file: string): boolean | null {
  try {
    return /\.defineEvaluator\s*\(/.test(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * `eval` of an automation without examples: not_checked (exit 4) that says how to add one. `version` is
 * what was evaluated: null for this clone as a draft, `live`, a branch or commit preview, or a release.
 */
function failNothingToEvaluate(
  automation: string,
  kind: string | null,
  root: string | undefined,
  local: DiscoveredAutomation | undefined,
  version: string | null,
  /** The server's answer, which says why a preview has none (not pushed). */
  serverSays?: string
): never {
  const dataset = local ? join(local.dir, 'dataset') : `<${automation} folder>/dataset`;
  // Examples of this clone that what was evaluated (live, a preview, a release) does not hold yet.
  const here = version !== null && root && local ? localDatasetExamples(root, local.dir).length : 0;
  // Only an automation whose source defines no evaluator is told to add one (b-sonnet R8 #10).
  const evaluated = root && local ? definesEvaluator(join(root, local.entry)) : null;
  const evaluatorHint =
    evaluated === true
      ? ''
      : evaluated === false
        ? ` To grade it, the automation needs an evaluator: ${addEvaluator(kind)}.`
        : ` If it has no evaluator yet, ${addEvaluator(kind)}.`;
  const examples = `${automation}'s ${here} example${here === 1 ? '' : 's'} in ${dataset}`;
  // A branch or commit (or a release) is named as such, never as @live (dogfood R9 B1).
  const elsewhere = version !== null && version !== 'live' ? version : null;
  const preview = elsewhere !== null && namesPreview(elsewhere);
  // The server reads the branch at the preview's commit: its own words say what is missing there.
  const said = serverSays?.replace(/ \(request id: [^)]*\)$/, '') ?? '';
  // Only a reason ("No examples to run: ..."), never the bare words.
  const told = preview && /^No examples to run: /.test(said) ? said : null;
  const note = told
    ? told
    : !here
      ? `Nothing to evaluate${elsewhere ? ` at ${elsewhere}` : ''}: ${automation} has no dataset examples. Add an example: \`eigenpal datasets add --from-run <run>\` turns a run into one${root ? '' : ' (in a clone of the project)'}, or create ${dataset}/<name>/input.json and expected.json by hand; commit it, then run \`eigenpal eval ${automation}\` again.${evaluatorHint}`
      : preview
        ? `Nothing to evaluate in the preview of ${elsewhere}: ${examples} are not in it. Commit them, push ${elsewhere} and run \`eigenpal eval ${automation}@${elsewhere}\` again, or drop @${elsewhere} to evaluate the local source as a draft.`
        : elsewhere
          ? `Nothing to evaluate in ${elsewhere}: ${examples} are not in it. Drop @${elsewhere} to evaluate the local source as a draft.`
          : `Nothing to evaluate in what is live: ${examples} exist${here === 1 ? 's' : ''} only in this clone. Commit, push and release them (\`eigenpal release\`) first, or drop @live to evaluate the local source as a draft.`;
  // F12: next[0] is the exact step (drop the @, or the files to create), next[1] the eval to rerun.
  const next = here
    ? preview
      ? [`git push`, `eigenpal eval ${automation}@${elsewhere}`, `eigenpal eval ${automation}`]
      : [`eigenpal eval ${automation}`]
    : [
        `create ${dataset}/<example>/input.json and expected.json${root ? '' : ' in a clone of the project'}`,
        `eigenpal eval ${automation}`,
      ];
  const why: NothingCheckedWhy = elsewhere
    ? `no examples at ${elsewhere}`
    : here
      ? 'no live examples'
      : 'no examples';
  const summary = nothingChecked(automation, why);
  // Nothing graded never reads as a pass (F13): the error not_checked, exit 4, with the result in it.
  throw notChecked(emptyResult(automation, summary, note), automation, why, next);
}
