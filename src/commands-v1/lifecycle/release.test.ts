import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeServer, type FakeServer } from '../../kernel/testing';
import {
  cli,
  environment,
  projectClone,
  refusal,
  release,
  signedInHome,
  sparseProjectClone,
  statusBody,
  virtualClock,
} from './lib/fake.testing';

const BRANCH = 'timur/limit-7500';
const RELEASES = '/v1/projects/finance-ops/releases';

let dev: FakeServer;
let home: { home: string; cleanup: () => void };
let dir: string;
let clone: ReturnType<typeof projectClone>;
let clockState: ReturnType<typeof virtualClock>;

beforeEach(() => {
  dev = fakeServer();
  home = signedInHome({ 'finance-dev': dev.url }, 'finance-dev');
  dir = mkdtempSync(join(tmpdir(), 'eigenpal-release-'));
  clone = projectClone(dir);
  clockState = virtualClock();
});

afterEach(() => {
  dev.close();
  home.cleanup();
  rmSync(dir, { recursive: true, force: true });
  clockState.restore();
});

/** Commit and push a verification queue on the release branch. */
function addQueue() {
  mkdirSync(join(clone.work, 'invoice-checks'));
  writeFileSync(
    join(clone.work, 'invoice-checks/queue.ts'),
    "import { createQueue } from '@eigenpal/automations';\nexport default createQueue({});\n"
  );
  clone.git('add', '.');
  clone.git('commit', '-q', '-m', 'add a queue');
  clone.git('push', '-q');
}

const branchRef = (over: Record<string, unknown> = {}) => ({
  name: BRANCH,
  head: clone.head(),
  trackedBranch: 'main',
  ahead: 1,
  behind: 0,
  ...over,
});

const planned = () => ({
  status: 'planned',
  version: '1.8.0',
  tag: 'v1.8.0',
  commit: null,
  buildId: null,
  automations: [{ name: 'payment-review', kind: 'workflow', changed: true }],
  branch: branchRef(),
  steps: ['merge', 'build', 'tag'],
  request: null,
});

const building = (buildStatus = 'running') => ({
  status: 202,
  headers: { 'Retry-After': '7' },
  body: {
    status: 'building',
    branch: branchRef(),
    commit: 'c0ffee1'.padEnd(40, '0'),
    build: { id: 'bld_9', status: buildStatus },
    request: null,
  },
});

/** The build gate: the branch head builds before anything merges. */
const verifying = (buildStatus = 'running') => ({
  status: 202,
  body: {
    status: 'verifying',
    branch: branchRef(),
    commit: clone.head(),
    build: { id: 'bld_8', status: buildStatus },
    request: null,
  },
});

const released = (changed = true) => ({
  status: changed ? 201 : 200,
  body: {
    status: 'released',
    version: '1.8.0',
    tag: 'v1.8.0',
    commit: 'c0ffee1'.padEnd(40, '0'),
    buildId: 'bld_9',
    automations: [{ name: 'payment-review', kind: 'workflow' }],
    release: release('1.8.0', { live: true, commit: 'c0ffee1'.padEnd(40, '0') }),
    changed,
    branch: branchRef(),
    request: null,
  },
});

/**
 * One answer of the server's release work as the operation a poll reads: released succeeds,
 * building and merging run, a refusal fails (approval_required waits for a person).
 */
async function asOperation(out: unknown): Promise<Record<string, unknown>> {
  const op = (
    state: string,
    step: Record<string, unknown>,
    extra: Record<string, unknown> = {}
  ) => ({
    id: 'pop_1',
    kind: 'release',
    state,
    project: { id: 'prj_1', slug: 'finance-ops' },
    steps: [{ at: '2026-12-02T10:00:00.000Z', detail: null, url: null, ...step }],
    result: null,
    error: null,
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    completedAt: null,
    ...extra,
  });
  if (out instanceof Response) {
    const {
      code,
      message,
      hint,
      issues: _issues,
      requestId: _id,
      ...details
    } = (await out.json()) as Record<string, unknown>;
    const error = { code, message, hint, details };
    return code === 'approval_required'
      ? op('waiting', { name: 'approval' }, { error })
      : op('failed', { name: 'failed' }, { error });
  }
  const body = (out as { body: Record<string, unknown> }).body;
  if (body.status === 'released') return op('succeeded', { name: 'released' }, { result: body });
  if (body.status === 'verifying')
    return op(
      'running',
      { name: 'verifying', detail: (body.build as { status?: string }).status },
      { result: { commit: body.commit, build: body.build } }
    );
  if (body.status === 'building')
    return op(
      'running',
      { name: 'building', detail: (body.build as { status?: string } | null)?.status ?? null },
      // The server names the commit it waits for (Dogfood R7 #38).
      { result: { commit: body.commit, build: body.build } }
    );
  return op('running', {
    name: 'merging',
    detail: body.waiting ?? 'host',
    url: (body.request as { url?: string } | null)?.url ?? null,
  });
}

/**
 * POST releases: the dry run gets the plan; the real call stores the operation (202, its first step)
 * and each poll of it reads the next of `steps`.
 */
function releaseRoute(steps: Array<() => unknown>, plan: () => unknown = planned) {
  let real = 0;
  const next = () => {
    const step = steps[Math.min(real, steps.length - 1)]!;
    real += 1;
    return asOperation(step());
  };
  dev.routes[`POST ${RELEASES}`] = async (call) =>
    call.body?.dryRun ? plan() : { status: 202, body: await next() };
  dev.routes[`GET ${RELEASES.replace('/releases', '/operations/pop_1')}`] = async () => ({
    body: await next(),
  });
}

/** Each step the server took: the POST that stored it, then each poll. */
const stepsRead = () => [
  ...dev.callsTo('POST', RELEASES).filter((c) => !c.body?.dryRun),
  ...dev.callsTo('GET', RELEASES.replace('/releases', '/operations/pop_1')),
];

const realCalls = () => dev.callsTo('POST', RELEASES).filter((c) => !c.body?.dryRun);
const run = (args: string[], tty = false) =>
  cli(['release', ...args, '--project', 'finance-ops'], { home: home.home, cwd: clone.work, tty });

