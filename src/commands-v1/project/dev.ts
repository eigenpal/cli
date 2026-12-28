/**
 * `eigenpal dev`: keep the local source synced to Studio as drafts while you
 * edit. Nothing live changes. On a terminal it prints a summary and what each
 * save changed; without one (or with --json) it prints one JSON object per line: `{ event, ... }`.
 */
import { ENV_TYPES_FILE, writeProjectEnvTypes } from '@eigenpal/project-compiler';
import { repositoryLink } from '@eigenpal/types';
import { watch, type FSWatcher } from 'node:fs';
import { hostname } from 'node:os';
import { basename, relative, sep } from 'node:path';
import pc from 'picocolors';
import { getProcessEnv } from '../../env';
import {
  CliError,
  defineCommand,
  emitLine,
  resolveContext,
  terminal,
  type HandlerContext,
} from '../../kernel';
import { flushWarnings, setExitCode, setInterruptHandler } from '../../kernel/output';
import { jsonFlagOf, jsonModeFor } from '../../kernel/run';
import { openBrowser } from '../../lib/browser';
import { ApiError } from '../../lib/client';
import { createDevRunFollower } from '../../lib/dev-runs';
import {
  DevSession,
  ignoredPath,
  sessionChanges,
  sessionWire,
  type SessionAutomation,
} from '../../lib/dev-session';
import { gitBranch, gitIgnored, gitOrigin } from '../../lib/git';
import { loadRepo, publicKind } from '../../lib/local-automations';
import { studioProject, studioUrl } from '../../lib/studio-url';
import { requireRepo } from './lib/local';
import { shouldOpenStudio } from './lib/open-studio';

const DEBOUNCE_MS = 300;
const HEARTBEAT_MS = 15_000;
/** How long a stop waits for the server; the server ends a session it no longer hears from by itself. */
const CLOSE_MS = 3_000;
/** How much of that a running rebuild may take, so the session is closed also while one uploads. */
const CLOSE_AFTER_BUILD_MS = 1_000;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
const RUNS_POLL_MS = 2_000;

export const dev = defineCommand({
  path: 'dev',
  sdk: { local: 'Serves the local source to the server over the dev-session protocol.' },
  lane: 'P',
  group: 'project',
  summary: 'Sync the local source as a draft while you edit; nothing live changes.',
  description:
    'Without a terminal it prints one JSON line per event (ready, synced, broken, fixed, added, removed, dataset_failed, dataset_synced, error, stopped). An automation whose dataset/ folder did not reach its draft is listed as dataset_not_synced, with the reason, instead of ready.',
  flags: [
    {
      name: 'name',
      type: 'string',
      value: '<name>',
      summary: 'Session name shown in Studio (default: host name)',
    },
    {
      name: 'open',
      type: 'boolean',
      summary: 'Open Studio, or --no-open (default: only in a terminal)',
    },
  ],
  examples: ['eigenpal dev', 'eigenpal dev --no-open', 'eigenpal dev --name review-session'],
  result: ['event', 'session', 'url', 'automations[]{kind,name,state,error}'],
  exitCodes: {
    0: 'stopped',
    4: 'not signed in: eigenpal auth login',
    5: 'not in a project: cd into one',
    130: 'interrupted',
  },
  confirm: 'reversible',
  content: true,
  seeAlso: ['eigenpal run <automation>', 'eigenpal status'],
  handler: runDev,
});

type AutomationView = {
  kind: string;
  name: string;
  state: string;
  error: string | null;
  /** Why its `dataset/` folder did not reach the draft; null when it did or there is none. */
  datasetError: string | null;
};

/** A draft that runs but whose dataset did not sync is `dataset_not_synced`, never `ready`. */
export function view(automations: readonly SessionAutomation[]): AutomationView[] {
  return automations.map((a) => ({
    kind: publicKind(a),
    name: a.name,
    state: a.error
      ? 'does_not_build'
      : !a.target
        ? 'no_draft'
        : a.evalError
          ? 'dataset_not_synced'
          : 'ready',
    error: a.error ? a.error.split('\n')[0]! : null,
    datasetError: a.evalError ? a.evalError.split('\n')[0]! : null,
  }));
}

