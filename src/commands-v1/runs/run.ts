import type { RunAddress } from '@eigenpal/types';
import {
  CliError,
  defineCommand,
  NO_WAIT,
  resolveContext,
  TIMEOUT,
  timeoutOf,
  warning,
  type HandlerContext,
} from '../../kernel';
import { isAutomationId } from '../../lib/automation-id';
import { buildRunInput, readExampleInput } from './lib/inputs';
import { failedStepModel } from './lib/records';
import {
  finish,
  followRun,
  getRun,
  prepareDraft,
  projectPrefix,
  resolveRunTarget,
  splitVersion,
  startedId,
  startRun,
} from './lib/start';
import { RUN_RESULT, runView, type RunContext } from './lib/view';

export const run = defineCommand({
  path: 'run',
  sdk: {
    op: 'runs.start',
    custom: true,
    also: [
      'automations.get',
      'projects.status',
      'runs.get',
      'runs.steps.get',
      'runs.events.list',
      'files.uploads.create',
      'files.create',
      'files.uploads.get',
      'files.uploads.complete',
      'files.uploads.parts.list',
      'files.uploads.parts.presign',
      'files.uploads.chunks.put',
      'files.uploads.abort',
    ],
  },
  lane: 'R',
  group: 'project',
  summary:
    'Run an automation and wait for the result. In a project folder the local source runs as a draft; nothing live changes.',
  description:
    'It waits until the run ends: seconds for code steps, often a minute or more with AI steps on documents. Without a terminal stdout is the one JSON document at the end, and a wait over 10s writes one `waiting: ...` line to stderr (then every 30s), so it is not a stall. --no-wait returns the run at once; `eigenpal runs get <run> --wait` follows it. A run that stops for a person (a review step) ends the wait too, with exit 0 and status `waiting`, not `succeeded`: it is not finished. A script checks `status`, not only the exit code; piped, a `waiting:` line on stderr says so. The inputs and a ready command: `eigenpal automations get <automation>`. A pushed branch other than the production branch builds a preview; run it before merging with @<branch> or @<commit> of its newest build (`eigenpal status` lists the previews).',
  usage: '[<project>/]<automation>[@<version|range|live|branch|commit>] [file]',
  args: [
    {
      name: 'automation',
      summary:
        'Name, path or id; <project>/<automation> for another project. Optionally @<version>: @live (what is live, not the local source), @1.2.3, @^1, @<commit> (7 or more characters) or @<branch> (the preview of a pushed branch)',
      required: true,
    },
    {
      name: 'file',
      summary:
        "The document to run on (for an automation with one file input), or a JSON file whose keys are the automation's inputs (the whole input, as --input @<file>; a dataset example's input.json works)",
    },
  ],
  flags: [
    {
      name: 'input',
      type: 'string',
      value: '<name=value|json|@file|->',
      repeatable: true,
      summary:
        'One input as name=value (repeatable), or the whole input as JSON, @file or -. A file input takes a path (repeat it for a list of files); for any other input @path reads the value from that file, so text that starts with @ goes in JSON: --input \'{"name": "@text"}\'',
    },
    {
      name: 'example',
      type: 'string',
      value: '<name>',
      summary: 'Use the input of dataset/<name>/ (no grading: that is eval)',
    },
    {
      name: 'tag',
      type: 'string',
      value: '<tag>',
      repeatable: true,
      summary: 'Tag the run (repeatable)',
    },
    { name: 'jsonl', type: 'boolean', summary: 'Stream events as JSON lines, the run itself last' },
    NO_WAIT,
    TIMEOUT,
  ],
  examples: [
    'eigenpal run invoice-extraction ./samples/inv-001.pdf',
    'eigenpal run payment-review --input amount=7200 --input approved=true --input beneficiary="Example supplier"',
    'eigenpal run payment-review --input @case.json',
    'eigenpal run payment-review --example over-limit-eur',
    'eigenpal run invoice-extraction@feature/new-vendor ./samples/inv-001.pdf',
  ],
  result: [...RUN_RESULT, 'next[]'],
  exitCodes: {
    0: 'succeeded, or stopped for a person (a review step): status waiting, waitingFor names the review, or says that this key cannot open it, and the run carries on once it is done (next opens the review when it can be opened, then follows the run)',
    1: "the run failed; every step's output: eigenpal runs get <run> --full",
    2: 'bad input: eigenpal automations get <automation>',
    3: 'still running: eigenpal runs get <run> --wait',
    4: 'not signed in: eigenpal auth login',
    5: 'no such automation: eigenpal automations list; or @<branch> has no preview because its commit is already live (not_found): next[0] runs <automation>@live',
  },
  confirm: 'reversible',
  seeAlso: [
    'eigenpal automations get <automation>',
    'eigenpal runs get <run>',
    'eigenpal eval <automation>',
  ],
  handler: (ctx) => runHandler(ctx),
});

