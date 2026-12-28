import type { DiscoveredAutomation } from '@eigenpal/types';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { view } from '../commands-v1/project/dev';
import type { AgentDraft } from './agent-draft';
import { ApiError } from './client';
import type { CliConfig } from './config';
import {
  datasetRetryDelay,
  DevSession,
  ignoredPath,
  importedFilePaths,
  importedFilesStamp,
  sessionChanges,
  sessionWire,
  type SessionAutomation,
} from './dev-session';
import type { LocalDetails, RepoContext } from './local-automations';

const triage: DiscoveredAutomation = {
  kind: 'workflow',
  name: 'triage',
  dir: 'workflows/triage',
  entry: 'workflows/triage/workflow.ts',
  folder: '',
};
const intake: DiscoveredAutomation = {
  kind: 'workflow',
  name: 'intake',
  dir: 'workflows/intake',
  entry: 'workflows/intake/workflow.ts',
  folder: '',
};
const notes: DiscoveredAutomation = {
  kind: 'agent',
  name: 'notes',
  dir: 'agents/notes',
  entry: 'agents/notes/agent.ts',
  folder: '',
};
/** The project on disk; the fakes stand in for what is built from it. */
const root = mkdtempSync(join(tmpdir(), 'eigenpal-dev-session-'));
const repo: RepoContext = {
  root,
  automations: [triage, intake, notes],
  queues: [],
  diagnostics: [],
};

/** A workspace whose sources the test edits; fakes stand in for the platform. */
function harness(
  agentExists = true,
  /** What is live as `notes` is a workflow: the ids the server answers for the draft's agents. */
  overWorkflow?: Record<string, string>
) {
  const registrations: unknown[] = [];
  const source: Record<string, string> = { triage: 't1', intake: 'i1', notes: 'n1' };
  const broken = new Set<string>();
  /** The stamp of each imported file on disk. Intake imports `workflows/intake/offer-letter.docx`. */
  const resources: Record<string, string[]> = {};
  const workflowUploads: string[] = [];
  const agentPushes: string[] = [];
  const sourcePushes: string[] = [];
  let version = 0;

  const session = new DevSession({
    config: { apiKey: 'k', baseUrl: 'http://x' } as CliConfig,
    client: {
      get: async (path) => {
        expect(path).toBe('/v1/automations/notes');
        if (!agentExists) throw new ApiError(404, { error: 'Not found' });
        if (overWorkflow) return { id: 'wf_notes', kind: 'workflow' };
        return { id: 'agent_notes' };
      },
      post: async (path, body) => {
        expect(path).toBe('/api/agent-drafts');
        registrations.push(body);
        agentExists = true;
        return overWorkflow ? { agentIds: overWorkflow } : {};
      },
    },
    now: () => new Date('2026-11-04T00:00:00Z'),
    resources: (_root, dirs) => dirs.flatMap((dir) => resources[dir] ?? []),
    uploadAgent: async (_root, _config, previous, _workflowDirs, channel) => {
      // Workflow drafts commit the whole tree on their own ref; agent drafts only what agents see.
      const tree =
        channel === 'workflows'
          ? [...Object.values(source), ...Object.values(resources).flat()].join('+')
          : source.notes!;
      if (previous && previous.tree === tree) return { ...previous, reused: true };
      const commit = tree.replaceAll('+', '').padEnd(40, '0');
      if (channel === 'workflows') sourcePushes.push(commit);
      else agentPushes.push(commit);
      return {
        commit,
        branch: `eigenpal-dev/dev${channel ? `-${channel}` : ''}`,
        tree,
        reused: false,
      } satisfies AgentDraft;
    },
    uploadWorkflow: async (_client, name, draftSource) => {
      version += 1;
      workflowUploads.push(`${name}:${draftSource.commit}@${draftSource.branch}`);
      return {
        version: `0.0.${version}`,
        target: `wf_${name}@0.0.${version}`,
        created: false,
        reused: false,
        buildWaitMs: 0,
      };
    },
    agentDetails: async ({ automations }) =>
      new Map(
        automations
          .filter((automation) => automation.kind === 'agent')
          .map((automation) => [
            automation.name,
            {
              automation,
              inputs: [],
              files: [automation.dir],
              ...(broken.has(automation.name)
                ? { error: `${automation.name} does not compile` }
                : {}),
            } as LocalDetails,
          ])
      ),
    details: async (_repo, automation) => {
      const files =
        automation.name === 'intake'
          ? [automation.dir, 'workflows/intake/offer-letter.docx']
          : [automation.dir];
      const base = { automation, inputs: [], files } as LocalDetails;
      if (broken.has(automation.name))
        return { ...base, error: `${automation.name} does not compile` };
      const outline =
        automation.name === 'triage'
          ? [{ id: 'review', kind: 'invoke', target: 'notes', targetKind: 'agent' as const }]
          : [{ id: 'x', kind: 'step', type: 'code' }];
      return {
        ...base,
        manifest: {
          name: automation.name,
          inputSchema: { type: 'object' },
          outline,
        },
        digest: `${automation.name}:${source[automation.name]}`,
      };
    },
  });
  return {
    session,
    source,
    broken,
    resources,
    workflowUploads,
    agentPushes,
    sourcePushes,
    registrations,
  };
}

