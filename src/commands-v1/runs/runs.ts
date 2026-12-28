import { PUBLIC_AUTOMATION_KINDS } from '@eigenpal/types';
import {
  AUTOMATION_FILTER,
  defineCommand,
  DRY_RUN,
  LIST_FLAGS,
  NO_WAIT,
  outFlag,
  TIMEOUT,
  WAIT,
} from '../../kernel';
import { handlers } from './lib/records';
import { RUN_RESULT } from './lib/view';

const RUN_ARG = { name: 'run', summary: 'Run id (run_...)', required: true };

export const runsList = defineCommand({
  path: 'runs list',
  sdk: { op: 'runs.list', also: ['automations.list', 'automations.get', 'projects.list'] },
  lane: 'R',
  group: 'records',
  summary: 'List runs, newest first by when each was created.',
  description:
    "Every run you can see in the project (in a clone, or with --project; else in every project you can open), newest first by when each run was created (CREATED; a run that waited for a build or a worker starts later), over all of its history (--since and --until narrow it): live runs and your own draft runs (`eigenpal run` in a clone; other people's drafts are private to them). Runs another run started (an agent or sub-workflow a step invoked) are left out: `eigenpal runs get <run>` lists them, and --automation <name> keeps one automation's runs, those included (for a workflow other workflows run as a step, also the runs that ran it inside their own); in a clone that also finds an automation that was never released, by its draft runs.",
  flags: [
    AUTOMATION_FILTER,
    {
      name: 'status',
      type: 'string',
      value: '<status>',
      choices: ['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'],
      summary: 'Only runs in this status',
    },
    {
      name: 'kind',
      type: 'string',
      value: '<kind>',
      choices: PUBLIC_AUTOMATION_KINDS,
      summary: 'Only runs of this kind of automation',
    },
    {
      name: 'since',
      type: 'string',
      value: '<duration|date>',
      summary: 'Started after: 2h, 7d or an ISO date',
    },
    { name: 'until', type: 'string', value: '<date>', summary: 'Started before this ISO date' },
    {
      name: 'tag',
      type: 'string',
      value: '<tag>',
      repeatable: true,
      summary: 'Only runs with this tag (repeatable: any of the tags)',
    },
    { name: 'experiment', type: 'string', value: '<id>', summary: 'Only runs of this experiment' },
    {
      name: 'example',
      type: 'string',
      value: '<name>',
      summary: 'Only runs of this dataset example',
    },
    ...LIST_FLAGS,
  ],
  examples: [
    'eigenpal runs list',
    'eigenpal runs list --automation invoice-extraction --status failed',
    'eigenpal runs list --since 2h --limit 10',
    'eigenpal runs list --experiment evb_41 --all',
  ],
  result: [
    'items[]{id,automation,project,kind (workflow, agent, parser or extractor),source (live, draft or preview),trigger (what started it: api, cli, eval, ...),parentRunId,status,createdAt (the order of the list),startedAt,durationMs (worked time, without queue and review waits),error{code,reason (the business reason code of a fail step, or null),step,message},url}',
    'nextCursor',
  ],
  exitCodes: { 0: 'listed', 2: 'bad filter value', 4: 'not signed in: eigenpal auth login' },
  confirm: 'read',
  seeAlso: ['eigenpal runs get <run>'],
  handler: (ctx) => handlers.list(ctx),
});

export const runsGet = defineCommand({
  path: 'runs get',
  sdk: { op: 'runs.get', also: ['runs.steps.get'] },
  lane: 'R',
  group: 'records',
  summary: 'A run: its status, output, error and a step summary.',
  args: [RUN_ARG],
  flags: [
    WAIT,
    TIMEOUT,
    {
      name: 'step',
      type: 'string',
      value: '<name>',
      repeatable: true,
      summary: 'Only this step: its input, output, error and timings (repeat it for several steps)',
    },
    { name: 'full', type: 'boolean', summary: 'Include step outputs' },
  ],
  examples: [
    'eigenpal runs get exec_8f2a',
    'eigenpal runs get exec_8f2a --wait',
    'eigenpal runs get exec_8f2a --step parse --step classify',
    'eigenpal runs get exec_8f2a --full',
  ],
  result: [...RUN_RESULT, 'next[]'],
  exitCodes: {
    0: 'shown (with --wait: it succeeded, or waits for a person)',
    1: 'with --wait: the run failed',
    3: 'with --wait: still running when the timeout ran out',
    5: 'no such run: eigenpal runs list',
  },
  confirm: 'read',
  seeAlso: [
    'eigenpal runs logs <run>',
    'eigenpal runs download <run>',
    'eigenpal runs evidence <run>',
  ],
  handler: (ctx) => handlers.get(ctx),
});