async function runHandler(ctx: HandlerContext): Promise<void> {
  // `<project>/<automation>` outside a clone names its own project.
  // An id says its project too.
  const first = splitVersion(String(ctx.args.automation)).name;
  const named = projectPrefix(first) ?? (isAutomationId(first) ? first : null);
  const resolved = await resolveContext(
    ctx,
    named ? { preferProject: true } : { needProject: true }
  );
  const { name: automationName, version } = splitVersion(String(ctx.args.automation));
  // `@<branch>` waits for the branch's newest commit to be previewed, within --timeout.
  const target = await resolveRunTarget(resolved, String(ctx.args.automation), {
    timeoutMs: timeoutOf(ctx),
    again: 'eigenpal status',
    liveCommand: [
      `eigenpal run ${automationName}@live`,
      ...(typeof ctx.flags.example === 'string' ? [`--example ${ctx.flags.example}`] : []),
    ].join(' '),
  });
  if (target.mode === 'live' && !target.repo && version === null) {
    const slug = resolved.project?.slug ?? resolved.project?.ref ?? '<project>';
    warning(
      'runs_live',
      `Not in a clone of ${slug}, so this runs what is live. To run your own changes as a draft, \`eigenpal clone ${slug}\` and run it in that folder.`
    );
  }
  let example: { input: Record<string, unknown>; dir: string } | undefined;
  if (typeof ctx.flags.example === 'string') {
    const automation = target.automation;
    if (!target.repo || !automation)
      throw new CliError('not_a_project', '--example reads dataset/<name>/ of a project folder.', {
        hint: 'Run it inside the project folder that holds the automation.',
      });
    example = readExampleInput(target.repo.root, automation.dir, ctx.flags.example);
  }
  // Checked before anything is uploaded.
  const input = buildRunInput(
    target.name,
    target.fields,
    {
      input: (ctx.flags.input as string[]) ?? [],
      file: typeof ctx.args.file === 'string' ? ctx.args.file : undefined,
      example,
    },
    target.inputSchema
  );
  const tags = [...((ctx.flags.tag as string[]) ?? [])];
  let address: RunAddress;
  let buildMs: number | null = null;
  let buildQueuedMs: number | null = null;
  if (target.mode === 'draft') {
    const building = performance.now();
    const draft = await prepareDraft(resolved, target);
    address = draft.address;
    buildMs = Math.round(performance.now() - building);
    buildQueuedMs = Math.min(buildMs, draft.buildWaitMs);
    tags.push('dev');
  } else address = target.address;

  const started = await startRun(resolved.client, address, input, tags);
  const id = startedId(started);
  const view: RunContext = {
    baseUrl: resolved.baseUrl,
    project: resolved.project?.slug ?? resolved.project?.ref ?? null,
    source: target.mode,
    automation: target.name,
    buildMs,
    buildQueuedMs,
  };
  const jsonl = ctx.flags.jsonl === true;
  if (ctx.flags.wait === false) {
    const record = runView({ ...started, id }, view);
    return finish(record, { jsonl, timedOut: false, next: [`eigenpal runs get ${id} --wait`] });
  }
  const { run, timedOut } = await followRun(resolved.client, id, {
    timeoutMs: timeoutOf(ctx),
    jsonl,
  });
  const final = timedOut ? run : await getRun(resolved.client, id);
  const record = runView(final, view);
  await failedStepModel(resolved.client, final, record);
  finish(record, { jsonl, timedOut });
}
