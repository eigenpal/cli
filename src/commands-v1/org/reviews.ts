import { AUTOMATION_FILTER, defineCommand, DRY_RUN, LIST_FLAGS, outFlag } from '../../kernel';
import {
  approveReview,
  downloadReviewFile,
  getReview,
  listReviews,
  rejectReview,
  setReviewField,
} from './lib/reviews';

const TASK_ARG = { name: 'task', summary: 'Review task id (hrt_...)', required: true };

export const reviewsList = defineCommand({
  path: 'reviews list',
  sdk: {
    op: 'humanReviews.list',
    also: ['automations.list', 'automations.get', 'projects.list', 'projects.status'],
  },
  lane: 'O',
  group: 'records',
  summary:
    'Review tasks waiting for a person, oldest first, or decided ones by status, newest first.',
  flags: [
    AUTOMATION_FILTER,
    {
      name: 'status',
      type: 'string',
      value: '<pending|approved|rejected|cancelled|all>',
      choices: ['pending', 'approved', 'rejected', 'cancelled', 'all'],
      summary: 'Which tasks: waiting (pending, the default), decided ones, or all',
    },
    {
      name: 'waiting-since',
      type: 'duration',
      value: '<duration>',
      summary: 'Only tasks waiting at least this long',
    },
    ...LIST_FLAGS,
  ],
  examples: [
    'eigenpal reviews list',
    'eigenpal reviews list --automation payment-review',
    'eigenpal reviews list --waiting-since 1d',
    'eigenpal reviews list --status approved',
  ],
  result: [
    'items[]{id,status,run (null for a record no run waits on),automation,queue,queueId,externalId,assignedTo,assignedToName,subject,runSource,runStartedAt,fields,waitingSince,reviewer,decidedAt,url}',
    'nextCursor',
  ],
  exitCodes: { 0: 'listed' },
  confirm: 'read',
  seeAlso: ['eigenpal reviews get <task>'],
  handler: listReviews,
});

export const reviewsGet = defineCommand({
  path: 'reviews get',
  sdk: { op: 'humanReviews.get', also: ['projects.list'] },
  lane: 'O',
  group: 'records',
  summary: 'A review task: what it asks, its fields and its files.',
  args: [TASK_ARG],
  examples: [
    'eigenpal reviews get hrt_12',
    'eigenpal reviews get hrt_12 --json',
    'eigenpal reviews get hrt_12 --project finance-ops',
  ],
  result: [
    'id',
    'run',
    'automation',
    'queue',
    'externalId',
    'assignedTo',
    'assignedToName',
    'subject',
    'runSource',
    'runStartedAt',
    'fields[]{path,value,confirmed,reason,reasonText}',
    'files[]',
    'status',
    'reviewer',
    'decidedAt',
    'url',
  ],
  exitCodes: { 0: 'shown', 5: 'no such task: eigenpal reviews list' },
  confirm: 'read',
  seeAlso: ['eigenpal reviews set <task> <path> <value>', 'eigenpal reviews approve <task>'],
  handler: getReview,
});

export const reviewsSet = defineCommand({
  path: 'reviews set',
  usage: '<task> <path> <value|@file|->',
  sdk: { op: 'humanReviews.confirmField', also: ['humanReviews.get', 'projects.list'] },
  lane: 'O',
  group: 'records',
  summary: 'Set one field of a review task. Does not approve it.',
  args: [
    TASK_ARG,
    { name: 'path', summary: 'Field path', required: true },
    {
      name: 'value',
      summary:
        'New value: text, @<path> to read a file (a long email, a JSON object with --json-value), - for stdin, or @@<text> for a value that starts with @',
      required: true,
    },
  ],
  flags: [
    { name: 'json-value', type: 'boolean', summary: 'The value (or the file) is a JSON literal' },
    { name: 'draft', type: 'boolean', summary: 'Save the edit without confirming the field' },
  ],
  examples: [
    'eigenpal reviews set hrt_12 amount 7200',
    'eigenpal reviews set hrt_12 po_number \'"0042"\' --json-value',
    'eigenpal reviews set hrt_12 currency EUR --draft',
    'eigenpal reviews set hrt_12 negotiation_email @email.txt',
  ],
  result: ['id', 'field{path,value,confirmed}', 'changed', 'url'],
  exitCodes: {
    0: 'set',
    2: 'not valid JSON with --json-value, or the @file cannot be read',
    5: 'no such task or field',
    6: 'changed meanwhile: get it again',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal reviews approve <task>'],
  handler: setReviewField,
});

export const reviewsApprove = defineCommand({
  path: 'reviews approve',
  sdk: { op: 'humanReviews.approve', also: ['humanReviews.get', 'projects.list'] },
  lane: 'O',
  group: 'records',
  summary:
    'Approve a review task so a run that waits on it continues. A human gate: only when you were asked to.',
  args: [TASK_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal reviews approve hrt_12 --dry-run',
    'eigenpal reviews approve hrt_12 --yes',
    'eigenpal reviews approve hrt_12 --yes --json',
  ],
  result: ['id', 'status', 'run', 'changed', 'url'],
  exitCodes: {
    0: 'approved',
    2: 'needs --yes without a terminal',
    5: 'no such task',
    6: 'already decided',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal runs get <run>'],
  handler: approveReview,
});

export const reviewsReject = defineCommand({
  path: 'reviews reject',
  sdk: { op: 'humanReviews.reject', also: ['humanReviews.get', 'projects.list'] },
  lane: 'O',
  group: 'records',
  summary: 'Reject a review task; a run that waits on it ends as failed.',
  args: [TASK_ARG],
  flags: [
    { name: 'reason', type: 'string', value: '<text|@file|->', summary: 'Why it is rejected' },
    DRY_RUN,
  ],
  examples: [
    'eigenpal reviews reject hrt_12 --reason "Wrong vendor" --yes',
    'eigenpal reviews reject hrt_12 --dry-run',
    'eigenpal reviews reject hrt_12 --yes',
  ],
  result: ['id', 'status', 'run', 'reason', 'changed', 'url'],
  exitCodes: {
    0: 'rejected',
    2: 'needs --yes without a terminal',
    5: 'no such task',
    6: 'already decided',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal reviews list'],
  handler: rejectReview,
});

export const reviewsDownload = defineCommand({
  path: 'reviews download',
  sdk: { op: 'humanReviews.files.content.get', also: ['humanReviews.get', 'projects.list'] },
  lane: 'O',
  group: 'records',
  summary: 'Download a file of a review task.',
  args: [TASK_ARG, { name: 'file', summary: 'File name or path in the task', required: true }],
  flags: [outFlag()],
  examples: [
    'eigenpal reviews download hrt_12 invoice.pdf',
    'eigenpal reviews download hrt_12 invoice.pdf --out ./review/',
    'eigenpal reviews download hrt_12 invoice.pdf --out -',
  ],
  result: ['id', 'files[]{path,bytes,savedTo (absolute)}'],
  exitCodes: { 0: 'downloaded', 5: 'no such task or file' },
  confirm: 'read',
  seeAlso: ['eigenpal reviews get <task>'],
  handler: downloadReviewFile,
});

export const reviewsCommands = [
  reviewsList,
  reviewsGet,
  reviewsSet,
  reviewsApprove,
  reviewsReject,
  reviewsDownload,
];