export const runsLogs = defineCommand({
  path: 'runs logs',
  sdk: { op: 'runs.events.list', custom: true, also: ['runs.get', 'runs.trace.get'] },
  lane: 'R',
  group: 'records',
  summary: 'Print the log of a run, as text (or JSON lines with --out).',
  args: [RUN_ARG],
  flags: [
    { name: 'follow', type: 'boolean', summary: 'Keep printing while it runs' },
    outFlag('Write the raw trace (JSON lines) to this file'),
  ],
  examples: [
    'eigenpal runs logs exec_8f2a',
    'eigenpal runs logs exec_8f2a --follow',
    'eigenpal runs logs exec_8f2a --out trace.jsonl',
  ],
  result: ['lines[]'],
  exitCodes: { 0: 'printed', 5: 'no such run: eigenpal runs list' },
  confirm: 'read',
  content: true,
  seeAlso: ['eigenpal runs get <run>'],
  handler: (ctx) => handlers.logs(ctx),
});

export const runsDownload = defineCommand({
  path: 'runs download',
  sdk: {
    op: 'runs.artifacts.list',
    custom: true,
    also: ['runs.get', 'runs.artifacts.get'],
    summary:
      'Download the files of a run: its output files (`output/...`), the files it was started with (`input/...`), the files of its review (`expected/...`) and, for an agent, the records of its work such as `trace.jsonl`. `paths` takes files or folders of them: `["output"]` for the output files only.',
  },
  lane: 'R',
  group: 'records',
  summary:
    'Download the output files of a run (all of them without paths), or an input file by its input/ path.',
  description:
    'Without paths it saves every output file. A file the run was started with shows in its input as {"$file": "input/<path>"}: a file stored with the run, not on your disk. Name that path to download it; it is saved under the same input/ path in the folder, so the reference names the saved file.',
  args: [RUN_ARG, { name: 'path', summary: 'Only these files', variadic: true }],
  flags: [outFlag('Folder to write into (default ./runs/<run>/), or - for stdout')],
  examples: [
    'eigenpal runs download exec_8f2a',
    'eigenpal runs download exec_8f2a offer/offer.docx --out ./out',
    'eigenpal runs download exec_8f2a offer/offer.docx --out -',
    'eigenpal runs download exec_8f2a input/contract/file_9c1d-contract.pdf',
  ],
  result: ['id', 'files[]{path,bytes,savedTo (absolute)}'],
  exitCodes: { 0: 'downloaded', 5: 'no such run or file: eigenpal runs get <run>' },
  confirm: 'read',
  seeAlso: ['eigenpal runs get <run>'],
  handler: (ctx) => handlers.download(ctx),
});

export const runsEvidence = defineCommand({
  path: 'runs evidence',
  sdk: { op: 'runs.evidence.get', also: ['projects.list'] },
  lane: 'R',
  group: 'records',
  summary: 'Download lineage, a parsed document or a rendered PDF from a run.',
  description:
    'Copy the reference from the run output. Pass its artifactId and, for JSON, its sha256. The CLI checks the downloaded bytes before writing the file.',
  args: [RUN_ARG],
  flags: [
    {
      name: 'artifact-id',
      type: 'string',
      required: true,
      value: '<id>',
      summary: 'The artifactId from the evidence reference',
    },
    {
      name: 'sha256',
      type: 'string',
      value: '<sha256>',
      summary: 'SHA-256 from the reference (required for JSON)',
    },
    outFlag(),
  ],
  examples: [
    'eigenpal runs evidence exec_8f2a --artifact-id "$ARTIFACT_ID" --sha256 "$SHA256" --out lineage.json',
    'eigenpal runs evidence exec_8f2a --artifact-id "$PARSED_ID" --sha256 "$PARSED_SHA256" --out parsed.json',
    'eigenpal runs evidence exec_8f2a --artifact-id "$PDF_ID" --out rendered.pdf',
  ],
  result: ['id', 'files[]{path,bytes,savedTo (absolute),sha256}'],
  exitCodes: {
    0: 'downloaded',
    5: 'no such run or evidence',
    6: 'the evidence does not match the supplied SHA-256',
  },
  confirm: 'read',
  seeAlso: ['eigenpal runs get <run>', 'eigenpal verification submit <queue> <record>'],
  handler: (ctx) => handlers.evidence(ctx),
});