describe('eigenpal release (branch form)', () => {
  test('one POST stores the release, polls of the operation follow it until it is tagged', async () => {
    releaseRoute([() => building('queued'), () => building(), () => released()]);
    dev.routes['GET /v1/projects/finance-ops/status'] = () =>
      statusBody({
        environments: [environment('dev', { current: true }), environment('staging')],
      });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      version: '1.8.0',
      tag: 'v1.8.0',
      project: 'finance-ops',
      commit: 'c0ffee1'.padEnd(40, '0'),
      buildId: 'bld_9',
      status: 'released',
      branch: BRANCH,
      trackedBranch: 'main',
      request: null,
      check: null,
      notes: null,
      automations: [{ name: 'payment-review', kind: 'workflow' }],
      note: null,
      url: `${dev.url}/finance-ops/settings?org=org_1#releases`,
      // Piped, nothing was printed while it waited: the document says what happened.
      waited: {
        durationMs: 10000,
        steps: [
          {
            atMs: 0,
            message: `Merged ${BRANCH} onto main; waiting until it is live...`,
          },
        ],
      },
      changed: true,
      // The next environment of the chain is named: one form, `promote <version> --to <env>`.
      next: [
        'eigenpal promote 1.8.0 --to staging --dry-run --project finance-ops',
        'eigenpal releases get 1.8.0 --project finance-ops',
      ],
      warnings: [],
    });
    // One POST, the planned number pinned; the server goes on by itself and the CLI only polls.
    // And the commit the plan showed, so a push in between is refused, not released.
    expect(realCalls().map((c) => c.body)).toEqual([
      { version: '1.8.0', branch: BRANCH, head: clone.head() },
    ]);
    expect(stepsRead()).toHaveLength(3);
    expect(clockState.slept).toEqual([5000, 5000]);
  });

  test('a server that does not know `head` is asked again without it', async () => {
    releaseRoute([() => released()]);
    const current = dev.routes[`POST ${RELEASES}`]!;
    dev.routes[`POST ${RELEASES}`] = (call) =>
      call.body?.head
        ? Response.json(
            {
              code: 'invalid_request',
              message: 'Unrecognized key: "head"',
              issues: [{ field: '<root>', message: 'Unrecognized key: "head"' }],
            },
            { status: 400 }
          )
        : current(call, 1);
    expect((await run(['patch', '--yes'])).exitCode).toBe(0);
    expect(realCalls().map((c) => 'head' in c.body!)).toEqual([true, false]);
  });

  test('released into the last environment, next never suggests a promote that cannot run', async () => {
    releaseRoute([() => released()]);
    // Dogfood R3 #15: `promote 1.0.0 --dry-run` answered "Live is the last environment".
    dev.routes['GET /v1/projects/finance-ops/status'] = () =>
      statusBody({
        environments: [environment('dev'), environment('live', { current: true })],
      });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ next: string[] }>().next).toEqual([
      'eigenpal releases get 1.8.0 --project finance-ops',
    ]);
  });

  test('--dry-run asks the server for the plan and changes nothing', async () => {
    releaseRoute([released]);
    const r = await run(['minor', '--dry-run', '--notes', 'Limit raised']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      plan: {
        // Not merged yet: the tag goes on the commit the release lands (a merge or squash commit); head is
        // what it lands. It goes live before any eval, and says how to see scores first (R7 #11, #22).
        summary: `Release finance-ops 1.8.0 from ${BRANCH} onto main (lands ${clone.head().slice(0, 7)} on main with a merge commit, or a squash commit where the repository allows only that; the tag goes on it). It builds the branch head first and merges only when that build passes (compile, type check, the \`eigenpal check\` rules); it does not wait for evals and goes live before any eval scores it (to see scores first, run \`eigenpal eval payment-review@${BRANCH}\` before releasing)`,
        project: 'finance-ops',
        version: '1.8.0',
        tag: 'v1.8.0',
        commit: null,
        head: clone.head(),
        buildId: null,
        branch: BRANCH,
        trackedBranch: 'main',
        aheadOfTracked: 1,
        behindTracked: 0,
        steps: ['merge', 'build', 'tag'],
        request: null,
        check: null,
        notes: 'Limit raised',
        size: 'minor',
        sizeReason: 'named on the command line',
        automations: [{ name: 'payment-review', kind: 'workflow', changed: true }],
        automationsFrom: 'build',
        queues: [],
        // Why commit and buildId are still null, in words (a person reads them instead of "-").
        pending: {
          commit: `the commit that lands ${clone.head().slice(0, 7)} on main (a merge commit, or a squash commit where the repository allows only that), made when the release merges`,
          buildId: 'the build of that commit',
        },
        blockedBy: null,
        next: ["eigenpal release minor --notes 'Limit raised' --yes --project finance-ops"],
      },
      applied: false,
      warnings: [],
    });
    expect(dev.callsTo('POST', RELEASES).map((c) => c.body)).toEqual([
      { version: 'minor', branch: BRANCH, notes: 'Limit raised', dryRun: true },
    ]);
  });

  // c-haiku, 4 Dec 2026: the first release's plan said its version next to size minor, which read as a conflict.
  test('--dry-run of the first release says it is 0.1.0 whatever the size', async () => {
    releaseRoute([released], () => ({ ...planned(), version: '0.1.0', tag: 'v0.1.0' }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const { plan } = r.json<{ plan: Record<string, string> }>();
    expect(plan.summary).toStartWith(
      `Release finance-ops 0.1.0 (the first release is 0.1.0 whatever the size) from ${BRANCH}`
    );
    expect(plan.version).toBe('0.1.0');
    expect(plan.sizeReason).toContain('minor after 0.1.0 is 0.2.0');
  });

  // 1.0.0 is a later release (major from 0.x), not a first release: no first-release note.
  test('--dry-run of 1.0.0 after 0.x releases names no first-release rule', async () => {
    releaseRoute([released], () => ({ ...planned(), version: '1.0.0', tag: 'v1.0.0' }));
    const r = await run(['major', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const { plan } = r.json<{ plan: Record<string, string> }>();
    expect(plan.summary).not.toContain('first release');
    expect(plan.sizeReason).toBe('named on the command line');
  });

  test('--dry-run warns when the branch rules leave the merge to a person, naming the rule', async () => {
    releaseRoute([released], () => ({
      ...planned(),
      steps: ['request', 'approval', 'build', 'tag'],
      approvalReason: 'the ruleset "Main" restricts updates to main',
    }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const message = `EigenPal may not merge ${BRANCH} into main: the ruleset "Main" restricts updates to main, so a person must approve and merge the request before it is released.`;
    expect(r.json()).toMatchObject({
      plan: { blockedBy: { code: 'approval_required', message } },
      warnings: [{ code: 'release_needs_approval', message }],
    });
  });

  test('--dry-run on a commit released already says so: nothing new is numbered', async () => {
    releaseRoute([released], () => ({
      ...planned(),
      version: '1.7.0',
      tag: 'v1.7.0',
      commit: 'c0ffee1'.padEnd(40, '0'),
      changed: false,
    }));
    const r = await run(['patch', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ plan: { summary: string } }>().plan.summary).toBe(
      'finance-ops 1.7.0 is released already: it numbers c0ffee1. Nothing new is numbered'
    );
  });

  test('--dry-run before the branch is built: automations from this clone, and what goes offline', async () => {
    // Dogfood R4 #3: the plan said `automations -` and nothing about the live starter it removed.
    clone.git('checkout', '-q', 'main');
    mkdirSync(join(clone.work, 'pass-through'));
    writeFileSync(join(clone.work, 'pass-through/workflow.ts'), 'export default {};\n');
    clone.git('add', '.');
    clone.git('commit', '-q', '-m', 'starter');
    clone.git('push', '-q', 'origin', 'main');
    clone.git('checkout', '-q', BRANCH);
    clone.git('merge', '-q', '--no-edit', 'main');
    clone.git('rm', '-q', '-r', 'pass-through');
    mkdirSync(join(clone.work, 'match'));
    writeFileSync(join(clone.work, 'match/workflow.ts'), 'export default {};\n');
    clone.git('add', '.');
    clone.git('commit', '-q', '-m', 'match instead of the starter');
    clone.git('push', '-q');
    releaseRoute([released], () => ({ ...planned(), automations: null }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const out = r.json<{
      plan: Record<string, unknown>;
      warnings: Array<{ code: string; message: string }>;
    }>();
    expect(out.plan.automations).toEqual([
      // New on this branch reads as new, as the server's own plan says it (dogfood R7 #36).
      { name: 'match', kind: 'workflow', changed: true, added: true },
      { name: 'pass-through', kind: 'workflow', changed: true, removed: true },
    ]);
    expect(out.plan.automationsFrom).toBe('source');
    // Dogfood R6 #15: a person reads one line, not a JSON object per automation.
    const human = await run(['minor', '--dry-run', '--no-json']);
    expect(human.stdout).toContain('match (workflow, new), pass-through (workflow, removed)');
    expect(human.stdout).not.toContain('{"name"');
    expect(out.warnings).toContainEqual({
      code: 'release_takes_offline',
      message: `This release takes pass-through offline: it is live now but not in ${BRANCH}. Runs, API calls, email routes and workflows that use it stop working.`,
    });
  });

  test('--dry-run when a newer push gets the number: this clone does not say what that holds', async () => {
    // On main, not in this branch.
    clone.git('checkout', '-q', 'main');
    mkdirSync(join(clone.work, 'newer'));
    writeFileSync(join(clone.work, 'newer/workflow.ts'), 'export default {};\n');
    clone.git('add', '.');
    clone.git('commit', '-q', '-m', 'newer');
    clone.git('push', '-q');
    const commit = clone.head();
    clone.git('checkout', '-q', BRANCH);
    releaseRoute([released], () => ({ ...planned(), commit, buildId: null, automations: null }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      plan: {
        commit,
        automations: null,
        queues: null,
        pending: {
          automations: `known once ${commit.slice(0, 7)} is built`,
          buildId: 'the build of that commit',
        },
      },
      warnings: [],
    });

    // Built, with an item this person cannot open: the server's list, not this clone's.
    const automations = [{ name: 'newer', kind: 'workflow', changed: true, added: true }];
    releaseRoute([released], () => ({
      ...planned(),
      ...{ commit, buildId: 'bld_9', automations, automationsHidden: true },
    }));
    expect((await run(['minor', '--dry-run'])).json()).toMatchObject({
      plan: { automations, automationsHidden: true, queues: [] },
      warnings: [],
    });
  });

  test('--dry-run says an extractor is one, and lists the verification queues', async () => {
    mkdirSync(join(clone.work, 'invoice'));
    writeFileSync(
      join(clone.work, 'invoice/extractor.ts'),
      "import { createExtractor } from '@eigenpal/automations';\nexport default createExtractor({});\n"
    );
    addQueue();
    releaseRoute([released], () => ({ ...planned(), automations: null }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const { plan } = r.json<{ plan: Record<string, unknown> }>();
    expect(plan.automations).toContainEqual({
      name: 'invoice',
      kind: 'extractor',
      changed: true,
      added: true,
    });
    expect(plan.queues).toEqual(['invoice-checks']);
    expect(plan.queueChanges).toEqual([{ name: 'invoice-checks', change: 'added' }]);
  });

  test('--dry-run of a project of queues alone: no empty-build warning and no eval to run', async () => {
    addQueue();
    releaseRoute([released], () => ({
      ...planned(),
      automations: [{ name: 'pass-through', kind: 'workflow', changed: true, removed: true }],
      queueChanges: [{ name: 'invoice-checks', change: 'added' }],
    }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const out = r.json<{
      plan: { queues: string[]; summary: string };
      warnings: Array<{ code: string }>;
    }>();
    expect(out.plan.queues).toEqual(['invoice-checks']);
    expect(out.warnings.map((w) => w.code)).toContain('release_takes_offline');
    expect(out.plan).toMatchObject({ queueChanges: [{ name: 'invoice-checks', change: 'added' }] });
    expect(out.plan.summary).not.toContain('eigenpal eval');
    expect(out.warnings.map((w) => w.code)).not.toContain('release_holds_no_automations');
  });

  test('--dry-run of a branch with no workflow or agent warns that nothing will run', async () => {
    releaseRoute([released], () => ({ ...planned(), automations: [] }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ warnings: Array<{ code: string }> }>().warnings.map((w) => w.code)).toContain(
      'release_holds_no_automations'
    );
  });

  test('--dry-run says how much the release covers that the caller cannot open, without a name', async () => {
    const hidden = [
      { kind: 'workflow', count: 2 },
      { kind: 'queue', count: 1 },
    ];
    releaseRoute([released], () => ({ ...planned(), automations: [], hidden }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const warned = r.json<{
      plan: { hidden: unknown };
      warnings: Array<{ code: string; message: string }>;
    }>();
    const { plan, warnings } = warned;
    expect(plan.hidden).toEqual(hidden);
    expect(warnings.map((w) => w.code)).not.toContain('release_holds_no_automations');
    expect(warnings.find((w) => w.code === 'release_covers_hidden_items')?.message).toContain(
      'This release also covers 2 workflows and 1 review queue that the plan does not name'
    );

    // All of them removed: the build itself is empty.
    releaseRoute([released], () => ({
      ...planned(),
      automations: [],
      hidden: [{ kind: 'workflow', count: 2, removed: 2 }],
    }));
    const empty = (await run(['minor', '--dry-run'])).json<typeof warned>();
    expect(
      empty.warnings.find((w) => w.code === 'release_holds_no_automations')?.message
    ).toContain('does not put a build with none live while others are live');
  });

  test('--dry-run of an empty branch while only what the clone cannot name is live: the build is refused', async () => {
    // The tracked branch is empty already (its build was refused), so this clone names nothing.
    type Plan = {
      plan: Record<string, unknown>;
      warnings: Array<{ code: string; message: string }>;
    };
    const planOf = async (contents: object) => {
      releaseRoute([released], () => ({ ...planned(), ...contents }));
      return (await run(['minor', '--dry-run'])).json<Plan>();
    };
    const emptyWarning = (out: Plan) =>
      out.warnings.find((w) => w.code === 'release_holds_no_automations')?.message;

    const hidden = [{ kind: 'workflow', count: 2, removed: 2 }];
    const closed = await planOf({ automations: null, automationsHidden: true, hidden });
    expect(closed.plan).toMatchObject({ hidden, automationsHidden: true });
    expect(emptyWarning(closed)).toContain('while others are live');

    // One the server names stays named.
    const seen = await planOf({
      automations: [{ name: 'old-one', kind: 'workflow', changed: true, removed: true }],
      automationsHidden: true,
      hidden,
    });
    expect(seen.plan.automations).toContainEqual(expect.objectContaining({ name: 'old-one' }));
    expect(emptyWarning(seen)).toContain('while old-one is live');

    // Queues alone: the server refuses that build too, whether or not the caller opens them.
    for (const queues of [
      { hidden: [{ kind: 'queue', count: 1, removed: 1 }] },
      { queueChanges: [{ name: 'checks', change: 'deleted' }] },
    ])
      expect(emptyWarning(await planOf({ automations: [], queues: [], ...queues }))).toContain(
        'while others are live'
      );

    // A branch that holds something is not empty; what goes offline is still counted.
    mkdirSync(join(clone.work, 'match'));
    writeFileSync(join(clone.work, 'match/workflow.ts'), 'export default {};\n');
    clone.git('add', '.');
    clone.git('commit', '-q', '-m', 'match');
    clone.git('push', '-q');
    const held = await planOf({
      automations: null,
      automationsHidden: true,
      hidden: [{ kind: 'workflow', count: 2, removed: 1 }],
    });
    expect(held.plan.hidden).toEqual([{ kind: 'workflow', count: 1, removed: 1 }]);
    expect(emptyWarning(held)).toBeUndefined();

    // One that only moved to another folder is not taken offline, nor does it stand for the hidden one.
    clone.git('push', '-q', 'origin', 'HEAD:main');
    clone.git('fetch', '-q');
    mkdirSync(join(clone.work, 'finance'));
    clone.git('mv', 'match', 'finance/match');
    clone.git('commit', '-q', '-m', 'move');
    clone.git('push', '-q');
    const moved = await planOf({
      automations: null,
      automationsHidden: true,
      hidden: [{ kind: 'workflow', count: 2, removed: 1 }],
    });
    expect(moved.plan.hidden).toEqual([{ kind: 'workflow', count: 1, removed: 1 }]);
    expect(moved.warnings.map((w) => w.code)).not.toContain('release_takes_offline');
  });

  test('--dry-run with workflows left out by the server: no claim that the branch is empty', async () => {
    // The server names only what this person can open and says that something is missing.
    const hidden = {
      automations: [{ name: 'pass-through', kind: 'workflow', changed: true, removed: true }],
      automationsHidden: true,
    };
    mkdirSync(join(clone.work, 'match'));
    writeFileSync(join(clone.work, 'match/workflow.ts'), 'export default {};\n');
    clone.git('add', '.');
    clone.git('commit', '-q', '-m', 'match');
    clone.git('push', '-q');
    releaseRoute([released], () => ({ ...planned(), ...hidden }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const out = r.json<{ plan: Record<string, unknown>; warnings: Array<{ code: string }> }>();
    expect(out.warnings.map((w) => w.code)).not.toContain('release_holds_no_automations');
    // The whole list, from this person's own clone.
    expect(out.plan.automationsFrom).toBe('source');
    expect(out.plan.automations).toContainEqual({
      name: 'match',
      kind: 'workflow',
      changed: true,
      added: true,
    });
  });

  test('--dry-run of an empty branch while something is live: the build is refused, nothing goes offline', async () => {
    // The server never puts an empty build live over live automations (apply-build keeps the live one),
    // so the plan must not claim the release takes them offline.
    releaseRoute([released], () => ({
      ...planned(),
      automations: [{ name: 'pass-through', kind: 'workflow', changed: true, removed: true }],
    }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const warnings = r.json<{ warnings: Array<{ code: string; message: string }> }>().warnings;
    expect(warnings.map((w) => w.code)).not.toContain('release_takes_offline');
    expect(warnings.find((w) => w.code === 'release_holds_no_automations')?.message).toContain(
      'EigenPal does not put a build with none live while pass-through is live'
    );
  });

  test('a 502 while it builds is ridden out: the release is reported, never a failure', async () => {
    // Dogfood R4 #2: exit 1 server_unavailable after the release existed, with "run it again".
    releaseRoute([() => building('queued'), () => building(), () => released()]);
    const op = RELEASES.replace('/releases', '/operations/pop_1');
    const follow = dev.routes[`GET ${op}`]!;
    let polls = 0;
    dev.routes[`GET ${op}`] = (call, nth) =>
      ++polls === 1
        ? new Response('<html>502 Bad Gateway</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          })
        : follow(call, nth);
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ status: 'released', version: '1.8.0', changed: true });
    expect(realCalls()).toHaveLength(1);
  });

  test('a 502 on the release request reads back: a release the server made is reported once', async () => {
    releaseRoute([() => released()]);
    dev.routes[`POST ${RELEASES}`] = (call) =>
      call.body?.dryRun
        ? // Asked again after the 502, the plan names the release of this commit.
          { ...planned(), changed: realCalls().length === 0 }
        : new Response('<html>502 Bad Gateway</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          });
    dev.routes[`GET ${RELEASES}`] = () => ({
      body: { data: [release('1.8.0', { live: true })], nextCursor: null },
    });
    dev.routes[`GET ${RELEASES}/1.8.0`] = () => ({
      body: {
        ...release('1.8.0', { live: true }),
        automations: [{ name: 'payment-review', kind: 'workflow', changed: true }],
      },
    });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      status: 'released',
      version: '1.8.0',
      tag: 'v1.8.0',
      changed: true,
    });
    // The POST that got no answer, and no second one: the release was there.
    expect(realCalls()).toHaveLength(1);

    // Nothing in it that this person can open: said as the release operation says it.
    const hidden = [{ kind: 'workflow', count: 1 }];
    dev.calls.length = 0;
    dev.routes[`GET ${RELEASES}/1.8.0`] = () => ({
      body: { ...release('1.8.0', { live: true }), automations: [], queues: ['checks'], hidden },
    });
    expect((await run(['patch', '--yes'])).json()).toMatchObject({
      automations: null,
      automationsHidden: true,
      queues: ['checks'],
      hidden,
    });
  });

  test('a 502 while somebody else releases the same number: refused, never reported as this release', async () => {
    releaseRoute([() => released()]);
    dev.routes[`POST ${RELEASES}`] = (call) => {
      if (!call.body?.dryRun)
        return new Response('<html>502 Bad Gateway</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        });
      return realCalls().length === 0
        ? planned()
        : refusal(409, 'taken', 'Release 1.8.0 exists already; a number is never used twice.');
    };
    dev.routes[`GET ${RELEASES}`] = () => ({
      body: {
        data: [
          release('1.8.0', { live: true, commit: 'beef'.padEnd(40, '0'), createdByName: 'Ada' }),
        ],
        nextCursor: null,
      },
    });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(6);
    const { error } = r.json<{ error: Record<string, unknown> }>();
    expect(error).toMatchObject({
      code: 'already_exists',
      message: `1.8.0 was released by Ada at beef000 while the server did not answer, and the server does not count it as the release of ${BRANCH} asked for here.`,
      next: [
        'eigenpal releases get 1.8.0 --project finance-ops',
        'eigenpal release patch --yes --project finance-ops',
      ],
    });
    // Not sent again: the server lands the branch before it refuses the number.
    expect(realCalls()).toHaveLength(1);
  });

  test('a 502, then the server knows no release of yours at that commit: refused, however the plan reads', async () => {
    for (const answer of [
      // Somebody else released this commit, or a later one that holds it.
      () => ({ ...planned(), changed: false, operationId: null }),
      // The branch moved before its commit landed.
      () => refusal(409, 'conflict', 'The branch moved.'),
    ]) {
      dev.reset();
      releaseRoute([() => released()]);
      dev.routes[`POST ${RELEASES}`] = (call) =>
        !call.body?.dryRun
          ? new Response('<html>502 Bad Gateway</html>', { status: 502 })
          : realCalls().length === 0
            ? planned()
            : answer();
      dev.routes[`GET ${RELEASES}`] = () => ({
        body: { data: [release('1.8.0', { live: true, createdByName: 'Ada' })], nextCursor: null },
      });
      const r = await run(['patch', '--yes']);
      expect(r.exitCode).toBe(6);
      expect(r.json<{ error: Record<string, unknown> }>().error).toMatchObject({
        code: 'already_exists',
        message: expect.stringContaining('1.8.0 was released by Ada'),
      });
      // It asked about the commit it released, not about the branch as it is by now.
      expect(dev.callsTo('POST', RELEASES).at(-1)?.body).toMatchObject({
        dryRun: true,
        branch: BRANCH,
        head: clone.head(),
        version: '1.8.0',
      });
      expect(realCalls()).toHaveLength(1);
    }
  });

  test('a 502 from a server that does not know `head`: asked again without it, the release is reported', async () => {
    releaseRoute([() => released()]);
    dev.routes[`POST ${RELEASES}`] = (call) =>
      !call.body?.dryRun
        ? new Response('<html>502 Bad Gateway</html>', { status: 502 })
        : call.body.head
          ? refusal(400, 'invalid_request', 'Unrecognized key: "head"')
          : { ...planned(), changed: realCalls().length === 0 };
    dev.routes[`GET ${RELEASES}`] = () => ({
      body: { data: [release('1.8.0', { live: true })], nextCursor: null },
    });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ status: 'released', version: '1.8.0' });
    expect(realCalls()).toHaveLength(1);
  });

  test('a 502, then the check of whose release it is fails: that error, never "somebody else released it"', async () => {
    releaseRoute([() => released()]);
    dev.routes[`POST ${RELEASES}`] = (call) => {
      if (!call.body?.dryRun)
        return new Response('<html>502 Bad Gateway</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        });
      return realCalls().length === 0
        ? planned()
        : refusal(403, 'forbidden', 'This key may not release.');
    };
    dev.routes[`GET ${RELEASES}`] = () => ({
      body: { data: [release('1.8.0', { live: true })], nextCursor: null },
    });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).not.toBe(0);
    expect(r.json<{ error: { message: string } }>().error.message).toBe(
      'This key may not release.'
    );
    expect(realCalls()).toHaveLength(1);
  });

  test('a 502, then the release finishes between the read-back and the second POST: reported, not tag_exists', async () => {
    releaseRoute([() => released()]);
    let posts = 0;
    dev.routes[`POST ${RELEASES}`] = (call) => {
      if (call.body?.dryRun) return { ...planned(), changed: posts === 0 };
      posts += 1;
      return posts === 1
        ? new Response('<html>502 Bad Gateway</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          })
        : refusal(409, 'tag_exists', 'v1.8.0 exists already.');
    };
    let lists = 0;
    dev.routes[`GET ${RELEASES}`] = () => {
      lists += 1;
      return {
        body: { data: lists === 1 ? [] : [release('1.8.0', { live: true })], nextCursor: null },
      };
    };
    dev.routes[`GET ${RELEASES}/1.8.0`] = () => ({ body: release('1.8.0', { live: true }) });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ status: 'released', version: '1.8.0', changed: true });
    expect(realCalls()).toHaveLength(2);
  });

  test('without a terminal and without --yes: confirmation_required with the plan, exit 2', async () => {
    releaseRoute([released]);
    const r = await run(['minor']);
    expect(r.exitCode).toBe(2);
    const { error } = r.json<{ error: Record<string, unknown> }>();
    expect(error).toMatchObject({
      code: 'confirmation_required',
      exitCode: 2,
      applied: false,
      plan: {
        summary: `Release finance-ops 1.8.0 from ${BRANCH} onto main (lands ${clone.head().slice(0, 7)} on main with a merge commit, or a squash commit where the repository allows only that; the tag goes on it). It builds the branch head first and merges only when that build passes (compile, type check, the \`eigenpal check\` rules); it does not wait for evals and goes live before any eval scores it (to see scores first, run \`eigenpal eval payment-review@${BRANCH}\` before releasing)`,
        size: 'minor',
        steps: ['merge', 'build', 'tag'],
      },
      next: ['eigenpal release minor --yes --project finance-ops'],
    });
    expect(realCalls()).toHaveLength(0);
  });

  test('the size is required, for the plan too: missing_argument (exit 2) listing the sizes, nothing asked', async () => {
    releaseRoute([released]);
    const r = await run(['--dry-run', '--notes', 'Limit raised']);
    expect(r.exitCode).toBe(2);
    const { error } = r.json<{ error: Record<string, unknown> }>();
    expect(error).toMatchObject({
      code: 'missing_argument',
      message: 'Name the size of the release: patch, minor, major or X.Y.Z.',
      hint: expect.stringContaining(
        'patch for a fix, minor for a new capability, major for a breaking change'
      ),
      next: [
        "eigenpal release patch --notes 'Limit raised' --dry-run --project finance-ops",
        "eigenpal release minor --notes 'Limit raised' --dry-run --project finance-ops",
        "eigenpal release major --notes 'Limit raised' --dry-run --project finance-ops",
      ],
    });
    expect(dev.callsTo('POST', RELEASES)).toHaveLength(0);
  });

  test('a protected tracked branch: approval_required, exit 6, the request URL and `release` again', async () => {
    const request = { number: 14, url: 'https://github.com/acme/finance/pull/14', state: 'open' };
    releaseRoute([
      () => refusal(409, 'approval_required', 'The tracked branch is protected.', { request }),
    ]);
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    const { error } = r.json<{ error: Record<string, unknown> }>();
    expect(error).toMatchObject({
      code: 'approval_required',
      exitCode: 6,
      status: 409,
      request,
      next: [
        'eigenpal release minor --yes --project finance-ops',
        'eigenpal releases list --project finance-ops',
      ],
    });
    expect(String(error.message)).toContain(request.url);
    expect(String(error.message)).toContain('A person must approve and merge');
    expect(String(error.hint)).toContain(request.url);
  });

  test('a failing check does not hold the release: merged at once, numbered, the check shown', async () => {
    const request = {
      number: 18,
      url: 'https://gitlab.example/acme/finance/-/merge_requests/18',
      state: 'merged',
    };
    const check = {
      name: 'EigenPal / finance-ops',
      status: 'failed',
      summary: 'Build failed',
      commit: clone.head(),
      url: request.url,
    };
    const merged = 'c0ffee1'.padEnd(40, '0');
    releaseRoute(
      [
        () => ({ ...building(), body: { ...building().body, request, check } }),
        () => ({ ...released(), body: { ...released().body, request, check } }),
      ],
      () => ({ ...planned(), steps: ['request', 'merge', 'build', 'tag'], check })
    );
    const plan = await run(['patch', '--dry-run']);
    expect(plan.json()).toMatchObject({
      plan: { steps: ['request', 'merge', 'build', 'tag'], check: { status: 'failed' } },
    });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<Record<string, unknown>>();
    expect(doc).toMatchObject({
      status: 'released',
      version: '1.8.0',
      commit: merged,
      request: { number: 18, state: 'merged' },
      check: { name: 'EigenPal / finance-ops', status: 'failed', url: request.url },
    });
    expect(stepsRead()).toHaveLength(2);
    // A person sees the check said failed, and that it was released anyway.
    dev.routes['GET /v1/projects/finance-ops/status'] = () => statusBody({});
    const human = await run(['patch', '--yes'], true);
    expect(human.stdout).toContain(`Check EigenPal / finance-ops: failed (${request.url})`);
    expect(human.stdout).toContain('they now score the live build');
  });

  test('on EigenPal Git no evals start after a release, and the message does not claim any', async () => {
    releaseRoute([() => released()]);
    dev.routes['GET /v1/projects/finance-ops/status'] = () => {
      const body = statusBody({});
      return { ...body, project: { ...(body.project as object), provider: 'eigenpal' } };
    };
    const { stdout } = await run(['patch', '--yes'], true);
    expect(stdout).toContain('no evals start by themselves');
    expect(stdout).not.toContain('they now score');
    // An unknown provider claims neither.
    delete dev.routes['GET /v1/projects/finance-ops/status'];
    releaseRoute([() => released()]);
    const unknown = (await run(['patch', '--yes'], true)).stdout;
    expect(unknown).toContain('without waiting for evals.');
  });

  test('the Git host still preparing the request: merging, then the build, all by the server', async () => {
    const request = { number: 18, url: 'https://gitlab.example/acme/finance/-/merge_requests/18' };
    const merging = {
      status: 202,
      headers: { 'Retry-After': '5' },
      body: {
        status: 'merging',
        branch: branchRef(),
        request: { ...request, state: 'open' },
        check: { name: 'EigenPal / finance-ops', status: 'running', summary: null },
        waiting: 'host',
      },
    };
    releaseRoute([() => merging, () => merging, () => building(), () => released()]);
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ status: 'released', version: '1.8.0' });
    expect(realCalls()).toHaveLength(1);
    expect(stepsRead()).toHaveLength(4);
  });

  test('GitLab waits for a pipeline, or lacks something no approval settles: said as it is', async () => {
    const url = 'https://gitlab.example/acme/finance/-/merge_requests/19';
    const request = { number: 19, url, state: 'open' };
    releaseRoute([
      () => ({
        status: 202,
        headers: { 'Retry-After': '5' },
        body: {
          status: 'merging',
          branch: branchRef(),
          request,
          check: null,
          waiting: 'pipeline',
        },
      }),
    ]);
    const waiting = await run(['patch', '--yes', '--timeout', '20s']);
    expect(waiting.exitCode).toBe(3);
    expect(waiting.json()).toMatchObject({ status: 'merging', waiting: 'pipeline' });
    expect(JSON.stringify(waiting.json())).toContain('the pipeline succeeded');

    const message = `EigenPal may not merge ${url} into main yet: its open threads have to be resolved first.`;
    const mergeState = 'discussions_not_resolved';
    releaseRoute([
      () =>
        refusal(409, 'approval_required', message, {
          request,
          mergeState,
          hint: `Settle that on ${url}.`,
        }),
    ]);
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: { code: 'approval_required', message, hint: `Settle that on ${url}.` },
    });
  });

  test('still merging when --timeout runs out: exit 3, the request URL and the command again', async () => {
    const request = { number: 87, url: 'https://gitlab.example/acme/finance/-/merge_requests/87' };
    const old = 'c634b06333c212a4646e0aae87951009d0d11503';
    releaseRoute([
      () => ({
        status: 202,
        headers: { 'Retry-After': '5' },
        body: {
          status: 'merging',
          branch: branchRef(),
          request: { ...request, state: 'open', head: old },
          check: null,
          waiting: 'host',
        },
      }),
    ]);
    const r = await run(['patch', '--yes', '--timeout', '20s']);
    expect(r.exitCode).toBe(3);
    const result = r.json<Record<string, unknown>>();
    expect(result).toMatchObject({
      status: 'merging',
      operation: 'pop_1',
      waiting: 'host',
      url: request.url,
      next: [
        'eigenpal release patch --yes --project finance-ops',
        'eigenpal releases list --project finance-ops',
      ],
    });
  });

  test('still building when --timeout runs out: the record names the commit, with next, exit 3', async () => {
    releaseRoute([() => building()]);
    const r = await run(['minor', '--yes', '--timeout', '30s']);
    expect(r.exitCode).toBe(3);
    expect(r.json()).toMatchObject({
      status: 'building',
      operation: 'pop_1',
      version: '1.8.0',
      step: 'building',
      commit: 'c0ffee1'.padEnd(40, '0'),
      next: ['eigenpal release minor --yes --project finance-ops'],
    });
    expect(clockState.slept.reduce((a, b) => a + b, 0)).toBe(30_000);
  });

  test('--no-wait returns after the merge, exit 0, with the command that finishes it', async () => {
    releaseRoute([() => building()]);
    const r = await run(['minor', '--yes', '--no-wait']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      status: 'building',
      next: ['eigenpal release minor --yes --project finance-ops'],
    });
    expect(realCalls()).toHaveLength(1);
  });

  test('merged through a request: the result says the live commit is the merge commit, not the branch head', async () => {
    // T5 Sonnet (R8): request.head and commit differ and nothing said which one is live.
    const request = {
      number: 14,
      url: 'https://github.com/acme/finance/pull/14',
      state: 'merged',
      head: clone.head(),
    };
    releaseRoute([
      () => {
        const done = released();
        return { ...done, body: { ...done.body, request } };
      },
    ]);
    dev.routes['GET /v1/projects/finance-ops/status'] = () =>
      statusBody({ environments: [environment('dev', { current: true })] });
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ note: string }>().note).toBe(
      `Live and tagged is c0ffee1, the commit that landed your branch head ${clone.head().slice(0, 7)} (request.head) on main.`
    );
  });

  test('says what the released build warned about, never another build', async () => {
    const build = (id: string, warnings: string[]) => ({
      id,
      commitSha: 'c0ffee1'.padEnd(40, '0'),
      status: 'succeeded',
      warnings,
    });
    const newer = build('bld_10', ['of a newer push']);
    for (const live of [
      { build: build('bld_9', ['of this release']), problem: null },
      { build: newer, appliedBuild: build('bld_9', ['of this release']), problem: null },
      { build: newer, appliedBuild: null, problem: null },
    ]) {
      releaseRoute([() => released()]);
      dev.routes['GET /v1/projects/finance-ops/status'] = () =>
        statusBody({ environments: [environment('dev', { current: true })], live });
      const r = await run(['patch', '--yes']);
      expect(r.exitCode).toBe(0);
      const said = r.json<{ warnings?: Array<{ code: string; message: string }> }>().warnings ?? [];
      expect(said.filter((item) => item.code === 'build_warning')).toEqual(
        live.build === newer && !live.appliedBuild
          ? []
          : [{ code: 'build_warning', message: 'Build of c0ffee1: of this release' }]
      );
    }
  });

  // Dogfood R7 #22: the result called a squash commit "the merge commit". This clone can tell which.
  for (const how of ['squash', 'merge'] as const) {
    test(`merged through a request as a ${how}: the note names it so`, async () => {
      const head = clone.head();
      const parents = how === 'merge' ? ['-p', 'origin/main', '-p', head] : ['-p', 'origin/main'];
      const landed = clone.git('commit-tree', `${head}^{tree}`, ...parents, '-m', 'Release (#14)');
      clone.git('push', '-q', 'origin', `${landed}:refs/heads/main`);
      const request = { number: 14, url: 'https://github.com/acme/finance/pull/14', head };
      releaseRoute([
        () => {
          const done = released();
          return { ...done, body: { ...done.body, commit: landed, request } };
        },
      ]);
      dev.routes['GET /v1/projects/finance-ops/status'] = () =>
        statusBody({ environments: [environment('dev', { current: true })] });
      const r = await run(['patch', '--yes']);
      expect(r.exitCode).toBe(0);
      const { note } = r.json<{ note: string }>();
      if (how === 'squash') {
        expect(note).toStartWith(
          `Live and tagged is ${landed.slice(0, 7)}, the squash commit of your branch head ${head.slice(0, 7)} (request.head) on main`
        );
        expect(note).toContain('Start your next change from main');
        expect(note).not.toContain('merge commit');
      } else
        expect(note).toBe(
          `Live and tagged is ${landed.slice(0, 7)}, the merge commit on main; it holds your branch head ${head.slice(0, 7)} (request.head), so your next change can go on from ${BRANCH}.`
        );
    });
  }

  test('a predicted conflict names a file with spaces and accents as it is', async () => {
    const add = (content: string) => {
      writeFileSync(join(clone.work, 'náklady 2026.ts'), content);
      clone.git('add', '.');
      clone.git('commit', '-q', '-m', 'Costs');
    };
    add('export const cost = 1;\n');
    clone.git('push', '-q');
    clone.git('checkout', '-q', 'main');
    add('export const cost = 2;\n');
    clone.git('push', '-q', 'origin', 'main');
    clone.git('checkout', '-q', BRANCH);
    releaseRoute([released], () => ({
      ...planned(),
      branch: branchRef({ behind: 1, head: clone.head() }),
    }));
    const r = await run(['minor', '--dry-run']);
    const { warnings } = r.json<{ warnings: Array<{ code: string; message: string }> }>();
    expect(warnings.find((w) => w.code === 'release_conflicts')?.message).toContain(
      'both changed náklady 2026.ts. The release'
    );
  });

  test('--dry-run predicts a conflict with the tracked branch and blocks on it (dogfood R7 #3)', async () => {
    // main moved: it holds limit.ts too, with other content (a squash of an older version of it).
    const head = clone.head();
    clone.git('checkout', '-q', 'main');
    writeFileSync(join(clone.work, 'limit.ts'), 'export const limit = 5000;\n');
    clone.git('add', '.');
    clone.git('commit', '-q', '-m', 'Add project (#1)');
    clone.git('push', '-q', 'origin', 'main');
    clone.git('checkout', '-q', BRANCH);
    clone.git('update-ref', 'refs/remotes/origin/main', `${head}~1`);
    releaseRoute([released], () => ({ ...planned(), branch: branchRef({ behind: 1 }) }));
    const r = await run(['minor', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const out = r.json<{
      plan: Record<string, unknown>;
      warnings: Array<{ code: string; message: string }>;
    }>();
    expect(out.plan.blockedBy).toMatchObject({ code: 'conflict' });
    expect(out.plan.next).toEqual([
      'git pull --no-rebase origin main',
      'git push',
      'eigenpal release minor --yes --project finance-ops',
    ]);
    const warned = out.warnings.find((w) => w.code === 'release_conflicts');
    expect(warned?.message).toContain(
      'main moved and does not merge cleanly into timur/limit-7500: both changed limit.ts'
    );

    // Once main is merged in (keeping this side), the plan is clear again.
    clone.git('merge', '-q', '-X', 'ours', '--no-edit', 'origin/main');
    clone.git('push', '-q');
    const again = await run(['minor', '--dry-run']);
    expect(again.json<{ plan: Record<string, unknown> }>().plan.blockedBy).toBeNull();
  });

  test('a retry after it was released answers changed: false', async () => {
    releaseRoute([() => released(false)]);
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ status: 'released', version: '1.8.0', changed: false });
  });

  test('git failing in the clone stops the release with its error, never numbers what is live', async () => {
    releaseRoute([released]);
    // A config entry without its value: every git command fails (as with a broken git env).
    const r = await cli(['release', 'patch', '--yes', '--project', 'finance-ops'], {
      home: home.home,
      cwd: clone.work,
      env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name' },
    });
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({ error: { code: 'git_failed' } });
    expect(r.json<{ error: { message: string } }>().error.message).toContain('GIT_CONFIG_VALUE_0');
    expect(dev.calls).toHaveLength(0);
  });

  test('uncommitted work: uncommitted_changes, exit 6, before any server call', async () => {
    writeFileSync(join(clone.work, 'limit.ts'), 'export const limit = 8000;\n');
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: {
        code: 'uncommitted_changes',
        next: ['git status', 'git push', 'eigenpal release minor --yes --project finance-ops'],
      },
    });
    expect(r.json<{ error: { message: string } }>().error.message).toContain('(limit.ts)');
    expect(dev.calls).toHaveLength(0);
  });

  test('uncommitted work is named as the files are: spaces, accents, a rename', async () => {
    writeFileSync(join(clone.work, 'náklady 2026.ts'), 'export const year = 2026;\n');
    writeFileSync(join(clone.work, 'red\u001b[31m.ts'), 'export const red = 1;\n');
    clone.git('mv', 'limit.ts', 'horný limit.ts');
    const r = await run(['minor', '--yes']);
    expect(r.json()).toMatchObject({ error: { code: 'uncommitted_changes' } });
    expect(r.json<{ error: { message: string } }>().error.message).toContain(
      'has 3 uncommitted changes (horný limit.ts, náklady 2026.ts, red?[31m.ts);'
    );
  });

  test('in a sparse clone of a shared repository (clone of one project) it releases, and still sees uncommitted work', async () => {
    // F11: clone checks out only the project's folder of a repository that holds several projects.
    const sparse = sparseProjectClone(join(dir, 'shared'));
    releaseRoute([() => released()], () => ({
      ...planned(),
      branch: branchRef({ head: sparse.head() }),
    }));
    dev.routes['GET /v1/projects/finance-ops/status'] = () =>
      statusBody({ environments: [environment('dev', { current: true })] });
    const inSparse = (args: string[]) =>
      cli(['release', ...args, '--project', 'finance-ops'], { home: home.home, cwd: sparse.work });
    expect(existsSync(join(sparse.top, 'claims'))).toBe(false);
    const r = await inSparse(['patch', '--yes']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json()).toMatchObject({ status: 'released', branch: BRANCH });
    expect(realCalls()[0]?.body).toMatchObject({ branch: BRANCH });
    writeFileSync(join(sparse.work, 'limit.ts'), 'export const limit = 8000;\n');
    const dirty = await inSparse(['patch', '--yes']);
    expect(dirty.exitCode).toBe(6);
    expect(dirty.json()).toMatchObject({ error: { code: 'uncommitted_changes' } });
  });

  test('--dry-run with uncommitted work: the plan, and blockedBy says the release would be refused', async () => {
    // T5 Haiku (R8): the dry run should say up front that the uncommitted change blocks the release.
    releaseRoute([released]);
    writeFileSync(join(clone.work, 'limit.ts'), 'export const limit = 8000;\n');
    const r = await run(['patch', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<{ plan: Record<string, unknown>; warnings: Array<{ code: string }> }>();
    expect(doc.plan).toMatchObject({
      version: '1.8.0',
      blockedBy: {
        code: 'uncommitted_changes',
        message:
          'The project folder has 1 uncommitted change (limit.ts); a release holds only what is pushed, so `--yes` would be refused.',
      },
      next: ['git status', 'git push', 'eigenpal release patch --yes --project finance-ops'],
    });
    expect(doc.warnings.map((w) => w.code)).toEqual(['release_blocked']);
  });

  test('unpushed commits: unpushed_commits, exit 6, `git push` first in next', async () => {
    writeFileSync(join(clone.work, 'limit.ts'), 'export const limit = 8000;\n');
    clone.git('commit', '-q', '-am', 'raise');
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: {
        code: 'unpushed_commits',
        next: ['git push', 'eigenpal release minor --yes --project finance-ops'],
      },
    });
    expect(dev.calls).toHaveLength(0);
  });

  describe('the branch moved on the server after this clone last fetched', () => {
    /** Another clone of the remote, as a colleague has it, on the release branch. */
    function colleague() {
      const theirs = join(dir, 'colleague');
      clone.git('clone', '-q', '-b', BRANCH, join(dir, 'remote.git'), theirs);
      const git = (...args: string[]) =>
        clone.git(
          '-C',
          theirs,
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          ...args
        );
      const commit = (file: string, text = 'export {};\n') => {
        writeFileSync(join(theirs, file), text);
        git('add', '.');
        git('commit', '-q', '-m', file);
      };
      return { git, commit, head: () => git('rev-parse', 'HEAD') };
    }
    const planAt = (head: string, over: Record<string, unknown> = {}) =>
      releaseRoute([released], () => ({ ...planned(), branch: branchRef({ head }), ...over }));

    test('with a commit this clone does not have: nothing is released, also with --yes', async () => {
      const them = colleague();
      them.commit('extra.ts');
      them.git('push', '-q');
      planAt(them.head());
      const r = await run(['patch', '--yes']);
      expect(r.exitCode).toBe(6);
      const { error } = r.json<{ error: { code: string; message: string; next: string[] } }>();
      expect(error).toMatchObject({
        code: 'branch_diverged',
        next: [`git pull origin ${BRANCH}`, 'eigenpal release patch --yes --project finance-ops'],
      });
      expect(error.message).toContain('the server has 1 commit you do not have');
      expect(realCalls()).toEqual([]);

      // The advice works: with the commit pulled, the same command releases.
      clone.git('pull', '-q');
      expect((await run(['patch', '--yes'])).exitCode).toBe(0);
    });

    test('--dry-run shows the plan and what blocks it', async () => {
      const them = colleague();
      them.commit('extra.ts');
      them.git('push', '-q');
      planAt(them.head());
      const r = await run(['patch', '--dry-run']);
      expect(r.exitCode).toBe(0);
      const { plan } = r.json<{ plan: { blockedBy: unknown; next: string[] } }>();
      expect(plan.blockedBy).toMatchObject({ code: 'branch_diverged' });
      expect(plan.next[0]).toBe(`git pull origin ${BRANCH}`);
    });

    test('without a commit this clone pushed: unpushed_commits', async () => {
      planAt(clone.git('rev-parse', 'HEAD~1'));
      const r = await run(['patch', '--yes']);
      expect(r.exitCode).toBe(6);
      expect(r.json()).toMatchObject({
        error: {
          code: 'unpushed_commits',
          next: expect.arrayContaining([`git push origin ${BRANCH}`]),
        },
      });
      expect(realCalls()).toEqual([]);
    });

    test('at an older commit that is released already: not reported as the release of this one', async () => {
      releaseRoute([released], () => ({
        ...planned(),
        changed: false,
        commit: clone.git('rev-parse', 'HEAD~1'),
        branch: branchRef({ head: clone.git('rev-parse', 'HEAD~1') }),
        steps: ['tag'],
      }));
      const r = await run(['patch', '--yes']);
      expect(r.exitCode).toBe(6);
      expect(r.json()).toMatchObject({ error: { code: 'unpushed_commits' } });
    });

    test('at a commit that cannot be fetched: branch_diverged', async () => {
      planAt('f'.repeat(40));
      const r = await run(['patch', '--yes']);
      expect(r.exitCode).toBe(6);
      expect(r.json()).toMatchObject({ error: { code: 'branch_diverged' } });
      expect(realCalls()).toEqual([]);
    });

    /** The branch on the server with `from`, one commit ahead, merged in. */
    function mergedIn(from: string) {
      const them = colleague();
      them.git('checkout', '-q', '-B', from, 'origin/main');
      them.commit('other.ts');
      them.git('push', '-q', 'origin', from);
      them.git('checkout', '-q', BRANCH);
      them.git('merge', '-q', '--no-ff', '--no-edit', from);
      them.git('push', '-q');
      return them.head();
    }

    test('only by a merge of the tracked branch: the command that follows the release goes on', async () => {
      planAt(mergedIn('main'));
      expect((await run(['patch', '--yes'])).exitCode).toBe(0);
      expect(realCalls()).toHaveLength(1);
    });

    test('the same in a shallow clone, as in CI', async () => {
      const shallow = join(dir, 'shallow');
      clone.git(
        'clone',
        '-q',
        '--depth',
        '1',
        '-b',
        BRANCH,
        `file://${join(dir, 'remote.git')}`,
        shallow
      );
      planAt(mergedIn('main'));
      const r = await cli(['release', 'patch', '--yes', '--project', 'finance-ops'], {
        home: home.home,
        cwd: shallow,
      });
      expect(r.exitCode, r.stderr).toBe(0);
    });

    test('by a merge of another branch: refused', async () => {
      planAt(mergedIn('feature'));
      const r = await run(['patch', '--yes']);
      expect(r.json()).toMatchObject({ error: { code: 'branch_diverged' } });
      expect(realCalls()).toEqual([]);
    });

    test('by a merge of the tracked branch that also changes something: refused', async () => {
      const them = colleague();
      them.git('checkout', '-q', 'main');
      them.commit('other.ts');
      them.git('push', '-q');
      them.git('checkout', '-q', BRANCH);
      them.git('merge', '-q', '--no-ff', '--no-commit', 'main');
      them.commit('limit.ts', 'export const limit = 1;\n');
      them.git('push', '-q');
      planAt(them.head());
      const r = await run(['patch', '--yes']);
      expect(r.json()).toMatchObject({ error: { code: 'branch_diverged' } });
      expect(realCalls()).toEqual([]);
    });

    test('and is on the tracked branch already: it is only numbered, so nothing is refused', async () => {
      const them = colleague();
      them.commit('extra.ts');
      planAt(them.head(), { steps: ['build', 'tag'] });
      expect((await run(['patch', '--yes'])).exitCode).toBe(0);
    });
  });

  test('a branch of the same name on the server with other commits: branch_diverged, not "N unpushed"', async () => {
    // Sonnet T5 (R7): a stale remote branch of that name answered "77 commits not on the server".
    clone.git('checkout', '-q', '-b', 'timur/limit');
    writeFileSync(join(clone.work, 'limit.ts'), 'export const limit = 6000;\n');
    clone.git('commit', '-q', '-am', 'theirs');
    clone.git('push', '-q', '-u', 'origin', 'timur/limit');
    clone.git('reset', '-q', '--hard', 'HEAD~1');
    writeFileSync(join(clone.work, 'limit.ts'), 'export const limit = 7000;\n');
    clone.git('commit', '-q', '-am', 'mine');
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    const fresh = `timur/limit-${clone.git('rev-parse', 'HEAD').trim().slice(0, 7)}`;
    expect(r.json()).toMatchObject({
      error: {
        code: 'branch_diverged',
        next: [
          `git switch -c ${fresh}`,
          `git push -u origin ${fresh}`,
          'eigenpal release minor --yes --project finance-ops',
        ],
      },
    });
    expect(dev.calls).toHaveLength(0);
  });

  test('a branch that was never pushed: unpushed_commits with `git push -u`', async () => {
    clone.git('checkout', '-q', '-b', 'timur/new');
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: {
        code: 'unpushed_commits',
        next: [
          'git push -u origin timur/new',
          'eigenpal release minor --yes --project finance-ops',
        ],
      },
    });
    // The name may be someone else's on the server: the hint offers a unique one, never their branch.
    const fresh = `timur/new-${clone.git('rev-parse', 'HEAD').trim().slice(0, 7)}`;
    expect(r.json<{ error: { hint: string } }>().error.hint).toContain(
      `pick another name (\`git switch -c ${fresh}\``
    );
  });

  test('behind the tracked branch and the host will not merge: behind_live, exit 6, next is the exact reconcile', async () => {
    releaseRoute([released], () =>
      refusal(
        409,
        'behind_live',
        'timur/new does not hold the newest commit of deploy/dev, and EigenPal could not merge it in here (need_rebase).',
        { trackedBranch: 'deploy/dev' }
      )
    );
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: {
        code: 'behind_live',
        next: [
          'git pull --no-rebase origin deploy/dev',
          'git push',
          'eigenpal release patch --yes --project finance-ops',
        ],
      },
    });
  });

  test('main moved: the server merges it into the branch, release says so in one line and goes on', async () => {
    const updating = {
      status: 202,
      headers: { 'Retry-After': '5' },
      body: {
        status: 'merging',
        branch: branchRef(),
        request: null,
        check: null,
        waiting: 'update',
        updated: { commit: 'abcdef1'.padEnd(40, '0'), commits: 2 },
      },
    };
    releaseRoute([() => updating, () => building(), () => released()]);
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<{ status: string; waited: { steps: Array<{ message: string }> } }>();
    expect(doc.status).toBe('released');
    expect(doc.waited.steps[0]!.message).toBe(
      `main moved: merging it into ${BRANCH} first. Run \`git pull --no-rebase\` before your next change (it merges the server's commit into yours, also when you committed meanwhile).`
    );
  });

  test('main moved and changed the same files: conflict, exit 6, the files and the exact commands', async () => {
    releaseRoute([
      () =>
        refusal(
          409,
          'conflict',
          `main moved and does not merge cleanly into ${BRANCH}: both changed payment-review/workflow.ts.`,
          { files: ['payment-review/workflow.ts'], trackedBranch: 'main' }
        ),
    ]);
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: {
        code: 'conflict',
        files: ['payment-review/workflow.ts'],
        next: [
          'git pull --no-rebase origin main',
          'git push',
          'eigenpal release patch --yes --project finance-ops',
        ],
      },
    });
    expect(r.json<{ error: { hint: string } }>().error.hint).toContain(
      'resolve the conflicts in payment-review/workflow.ts'
    );
  });

  test('a conflict in many files: the hint names 20, the answer holds all', async () => {
    const files = Array.from({ length: 1000 }, (_, i) => `invoice/dataset/e${i}/input.json`);
    releaseRoute([() => refusal(409, 'conflict', 'main moved.', { files, trackedBranch: 'main' })]);
    const r = await run(['patch', '--yes']);
    const { error } = r.json<{ error: { hint: string; files: string[] } }>();
    expect(error.files).toEqual(files);
    expect(error.hint).toContain('invoice/dataset/e19/input.json and 980 more, commit');
  });

  test('the head builds before it merges: building, build passed, merging, then live', async () => {
    releaseRoute([
      () => verifying('queued'),
      () => verifying(),
      () => building(),
      () => released(),
    ]);
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(0);
    const head = clone.head().slice(0, 7);
    expect(r.json<{ waited: { steps: Array<{ message: string }> } }>().waited.steps).toEqual([
      expect.objectContaining({
        message: `Building ${head} (${BRANCH}) before it merges: compile, type check and the \`eigenpal check\` rules...`,
      }),
      expect.objectContaining({ message: `Build passed: merging ${BRANCH} into main.` }),
      expect.objectContaining({
        message: `Merged ${BRANCH} onto main; waiting until it is live...`,
      }),
    ]);
    expect(realCalls()).toHaveLength(1);
  });

  test('still building the head when --timeout runs out: verifying, nothing merged, exit 3', async () => {
    releaseRoute([() => verifying()]);
    const r = await run(['minor', '--yes', '--timeout', '30s']);
    expect(r.exitCode).toBe(3);
    expect(r.json()).toMatchObject({
      status: 'verifying',
      operation: 'pop_1',
      step: 'verifying',
      commit: clone.head(),
      next: ['eigenpal release minor --yes --project finance-ops'],
    });
  });

  test('the head does not build: build_failed, exit 1, the file and line, nothing merged', async () => {
    const message = `The build of ${clone.head().slice(0, 7)} (${BRANCH}) failed, so EigenPal did not merge it into main and what is live stays as it was: payment-review/workflow.ts:12: TS2322: Type 'string' is not assignable to type 'number'.`;
    releaseRoute([
      () => verifying(),
      () =>
        refusal(409, 'build_failed', message, {
          build: { id: 'bld_8', status: 'failed' },
          commit: clone.head(),
          merged: false,
          request: { number: 12, url: 'https://git.example.com/acme/finance-ops/pull/12' },
          hint: 'Fix it, push, and release again.',
          errors: [{ message: 'TS2322', file: 'payment-review/workflow.ts', line: 12 }],
        }),
    ]);
    const r = await run(['patch', '--yes']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({
      error: {
        code: 'build_failed',
        message,
        merged: false,
        errors: [{ file: 'payment-review/workflow.ts', line: 12 }],
        next: [
          'eigenpal check --project finance-ops',
          'eigenpal release patch --yes --project finance-ops',
        ],
      },
    });
  });

  test('the build fails: build_failed, exit 1', async () => {
    releaseRoute([
      () =>
        refusal(409, 'build_failed', 'The build of c0ffee1 failed.', {
          build: { id: 'bld_9', status: 'failed' },
        }),
    ]);
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({ error: { code: 'build_failed', build: { id: 'bld_9' } } });
  });

  test("a build that failed on EigenPal's side keeps the server's advice: no check, nothing to fix", async () => {
    releaseRoute([
      () =>
        refusal(409, 'build_failed', "The build of c0ffee1 failed on EigenPal's side.", {
          build: { id: 'bld_9', status: 'failed', failureCause: 'eigenpal' },
          hint: 'Release again in a few minutes.',
        }),
    ]);
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({
      error: {
        hint: 'Release again in a few minutes.',
        next: [
          'eigenpal status --project finance-ops',
          'eigenpal release minor --yes --project finance-ops',
        ],
      },
    });
  });

  test.each([
    ['through a request', { number: 12, url: 'https://git.example.com/acme/finance-ops/pull/12' }],
    ['on EigenPal Git', null],
  ])(
    "a build that failed after the merge %s keeps the server's advice: the commit may be somebody else's",
    async (_, request) => {
      const hint =
        'Fix the error on a branch, push it, and release again (`eigenpal status` shows it).';
      releaseRoute([
        () =>
          refusal(
            409,
            'build_failed',
            'The build of c0ffee1 on main failed, so it did not go live.',
            {
              build: { id: 'bld_9', status: 'failed', failureCause: 'project' },
              request,
              hint,
            }
          ),
      ]);
      const r = await run(['minor', '--yes']);
      expect(r.exitCode).toBe(1);
      expect(r.json()).toMatchObject({
        error: {
          hint,
          next: [
            'eigenpal status --project finance-ops',
            'eigenpal release minor --yes --project finance-ops',
          ],
        },
      });
    }
  );

  test('a bad number is invalid_value, exit 2, before any server call', async () => {
    const r = await run(['1.8', '--yes']);
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({ error: { code: 'invalid_value' } });
    expect(dev.calls).toHaveLength(0);
  });
});

