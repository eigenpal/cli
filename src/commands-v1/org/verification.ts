import { defineCommand, LIST_FLAGS, outFlag, TIMEOUT, WAIT, type FlagDef } from '../../kernel';
import {
  downloadEvidence,
  downloadTaskFile,
  getTask,
  listQueues,
  submitRecord,
  submitRun,
} from './lib/verification';

const TASK_ARG = { name: 'task', summary: 'Verification task id (hrt_...)', required: true };
const QUEUE_ARG = { name: 'queue-id', summary: 'Queue name, or its id (vq_...)', required: true };
const SUBMIT_FLAGS: FlagDef[] = [
  {
    name: 'external-id',
    type: 'string',
    value: '<id>',
    summary: 'Your own id of the record, returned with the decision',
  },
  {
    name: 'idempotency-key',
    type: 'string',
    value: '<key>',
    summary: 'The same key and request again return the same task (default: a new key)',
  },
];
const SUBMITTED = [
  'id',
  'queue',
  'queueId',
  'status',
  'externalId',
  'idempotencyKey',
  'changed',
  'url',
];

export const verificationQueuesList = defineCommand({
  path: 'verification queues list',
  sdk: {
    op: 'verification.queues.list',
    also: ['projects.list'],
    options: { archived: 'includeArchived' },
  },
  lane: 'O',
  group: 'records',
  summary: 'The verification queues you can use, and the Studio page that manages each.',
  description:
    'A queue is a queue.ts in the project. Who may submit, review or manage it, and who a task is assigned to, is set by a signed-in queue manager on its url, never with an API key.',
  flags: [
    { name: 'archived', type: 'boolean', summary: 'Also queues no longer in the live project' },
    ...LIST_FLAGS,
  ],
  examples: [
    'eigenpal verification queues list',
    'eigenpal verification queues list --project finance-ops',
    'eigenpal verification queues list --archived --json',
  ],
  result: ['items[]{id,name,projectId,description,canSubmit,archivedAt,url}', 'nextCursor'],
  exitCodes: { 0: 'listed', 4: 'not signed in or not allowed' },
  confirm: 'read',
  seeAlso: ['eigenpal verification submit <queue> <record>'],
  handler: listQueues,
});