function stateLabel(a: AutomationView): string {
  if (a.state === 'ready') return pc.green('ready');
  if (a.state === 'does_not_build') return pc.red('does not build');
  if (a.state === 'dataset_not_synced') return pc.red('dataset did not sync');
  return pc.yellow('no draft yet');
}

async function runDev(ctx: HandlerContext): Promise<void> {
  let repo = await requireRepo();
  // Drafts belong to a project: an unlinked clone is told to link it before anything is built or sent.
  const resolved = await resolveContext(ctx, { needProject: true });
  const { client, config } = resolved;
  const jsonLines = jsonModeFor(jsonFlagOf(ctx.argv ?? []), false, terminal().stdoutIsTTY);
  const say = (text: string) => {
    if (!jsonLines && !ctx.global.quiet) process.stderr.write(`${text}\n`);
  };
  const event = (name: string, data: Record<string, unknown>, human?: string) => {
    if (jsonLines) emitLine({ event: name, at: new Date().toISOString(), ...data });
    else if (human) say(human);
  };

  const sessionName = String(ctx.flags.name ?? '').trim() || hostname();
  if (sessionName.length > 100)
    throw new CliError('invalid_value', 'The session name is longer than 100 characters.', {
      hint: 'Pass a shorter --name.',
    });
  // The generated types follow the automations, as `check --fix` writes them.
  try {
    if (writeProjectEnvTypes(repo.root).changed)
      say(`Wrote ${ENV_TYPES_FILE}, the types of the project's automations: commit it.`);
  } catch {
    // Types are a convenience; the session works without them.
  }
  const session = new DevSession({ config, client });
  say(pc.dim(`Building ${repo.automations.length} automations...`));
  let { automations } = await session.build(repo);
  // This command ends only when it is stopped, so a warning of a build is shown now.
  flushWarnings();

  const body = () => ({
    name: sessionName,
    repository: basename(repo.root),
    repositoryUrl: repositoryLink(gitOrigin(repo.root) ?? undefined)?.url ?? null,
    branch: gitBranch(repo.root),
    automations: sessionWire(automations),
  });
  let sessionId = ((await client.post('/api/dev-sessions', body())) as { id: string }).id;
  // Ctrl+C or a stop signal: exit 130 once the session is closed, as the exit code table says.
  const stopped = new Promise<void>((stop) =>
    setInterruptHandler(() => {
      setExitCode(130);
      stop();
    })
  );
  const sessionUrl = () =>
    studioUrl(
      config.baseUrl,
      studioProject(config),
      // The branch selector's Local option (`~` is never part of a Git branch name).
      `/automations?branch=${encodeURIComponent('~local')}&session=${encodeURIComponent(sessionId)}`
    );

  const summary = view(automations)
    .map(
      (a) =>
        `  ${pc.dim(a.kind.padEnd(10))}${a.name}  ${stateLabel(a)}${a.error || a.datasetError ? `\n    ${pc.dim((a.error ?? a.datasetError)!)}` : ''}`
    )
    .join('\n');
  event(
    'ready',
    { session: sessionId, url: sessionUrl(), automations: view(automations) },
    `${pc.bold('EigenPal dev')}  ${sessionName}\n${summary || pc.dim('  No automations yet: add <name>/workflow.ts, agent.ts, parser.ts or extractor.ts.')}\n\n  ${pc.bold('Studio')}  ${sessionUrl()}\n  ${pc.dim('Watching for changes. Press Ctrl+C to stop.')}`
  );
  const open = ctx.flags.open as boolean | undefined;
  if (
    shouldOpenStudio(open, {
      interactive: terminal().stdinIsTTY && terminal().stdoutIsTTY,
      ci: !!getProcessEnv().CI,
    })
  )
    openBrowser(sessionUrl());

  let offline = false;
  let stopping = false;
  let reopening: Promise<void> = Promise.resolve();
  const reopen = () => (stopping ? reopening : (reopening = openAgain()));
  const openAgain = async () => {
    sessionId = ((await client.post('/api/dev-sessions', body())) as { id: string }).id;
    event(
      'reconnected',
      { session: sessionId, url: sessionUrl() },
      `Reconnected to Studio: ${sessionUrl()}`
    );
  };
  const heartbeat = setInterval(() => {
    client
      .post(`/api/dev-sessions/${sessionId}/heartbeat`)
      .then(() => {
        if (offline) event('online', {}, pc.green('Back online'));
        offline = false;
      })
      .catch(async (err: unknown) => {
        if (err instanceof ApiError && err.status === 404) {
          await reopen().catch((e: unknown) =>
            event(
              'error',
              { message: String(e) },
              pc.yellow(`Could not reopen the Studio session; retrying in 15s`)
            )
          );
          return;
        }
        if (!offline)
          event(
            'offline',
            { url: config.baseUrl },
            pc.yellow(`Cannot reach ${config.baseUrl}; retrying every 15s`)
          );
        offline = true;
      });
  }, HEARTBEAT_MS);

  // Runs of this session's drafts print their steps on a terminal.
  const follower = jsonLines ? null : createDevRunFollower(client, () => automations);
  const following = follower ? setInterval(() => void follower.tick(), RUNS_POLL_MS) : null;

  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let building: Promise<void> = Promise.resolve();
  const rebuild = () => {
    building = building.then(async () => {
      if (pending.size === 0) return;
      const saved = [...pending];
      pending.clear();
      const ignored = gitIgnored(repo.root, saved);
      const changed = saved.filter((path) => !ignored.has(path));
      if (changed.length === 0) return;
      try {
        repo = (await loadRepo(repo.root)) ?? repo;
        const result = await session.build(repo, changed);
        flushWarnings();
        const before = automations;
        automations = result.automations;
        if (result.uploaded.length > 0)
          event(
            'synced',
            { automations: result.uploaded },
            `${pc.green('✓')} Synced ${result.uploaded.join(', ')}`
          );
        for (const change of sessionChanges(before, automations)) {
          const a = change.automation;
          const kind = publicKind(a);
          const label = `${kind} ${a.name}`;
          const data = { automation: a.name, kind, error: a.error ?? null };
          if (change.type === 'broken')
            event(
              'broken',
              data,
              `${pc.red('✗')} ${label} does not build\n    ${pc.dim(a.error ?? '')}`
            );
          else if (change.type === 'fixed')
            event('fixed', data, `${pc.green('✓')} ${label} builds again`);
          else if (change.type === 'added') event('added', data, `${pc.green('✓')} Found ${label}`);
          else if (change.type === 'dataset_failed')
            event(
              'dataset_failed',
              { automation: a.name, kind, error: a.evalError ?? null },
              `${pc.red('✗')} ${label}: the dataset did not sync\n    ${pc.dim(a.evalError ?? '')}`
            );
          else if (change.type === 'dataset_synced')
            event(
              'dataset_synced',
              { automation: a.name, kind, error: null },
              `${pc.green('✓')} ${label}: the dataset synced again`
            );
          else event('removed', data, `${label} was removed`);
        }
        if (JSON.stringify(automations) === JSON.stringify(before)) return;
        try {
          await client.patch(`/api/dev-sessions/${sessionId}`, {
            automations: sessionWire(automations),
          });
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) await reopen();
          else throw err;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        event('error', { message }, `${pc.red('✗')} ${message}`);
      }
    });
  };

  const watcher: FSWatcher = watch(repo.root, { recursive: true }, (_e, file) => {
    if (!file) return;
    const path = relative(repo.root, `${repo.root}${sep}${file}`).split(sep).join('/');
    if (ignoredPath(path)) return;
    pending.add(path);
    clearTimeout(timer);
    timer = setTimeout(rebuild, DEBOUNCE_MS);
  });

  await stopped;
  stopping = true;
  watcher.close();
  clearInterval(heartbeat);
  if (following) clearInterval(following);
  clearTimeout(timer);
  const close = async () => {
    // A session that is being reopened has a new id: that one is closed.
    await Promise.race([Promise.allSettled([building, reopening]), wait(CLOSE_AFTER_BUILD_MS)]);
    // An expired session is already gone.
    await client.delete(`/api/dev-sessions/${sessionId}`).catch(() => undefined);
  };
  // The requests keep the process alive while it waits; after that one that hangs must not.
  await Promise.race([close(), wait(CLOSE_MS)]);
  setTimeout(() => process.exit(130), 500).unref();
  event(
    'stopped',
    { session: sessionId },
    'Disconnected from Studio. Runs you started keep their drafts.'
  );
}