describe('dev session', () => {
  test('an agent the project never had runs as a draft: registered from the draft build, never made live', async () => {
    const missing = harness(false);
    const result = await missing.session.build(repo);
    expect(result.automations.find((a) => a.name === 'notes')?.error).toBeNull();
    expect(missing.registrations).toEqual([
      { source: { commit: missing.agentPushes[0], branch: 'eigenpal-dev/dev' } },
    ]);
    const existing = harness();
    const built = await existing.session.build(repo);
    expect(built.automations.find((a) => a.name === 'notes')?.error).toBeNull();
    expect(existing.registrations).toEqual([]);
  });

  test('an agent that replaces a live workflow of its name is registered once and runs by its own id', async () => {
    const h = harness(true, { notes: 'agent_notes' });
    await h.session.build(repo);
    h.source.notes = 'n2';
    const { automations } = await h.session.build(repo, ['agents/notes/agent.ts']);
    expect(automations.find((a) => a.name === 'notes')).toMatchObject({
      target: `agent_notes@${'n2'.padEnd(40, '0')}`,
      error: null,
    });
    expect(h.registrations).toHaveLength(1);
  });

  test('an agent the server does not register says so and stops no other automation', async () => {
    const { automations } = await harness(true, {}).session.build(repo);
    const notes = automations.find((a) => a.name === 'notes')!;
    expect(notes.target).toBeNull();
    expect(notes.error).toContain('did not register it');
    expect(automations.find((a) => a.name === 'triage')).toMatchObject({
      target: expect.stringContaining('wf_triage@'),
      error: null,
    });
  });

  test('a broken agent edit preserves the last good agent and dependent workflow drafts', async () => {
    const h = harness();
    const before = await h.session.build(repo);
    h.source.notes = 'n2';
    h.broken.add('notes');
    const after = await h.session.build(repo, ['shared/policy.ts']);
    expect(after.automations.find((a) => a.name === 'notes')?.target).toBe(
      before.automations.find((a) => a.name === 'notes')?.target
    );
    expect(after.automations.find((a) => a.name === 'notes')?.error).toBe('notes does not compile');
    // A draft that cannot run is never uploaded.
    expect(h.agentPushes).toHaveLength(1);
    expect(after.automations.find((a) => a.name === 'triage')?.target).toBe(
      before.automations.find((a) => a.name === 'triage')?.target
    );
  });
  test('first build uploads every automation, the workflows from one commit of the working tree', async () => {
    const h = harness();
    const { automations } = await h.session.build(repo);

    expect(h.agentPushes).toHaveLength(1);
    expect(h.sourcePushes).toHaveLength(1);
    const commit = 't1i1n1'.padEnd(40, '0');
    expect(h.workflowUploads).toEqual([
      `triage:${commit}@eigenpal-dev/dev-workflows`,
      `intake:${commit}@eigenpal-dev/dev-workflows`,
    ]);
    expect(automations.map((a) => [a.name, a.target, a.error])).toEqual([
      ['triage', 'wf_triage@0.0.1', null],
      ['intake', 'wf_intake@0.0.2', null],
      ['notes', `agent_notes@${'n1'.padEnd(40, '0')}`, null],
    ]);
  });

  test('a save without a real change uploads nothing', async () => {
    const h = harness();
    await h.session.build(repo);
    const { uploaded } = await h.session.build(repo, ['workflows/intake/workflow.ts', 'README.md']);
    expect(uploaded).toEqual([]);
    expect(h.workflowUploads).toHaveLength(2);
    expect(h.agentPushes).toHaveLength(1);
  });

  test('editing one workflow uploads only that workflow', async () => {
    const h = harness();
    await h.session.build(repo);
    h.source.intake = 'i2';
    const { uploaded } = await h.session.build(repo, ['workflows/intake/workflow.ts']);
    expect(uploaded).toEqual(['intake v0.0.3']);
    expect(h.agentPushes).toHaveLength(1);
    expect(h.sourcePushes).toHaveLength(2);
  });

  test('editing a file a workflow imports uploads that workflow again, built with it', async () => {
    const h = harness();
    await h.session.build(repo);
    const docx = 'workflows/intake/offer-letter.docx';
    h.resources[docx] = [`${docx}:1`];
    const added = await h.session.build(repo, [docx]);
    // Only intake imports the template; triage is not uploaded.
    expect(added.uploaded).toEqual(['intake v0.0.3']);
    expect(h.sourcePushes).toHaveLength(2);
    expect(h.workflowUploads.at(-1)).toBe(
      `intake:${`t1i1n1${docx}:1`.padEnd(40, '0')}@eigenpal-dev/dev-workflows`
    );
    h.resources[docx] = [`${docx}:2`];
    const edited = await h.session.build(repo, [docx]);
    expect(edited.uploaded).toEqual(['intake v0.0.4']);
    // A save that leaves the folder as it was uploads nothing.
    const again = await h.session.build(repo, [docx]);
    expect(again.uploaded).toEqual([]);
  });

  test('the imported files and skill folders among the files a workflow imports', () => {
    expect(
      importedFilePaths([
        'workflows/intake/workflow.ts',
        'workflows/intake/offer-letter.docx',
        'policies/style.md',
        'skills/checks/SKILL.md',
        'skills/checks/scripts/check.py',
        'shared/rule.ts',
      ])
    ).toEqual(['policies/style.md', 'skills/checks', 'workflows/intake/offer-letter.docx']);
  });

  test('editing an agent pushes a new draft and uploads the workflows that call it again', async () => {
    const h = harness();
    await h.session.build(repo);
    h.source.notes = 'n2';
    const { uploaded, automations } = await h.session.build(repo, ['agents/notes/agent.ts']);
    expect(uploaded).toEqual([`agents at ${'n2'.padEnd(12, '0')}`, 'triage v0.0.3']);
    // The workflow's draft is built from a commit that holds the edited agent.
    expect(h.workflowUploads.at(-1)).toBe(
      `triage:${'t1i1n2'.padEnd(40, '0')}@eigenpal-dev/dev-workflows`
    );
    expect(automations.find((a) => a.name === 'notes')!.target).toBe(
      `agent_notes@${'n2'.padEnd(40, '0')}`
    );
  });

  test('a compile error keeps the last good draft runnable and reports the error', async () => {
    const h = harness();
    await h.session.build(repo);
    h.broken.add('intake');
    const { automations, uploaded } = await h.session.build(repo, ['workflows/intake/workflow.ts']);
    expect(uploaded).toEqual([]);
    expect(automations.find((a) => a.name === 'intake')).toMatchObject({
      target: 'wf_intake@0.0.2',
      error: 'intake does not compile',
    });

    h.broken.delete('intake');
    h.source.intake = 'i3';
    const fixed = await h.session.build(repo, ['workflows/intake/workflow.ts']);
    expect(fixed.automations.find((a) => a.name === 'intake')).toMatchObject({ error: null });
  });

  test('a workflow whose build failed is rebuilt when a file outside its folder is saved', async () => {
    const h = harness();
    await h.session.build(repo);
    // The fault is in a helper the workflow imports; a failed build does not know its files.
    h.broken.add('intake');
    await h.session.build(repo, ['workflows/intake/workflow.ts']);
    h.broken.delete('intake');
    h.source.intake = 'i2';
    const fixed = await h.session.build(repo, ['shared/parse.ts']);
    expect(fixed.automations.find((a) => a.name === 'intake')).toMatchObject({
      target: 'wf_intake@0.0.3',
      error: null,
    });
  });

  test('the watcher skips dependency and build folders', () => {
    expect(ignoredPath('node_modules/x/index.js')).toBe(true);
    expect(ignoredPath('agents/notes/eigenpal_modules/a.ts')).toBe(true);
    expect(ignoredPath('.git/index')).toBe(true);
    expect(ignoredPath('workflows/triage/workflow.ts')).toBe(false);
    expect(ignoredPath('letters/offer/~$offer.docx')).toBe(true);
    expect(ignoredPath('letters/offer/.DS_Store')).toBe(true);
    expect(ignoredPath('letters/offer/offer.docx')).toBe(false);
  });

  test('the terminal reports an error once, and again only when it is fixed or changes', () => {
    const row = (name: string, error: string | null): SessionAutomation => ({
      kind: 'workflow',
      name,
      target: `wf_${name}@0.0.1`,
      error,
      updatedAt: '2026-11-04T00:00:00Z',
    });
    const broken = [row('intake', 'line 3: unexpected token'), row('triage', null)];
    expect(sessionChanges(broken, broken)).toEqual([]);
    expect(
      sessionChanges(broken, [row('intake', 'line 4: missing return type'), row('triage', null)])
    ).toEqual([{ type: 'broken', automation: row('intake', 'line 4: missing return type') }]);
    expect(
      sessionChanges(broken, [row('intake', null)]).map((c) => [c.type, c.automation.name])
    ).toEqual([
      ['fixed', 'intake'],
      ['removed', 'triage'],
    ]);
    expect(sessionChanges([], [row('kyc', null)])).toEqual([
      { type: 'added', automation: row('kyc', null) },
    ]);
  });

  test('a dev draft gets its dataset through the draft route, and a failed sync is reported, never ready', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dev-dataset-'));
    try {
      mkdirSync(join(root, 'workflows/intake/dataset/eur'), { recursive: true });
      writeFileSync(join(root, 'workflows/intake/dataset/eur/input.json'), '{"amount":30}');
      writeFileSync(join(root, 'workflows/intake/dataset/eur/expected.json'), '{"ok":true}');
      const posts: string[] = [];
      let refuse = false;
      let clock = Date.parse('2026-12-04T10:00:00Z');
      const session = new DevSession({
        config: { apiKey: 'k', baseUrl: 'http://x' } as CliConfig,
        now: () => new Date(clock),
        client: {
          get: async () => ({}),
          post: async (path) => {
            posts.push(path);
            // Creating examples one by one is a dataset edit: a commit a draft cannot make.
            if (path.endsWith('/examples') || refuse)
              throw new Error(
                "This automation's dataset cannot be changed: EigenPal cannot reach its project's repository."
              );
            return {
              ready: true,
              missing: [],
              examples: [{ name: 'eur', example: '0123456789ab-eur' }],
            };
          },
        },
        uploadAgent: async () => ({
          commit: 'c'.repeat(40),
          branch: 'b',
          tree: 't',
          reused: false,
        }),
        uploadWorkflow: async () => ({
          version: '0.0.1',
          target: 'wf_intake@0.0.1',
          created: false,
          reused: false,
          buildWaitMs: 0,
        }),
        details: async (_repo, automation) =>
          ({
            automation,
            inputs: [],
            files: [automation.dir],
            manifest: { name: 'intake', inputSchema: {}, outline: [] },
            digest: 'd1',
          }) as LocalDetails,
      });
      const local: RepoContext = { root, automations: [intake], queues: [], diagnostics: [] };

      const first = (await session.build(local)).automations[0]!;
      expect(posts).toEqual(['/v1/automations/wf_intake/dataset/draft']);
      expect(first.evalError).toBeNull();
      expect(first.evalSuite?.cases).toEqual([
        { id: 'eur', name: 'eur', example: '0123456789ab-eur' },
      ]);
      expect(view([first])[0]).toMatchObject({ state: 'ready', datasetError: null });

      // Nothing changed: nothing is sent again.
      await session.build(local, ['workflows/intake/workflow.ts']);
      expect(posts).toHaveLength(1);

      // The server refuses: the draft still runs, but it is not reported as ready.
      refuse = true;
      const expectedFile = join(root, 'workflows/intake/dataset/eur/expected.json');
      // One change time for both edits of this file, as quick saves get on a coarse file clock.
      const fileClock = new Date('2026-12-04T10:00:00Z');
      writeFileSync(expectedFile, '{"ok":false}');
      utimesSync(expectedFile, fileClock, fileClock);
      const failed = (await session.build(local, ['workflows/intake/dataset/eur/expected.json']))
        .automations[0]!;
      expect(failed.evalError).toContain('cannot reach');
      expect(view([failed])[0]).toMatchObject({ state: 'dataset_not_synced' });
      expect(sessionChanges([first], [failed]).map((c) => c.type)).toEqual(['dataset_failed']);
      expect(sessionChanges([failed], [first]).map((c) => c.type)).toEqual(['dataset_synced']);

      // While it keeps failing, a save that changes neither the draft nor the folder does not send it
      // again until the delay is over; the failure stays reported.
      const sent = posts.length;
      clock += 5_000;
      const waiting = (await session.build(local, ['workflows/intake/workflow.ts']))
        .automations[0]!;
      expect(posts).toHaveLength(sent);
      expect(waiting.evalError).toContain('cannot reach');
      clock += datasetRetryDelay(1);
      await session.build(local, ['workflows/intake/workflow.ts']);
      expect(posts).toHaveLength(sent + 1);
      // The delay doubles after the second failure.
      expect(datasetRetryDelay(2)).toBe(2 * datasetRetryDelay(1));
      clock += datasetRetryDelay(1);
      await session.build(local, ['workflows/intake/workflow.ts']);
      expect(posts).toHaveLength(sent + 1);
      // A change to the folder is sent at once, and a success clears the failure.
      // The edit keeps the file's size and its change time: only its content tells.
      refuse = false;
      writeFileSync(expectedFile, '{"ok":"yes"}');
      utimesSync(expectedFile, fileClock, fileClock);
      const fixed = (await session.build(local, ['workflows/intake/dataset/eur/expected.json']))
        .automations[0]!;
      expect(posts).toHaveLength(sent + 2);
      expect(fixed.evalError).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('importedFilesStamp', () => {
  test('ignores Office lock files and hidden junk, so opening a template in Word uploads nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-stamp-'));
    try {
      const dir = join(root, 'letters/offer');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), 'Fill offers.\n');
      writeFileSync(join(dir, 'offer.docx'), 'bytes');
      const before = importedFilesStamp(root, ['letters/offer']);
      // What Word, Finder and Windows write next to an open document.
      writeFileSync(join(dir, '~$offer.docx'), 'lock');
      writeFileSync(join(dir, '~WRL0001.tmp'), 'temp');
      writeFileSync(join(dir, '.DS_Store'), 'finder');
      writeFileSync(join(dir, 'Thumbs.db'), 'thumbs');
      expect(importedFilesStamp(root, ['letters/offer'])).toEqual(before);
      // A real edit still counts.
      writeFileSync(join(dir, 'offer.docx'), 'new bytes');
      expect(importedFilesStamp(root, ['letters/offer'])).not.toEqual(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test('Studio receives the public draft kind while the CLI builds a workflow', () => {
  const draft = {
    kind: 'workflow',
    name: 'invoice',
    target: null,
    error: null,
    updatedAt: 'now',
  } as const;
  expect(sessionWire([draft, { ...draft, documentKind: 'extractor' }])).toEqual([
    draft,
    { ...draft, kind: 'extractor' },
  ]);
});