export const runsCancel = defineCommand({
  path: 'runs cancel',
  sdk: { op: 'runs.cancel', also: ['runs.get'] },
  lane: 'R',
  group: 'records',
  summary: 'Cancel a queued, running or waiting run and the runs it started.',
  args: [RUN_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal runs cancel exec_8f2a --yes',
    'eigenpal runs cancel exec_8f2a --dry-run',
    'eigenpal runs cancel exec_8f2a --yes --json',
  ],
  result: ['id', 'status', 'changed', 'url'],
  exitCodes: {
    0: 'cancelled (changed false when it had ended and nothing below it was open)',
    2: 'needs --yes without a terminal',
    5: 'no such run: eigenpal runs list',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal runs get <run>'],
  handler: (ctx) => handlers.cancel(ctx),
});

export const runsRerun = defineCommand({
  path: 'runs rerun',
  sdk: { op: 'runs.rerun', also: ['runs.get'] },
  lane: 'R',
  group: 'records',
  summary: 'Run the same input again, on what is live or another version.',
  usage: '<run>[@<version|range|live|original>]',
  args: [
    {
      name: 'run',
      summary:
        'The run id. Optionally @<version>: @live (default, except for a run of a draft or preview: @original), @original (the version it ran on), @1.8.0, @^1 or @<commit>',
      required: true,
    },
  ],
  flags: [NO_WAIT, TIMEOUT],
  examples: [
    'eigenpal runs rerun exec_8f2a',
    'eigenpal runs rerun exec_8f2a@1.8.0',
    'eigenpal runs rerun exec_8f2a@original',
    'eigenpal runs rerun exec_8f2a --no-wait',
  ],
  result: [...RUN_RESULT, 'next[]'],
  exitCodes: {
    0: 'succeeded',
    1: 'the new run failed',
    3: 'still running: eigenpal runs get <run> --wait',
    5: 'no such run: eigenpal runs list',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal runs compare <run> <other-run>'],
  handler: (ctx) => handlers.rerun(ctx),
});

export const runsCompare = defineCommand({
  path: 'runs compare',
  sdk: {
    local: 'Compares two runs on this machine; read each with runs.get.',
    also: ['runs.get', 'runs.steps.get'],
  },
  lane: 'R',
  group: 'records',
  summary: 'Compare the outputs and steps of two runs.',
  args: [RUN_ARG, { name: 'other-run', summary: 'The run to compare with', required: true }],
  flags: [
    { name: 'step', type: 'string', value: '<name>', summary: 'Compare only this step' },
    { name: 'ignore-dates', type: 'boolean', summary: 'Ignore values that are dates' },
    { name: 'exit-code', type: 'boolean', summary: 'Exit 1 when they differ' },
  ],
  examples: [
    'eigenpal runs compare exec_8f2a exec_7c1d',
    'eigenpal runs compare exec_8f2a exec_7c1d --step parse',
    'eigenpal runs compare exec_8f2a exec_7c1d --ignore-dates --exit-code',
  ],
  result: [
    'run',
    'otherRun',
    'step',
    'same',
    'differences[]{path,before (other run),after (this run)}',
  ],
  exitCodes: { 0: 'compared', 1: 'with --exit-code: they differ', 5: 'no such run' },
  confirm: 'read',
  seeAlso: ['eigenpal runs get <run>'],
  handler: (ctx) => handlers.compare(ctx),
});

export const runsCommands = [
  runsList,
  runsGet,
  runsLogs,
  runsDownload,
  runsEvidence,
  runsCancel,
  runsRerun,
  runsCompare,
];