export const verificationSubmit = defineCommand({
  path: 'verification submit',
  usage: '<queue> <record|@file|->',
  sdk: {
    op: 'verification.tasks.create',
    also: [
      'verification.queues.list',
      'projects.list',
      'files.create',
      'files.uploads.create',
      'files.uploads.complete',
      'files.uploads.parts.list',
      'files.uploads.parts.presign',
      'files.uploads.chunks.put',
      'files.uploads.abort',
    ],
  },
  lane: 'O',
  group: 'records',
  summary: 'Send a record to a queue for a person to check.',
  description:
    'The record is JSON: {"data": {...}}, with optional fields (evidence by JSON pointer), documents, lineage and files. Run handles cannot supply evidence across instances. Attach each original with --file <document id>=<path> matching documents[].id. On the original instance, use verification submit-run to include run evidence. With --idempotency-key, local files may total at most 2 MiB. For larger submissions, upload once via POST /v1/files or /v1/files/uploads and reuse "files": [{"id":"invoice","fileId":"file_7"}].',
  args: [
    QUEUE_ARG,
    { name: 'data', summary: 'The record: JSON, @<path> or - for stdin', required: true },
  ],
  flags: [
    {
      name: 'file',
      type: 'string',
      value: '<id>=<path>',
      repeatable: true,
      summary: 'Attach a document by its id in documents and field sources',
    },
    ...SUBMIT_FLAGS,
  ],
  examples: [
    'eigenpal verification submit invoice-checks @record.json',
    'eigenpal verification submit invoice-checks @record.json --file invoice=./invoice.pdf',
    'eigenpal verification submit invoice-checks \'{"data":{"total":12}}\' --external-id INV-7',
    'eigenpal verification submit invoice-checks - --idempotency-key inv-7',
  ],
  result: SUBMITTED,
  exitCodes: {
    0: 'submitted',
    2: 'invalid record, unreadable file or local files over 2 MiB with an explicit key',
    4: 'not signed in, or not a submitter of the queue',
    5: 'no such queue: eigenpal verification queues list',
    6: 'the idempotency key was used for another request',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal verification get <task>'],
  handler: submitRecord,
});

export const verificationSubmitRun = defineCommand({
  path: 'verification submit-run',
  usage: '<queue> <run>',
  sdk: { op: 'verification.tasks.fromRun', also: ['verification.queues.list', 'projects.list'] },
  lane: 'O',
  group: 'records',
  summary:
    'Send the output of a finished run to a queue for a person to check. The run stays as it is.',
  args: [QUEUE_ARG, { name: 'run-id', summary: 'Run id (exec_...)', required: true }],
  flags: SUBMIT_FLAGS,
  examples: [
    'eigenpal verification submit-run invoice-checks exec_12',
    'eigenpal verification submit-run invoice-checks exec_12 --external-id INV-7',
    'eigenpal verification submit-run invoice-checks exec_12 --project finance-ops --json',
  ],
  result: SUBMITTED,
  exitCodes: {
    0: 'submitted',
    4: 'not signed in, or not a submitter of the queue',
    5: 'no such queue or run',
    6: 'the run is not finished, or the idempotency key was used for another request',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal verification get <task>'],
  handler: submitRun,
});

export const verificationGet = defineCommand({
  path: 'verification get',
  sdk: { op: 'verification.tasks.get', also: ['projects.list'] },
  lane: 'O',
  group: 'records',
  summary:
    'The decision on a record you submitted: its status, and the corrected data once decided.',
  description:
    'result is null until a person approves or rejects. Then result.data is the complete corrected record, result.patch what changed and result.fields the evidence.',
  args: [TASK_ARG],
  flags: [WAIT, TIMEOUT],
  examples: [
    'eigenpal verification get hrt_12',
    'eigenpal verification get hrt_12 --wait --timeout 2h',
    'eigenpal verification get hrt_12 --json',
  ],
  result: [
    'id',
    'queueId',
    'status (preparing, pending, approved, rejected or cancelled)',
    'externalId',
    'version',
    'result{decision,data,patch,fields,documents,lineage,rows,reviewerId,reason,decidedAt}',
    'url',
  ],
  exitCodes: {
    0: 'shown, whatever was decided: read status',
    3: 'with --wait: not decided when the timeout ran out',
    5: 'no such task, or another account submitted it',
  },
  confirm: 'read',
  seeAlso: ['eigenpal verification evidence <task> <source|result>'],
  handler: getTask,
});

export const verificationDownload = defineCommand({
  path: 'verification download',
  sdk: { op: 'verification.tasks.files.content.get', also: ['projects.list'] },
  lane: 'O',
  group: 'records',
  summary: 'Download a document of a record you submitted.',
  args: [
    TASK_ARG,
    { name: 'file', summary: 'fileId of an entry of result.documents', required: true },
  ],
  flags: [outFlag()],
  examples: [
    'eigenpal verification download hrt_12 file_7',
    'eigenpal verification download hrt_12 file_7 --out ./checked/',
    'eigenpal verification download hrt_12 file_7 --out -',
  ],
  result: ['id', 'files[]{path,bytes,savedTo (absolute)}'],
  exitCodes: { 0: 'downloaded', 5: 'no such task or file' },
  confirm: 'read',
  seeAlso: ['eigenpal verification get <task>'],
  handler: downloadTaskFile,
});

export const verificationEvidence = defineCommand({
  path: 'verification evidence',
  usage: '<task> <source|result>',
  sdk: { op: 'verification.tasks.evidence.get', also: ['projects.list'] },
  lane: 'O',
  group: 'records',
  summary: 'Download the lineage of a record: where each value came from and who changed it.',
  description: 'The bytes are exactly those the sha256 of the lineage reference covers.',
  args: [
    TASK_ARG,
    {
      name: 'kind',
      summary: 'source (as submitted) or result (with the decisions)',
      required: true,
    },
  ],
  flags: [outFlag()],
  examples: [
    'eigenpal verification evidence hrt_12 result',
    'eigenpal verification evidence hrt_12 source --out ./evidence/',
    'eigenpal verification evidence hrt_12 result --out -',
  ],
  result: ['id', 'files[]{path,bytes,savedTo (absolute)}'],
  exitCodes: { 0: 'downloaded', 5: 'no such task, or it has no such evidence yet' },
  confirm: 'read',
  seeAlso: ['eigenpal verification get <task>'],
  handler: downloadEvidence,
});

export const verificationCommands = [
  verificationQueuesList,
  verificationSubmit,
  verificationSubmitRun,
  verificationGet,
  verificationDownload,
  verificationEvidence,
];