describe('eigenpal release (tracked branch and --ref)', () => {
  const live = () => ({
    status: 'planned',
    version: '1.8.0',
    tag: 'v1.8.0',
    commit: clone.head(),
    buildId: 'bld_8',
    automations: [],
  });

  test('on the tracked branch it numbers what is live, pinned to the planned commit', async () => {
    clone.git('checkout', '-q', 'main');
    releaseRoute(
      [() => ({ status: 201, body: { ...live(), status: 'released', release: release('1.8.0') } })],
      live
    );
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      status: 'released',
      branch: null,
      trackedBranch: 'main',
      changed: true,
    });
    expect(realCalls().map((c) => c.body)).toEqual([{ version: '1.8.0', ref: clone.head() }]);
  });

  test('on the tracked branch with newer examples: the plan says what is built first, and pins it', async () => {
    clone.git('checkout', '-q', 'main');
    const plan = () => ({
      ...live(),
      buildId: null,
      live: { buildId: 'bld_6', commit: 'a'.repeat(40) },
      steps: ['build', 'tag'],
    });
    releaseRoute(
      [() => ({ status: 201, body: { ...live(), status: 'released', release: release('1.8.0') } })],
      plan
    );
    const dry = await run(['minor', '--dry-run']);
    expect(dry.json()).toMatchObject({
      plan: { pending: { buildId: 'the build of that commit' }, steps: ['build', 'tag'] },
    });
    expect(dry.stdout).toContain('which has newer examples than what is live');
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(realCalls().map((c) => c.body)).toEqual([
      { version: '1.8.0', ref: clone.head(), planned: { live: 'bld_6', builds: true } },
    ]);
  });

  test('sends back what the plan saw live, also after a lost answer, and names the new plan when that changed', async () => {
    clone.git('checkout', '-q', 'main');
    const plan = () => ({ ...live(), live: { buildId: 'bld_7', commit: clone.head() } });
    let answers = 0;
    dev.routes[`GET ${RELEASES}`] = () => ({ data: [] });
    dev.routes[`POST ${RELEASES}`] = async (call) => {
      if (call.body?.dryRun) return plan();
      if (!answers++) return { status: 502, body: {} };
      const changed = refusal(409, 'plan_changed', 'What is live changed since you looked.');
      return { status: 202, body: await asOperation(changed) };
    };
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json().error).toMatchObject({
      code: 'conflict',
      next: [
        'eigenpal status --project finance-ops',
        `eigenpal release minor --ref ${clone.head()} --yes --project finance-ops`,
      ],
    });
    const body = { version: '1.8.0', ref: clone.head(), planned: { live: 'bld_7' } };
    expect(realCalls().map((c) => c.body)).toEqual([body, body]);
  });

  test('on the tracked branch without the newer examples: behind_live, and `--ref` names what is live', async () => {
    clone.git('checkout', '-q', 'main');
    const pushed = 'e'.repeat(40);
    releaseRoute([released], () => ({
      ...live(),
      commit: pushed,
      buildId: null,
      live: { buildId: 'bld_6', commit: clone.head() },
      steps: ['build', 'tag'],
    }));
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    const { error } = r.json<{ error: Record<string, unknown> }>();
    expect(error).toMatchObject({
      code: 'behind_live',
      next: ['git pull', 'eigenpal release minor --yes --project finance-ops'],
    });
    expect(error.message).toContain(`newer examples (${pushed.slice(0, 7)})`);
    expect(error.hint).toContain(`--ref ${clone.head().slice(0, 7)}`);
    expect(realCalls()).toHaveLength(0);
  });

  test('on the tracked branch with a push that is not live yet: not_live, exit 6', async () => {
    clone.git('checkout', '-q', 'main');
    const before = clone.head();
    clone.git('commit', '-q', '--allow-empty', '-m', 'pushed, still building');
    clone.git('push', '-q');
    releaseRoute([released], () => ({ ...live(), commit: before }));
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({ error: { code: 'not_live' } });
    expect(realCalls()).toHaveLength(0);
  });

  test('on the tracked branch with a push whose build failed: names the build and its error, exit 1', async () => {
    clone.git('checkout', '-q', 'main');
    const before = clone.head();
    clone.git('commit', '-q', '--allow-empty', '-m', 'pushed, does not build');
    clone.git('push', '-q');
    releaseRoute([released], () => ({ ...live(), commit: before }));
    const problem = `The build of ${clone.head().slice(0, 7)} failed: Type error (payment-review/workflow.ts:12). The previous build stays live. Push a fix to build again.`;
    const failed = (failureCause: string) => () => ({
      ...statusBody({}),
      live: {
        problem,
        build: { id: 'bld_9', commitSha: clone.head(), status: 'failed', failureCause },
      },
    });
    dev.routes['GET /v1/projects/finance-ops/status'] = failed('project');
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(1);
    expect(r.json().error).toMatchObject({
      code: 'build_failed',
      message: problem,
      build: { id: 'bld_9' },
      next: ['eigenpal check --project finance-ops', expect.stringContaining('eigenpal release')],
    });
    // Someone who may not see the whole project: still which build it is. A later commit outside the project
    // folder keeps that build.
    dev.routes['GET /v1/projects/finance-ops/status'] = () => ({
      ...statusBody({}),
      live: {
        headCommit: clone.head(),
        problem: 'The latest build is not live. A project admin can see why.',
        build: { id: 'bld_9', commitSha: before, status: 'failed', failureCause: 'project' },
      },
    });
    expect((await run(['minor', '--yes'])).json().error).toMatchObject({
      code: 'build_failed',
      message: `The build of ${before.slice(0, 7)} (main) failed.`,
    });
    // Built, but refused: waiting never helps.
    const refused = 'This build cannot go live: the email address a@example.com is already used.';
    dev.routes['GET /v1/projects/finance-ops/status'] = () => ({
      ...statusBody({}),
      live: {
        headCommit: clone.head(),
        problem: refused,
        build: { id: 'bld_9', commitSha: clone.head(), status: 'succeeded' },
      },
    });
    expect((await run(['minor', '--yes'])).json().error).toMatchObject({
      code: 'not_live',
      message: refused,
      hint: expect.stringContaining('waiting does not help'),
    });
    // Someone who may not see the whole project learns who can say why.
    const generic = 'The latest build is not live. A project admin can see why.';
    const succeeded = (commitSha: string, text: string | null) => () => ({
      ...statusBody({}),
      live: {
        headCommit: clone.head(),
        problem: text,
        build: { id: 'bld_9', commitSha, status: 'succeeded' },
      },
    });
    dev.routes['GET /v1/projects/finance-ops/status'] = succeeded(clone.head(), generic);
    expect((await run(['minor', '--yes'])).json().error).toMatchObject({
      code: 'not_live',
      message: expect.stringContaining('A project admin can see why'),
      hint: expect.stringContaining('Ask a project admin'),
    });
    // The newer commit changed nothing to build: no build to wait for.
    dev.routes['GET /v1/projects/finance-ops/status'] = succeeded(before, null);
    expect((await run(['minor', '--yes'])).json().error).toMatchObject({
      code: 'not_live',
      message: expect.stringContaining('no newer build is on its way'),
      hint: expect.stringContaining(`--ref ${before.slice(0, 7)}`),
    });
    // Held by a rollback: a push would bring back what it took off.
    dev.routes['GET /v1/projects/finance-ops/status'] = () => {
      const body = succeeded(before, null)();
      return { ...body, live: { ...body.live, rolledBack: { fromCommit: clone.head() } } };
    };
    expect((await run(['minor', '--yes'])).json().error).toMatchObject({
      code: 'not_live',
      message: expect.stringContaining('A rollback holds'),
      hint: expect.stringContaining('run `eigenpal rollback`'),
    });
    // A push after that rollback, built and about to go live: the rollback is still on record, and the
    // push replaces it by itself.
    dev.routes['GET /v1/projects/finance-ops/status'] = () => {
      const body = succeeded(clone.head(), null)();
      return { ...body, live: { ...body.live, rolledBack: { fromCommit: 'f'.repeat(40) } } };
    };
    expect((await run(['minor', '--yes'])).json().error).toMatchObject({
      code: 'not_live',
      message: expect.stringContaining('is not live yet'),
      hint: expect.stringContaining('Wait until it is live'),
    });
    // Not the project's fault: nothing to fix in the source.
    dev.routes['GET /v1/projects/finance-ops/status'] = failed('eigenpal');
    expect((await run(['minor', '--yes'])).json().error).toMatchObject({
      hint: expect.stringContaining("EigenPal's side"),
      next: ['eigenpal status --project finance-ops', expect.stringContaining('eigenpal release')],
    });
    expect(realCalls()).toHaveLength(0);
  });

  test('on a tracked branch without the commit a release merged: behind_live says git pull, not wait', async () => {
    const merged = clone.head(); // the release branch, which the release put on main
    clone.git('checkout', '-q', 'main');
    releaseRoute([released], () => ({ ...live(), commit: merged }));
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json().error).toMatchObject({
      code: 'behind_live',
      next: expect.arrayContaining(['git pull']),
    });
    expect(realCalls()).toHaveLength(0);
  });

  test('--ref --dry-run names the tracked branch, and no queues when the build has none', async () => {
    const plan = async (over: object) => {
      releaseRoute([], () => ({ ...live(), trackedBranch: 'deploy/dev', ...over }));
      const r = await run(['minor', '--ref', clone.head(), '--dry-run']);
      return r.json<{ plan: { trackedBranch: string; queues: string[] | null } }>().plan;
    };
    expect(await plan({})).toMatchObject({ trackedBranch: 'deploy/dev', queues: [] });
    // Queues it cannot open, or a build whose contents are not known: not "none".
    const hidden = [{ kind: 'queue', count: 1 }];
    expect((await plan({ queues: [], hidden })).queues).toBeNull();
    expect((await plan({ automations: null })).queues).toBeNull();
  });

  test('--ref numbers that commit, needs no clean tree, notes from --notes @file', async () => {
    writeFileSync(join(clone.work, 'scratch.txt'), 'local only\n');
    writeFileSync(join(dir, 'CHANGES.md'), 'Limit raised to 7,500\n');
    const ref = '9f8e7d6'.padEnd(40, '1');
    releaseRoute(
      [
        () => ({
          status: 201,
          body: { ...live(), commit: ref, status: 'released', release: release('1.8.0') },
        }),
      ],
      () => ({ ...live(), commit: ref })
    );
    const r = await run(['minor', '--ref', ref, '--notes', `@${join(dir, 'CHANGES.md')}`, '--yes']);
    expect(r.exitCode).toBe(0);
    expect(dev.callsTo('POST', RELEASES).map((c) => c.body)).toEqual([
      { version: 'minor', ref, notes: 'Limit raised to 7,500', dryRun: true },
      { ref, notes: 'Limit raised to 7,500', version: '1.8.0' },
    ]);
  });

  test('a release from a later environment: environment_read_only, exit 6', async () => {
    releaseRoute([released], () =>
      refusal(409, 'not_first_environment', 'Releases are made in Dev.')
    );
    const r = await run(['minor', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: { code: 'environment_read_only', hint: 'Server hint for not_first_environment.' },
    });
  });
});
