import { AUTOMATION_FILTER, defineCommand, DRY_RUN, LIST_FLAGS, TIMEOUT, WAIT } from '../../kernel';
import {
  closeDatasetReview,
  commentDatasetReview,
  createReview,
  getDatasetReview,
  listDatasetReviews,
} from './lib/reviews';

const REVIEW_ARG = { name: 'review', summary: 'Dataset review id', required: true };

export const datasetsReviewsCreate = defineCommand({
  path: 'datasets reviews create',
  sdk: {
    op: 'automations.datasetReviewRequests.create',
    also: ['automations.get', 'automations.examples.list', 'projects.list'],
  },
  lane: 'D',
  group: 'records',
  summary:
    'Ask a person to check the ground truth of dataset examples in Studio. The request covers the whole dataset shape; --focus marks only uncertain fields.',
  args: [{ name: 'automation', summary: 'The automation whose dataset to review', required: true }],
  flags: [
    {
      name: 'example',
      type: 'string',
      value: '<name>',
      repeatable: true,
      summary: 'Only these examples (default: every example)',
    },
    { name: 'title', type: 'string', value: '<text>', summary: 'Title of the request' },
    {
      name: 'instructions',
      type: 'string',
      value: '<text|@file|->',
      summary: 'What the reviewer should look at',
    },
    {
      name: 'focus',
      type: 'string',
      value: '<path>',
      repeatable: true,
      summary: 'A leaf field to review (repeatable)',
    },
    {
      name: 'focus-reason',
      type: 'string',
      value: '<text|@file|->',
      summary: 'Why the focused fields are uncertain',
    },
    {
      name: 'ignore',
      type: 'string',
      value: '<path>',
      repeatable: true,
      summary: 'A field to leave out (repeatable)',
    },
    {
      name: 'note',
      type: 'string',
      value: '<example>[:<path>]=<text>',
      repeatable: true,
      summary: 'A note on an example or one field (repeatable)',
    },
  ],
  examples: [
    'eigenpal datasets reviews create invoice-extraction',
    'eigenpal datasets reviews create invoice-extraction --example eur-invoice --example usd-invoice',
    'eigenpal datasets reviews create invoice-extraction --focus total --focus-reason "OCR misread"',
    'eigenpal datasets reviews create invoice-extraction --note "eur-invoice:total=The run said 1250.00"',
  ],
  result: ['id', 'automation', 'examples[]', 'focus[]', 'notes[]', 'status', 'commit', 'url'],
  exitCodes: { 0: 'created', 2: 'bad --note or --focus', 5: 'no such automation or example' },
  confirm: 'reversible',
  seeAlso: ['eigenpal datasets reviews get <review>'],
  handler: createReview,
});

export const datasetsReviewsList = defineCommand({
  path: 'datasets reviews list',
  sdk: {
    op: 'datasetReviewRequests.list',
    also: ['automations.get', 'automations.datasetReviewRequests.list', 'projects.list'],
  },
  lane: 'D',
  group: 'records',
  summary: 'List dataset review requests, newest first.',
  flags: [
    AUTOMATION_FILTER,
    {
      name: 'status',
      type: 'string',
      value: '<open|closed>',
      choices: ['open', 'closed'],
      summary: 'Only open or closed requests',
    },
    ...LIST_FLAGS,
  ],
  examples: [
    'eigenpal datasets reviews list',
    'eigenpal datasets reviews list --automation invoice-extraction',
    'eigenpal datasets reviews list --status open',
  ],
  result: [
    'items[]{id,title,automation,automationId,status,progress,examples[],createdAt,url}',
    'nextCursor',
  ],
  exitCodes: { 0: 'listed' },
  confirm: 'read',
  seeAlso: ['eigenpal datasets reviews get <review>'],
  handler: listDatasetReviews,
});

export const datasetsReviewsGet = defineCommand({
  path: 'datasets reviews get',
  sdk: {
    op: 'automations.datasetReviewRequests.get',
    custom: true,
    also: ['datasetReviewRequests.list'],
  },
  lane: 'D',
  group: 'records',
  summary: 'A dataset review: progress, decisions, notes and the corrections commit.',
  args: [REVIEW_ARG],
  flags: [WAIT, TIMEOUT],
  examples: [
    'eigenpal datasets reviews get dsr_12',
    'eigenpal datasets reviews get dsr_12 --wait --timeout 2h',
    'eigenpal datasets reviews get dsr_12 --json',
  ],
  result: [
    'id',
    'title',
    'automation',
    'automationId',
    'status',
    'progress',
    'instructions',
    'focus[]{path,reason}',
    'ignored[]',
    'examples[]',
    'notes[]',
    'commit',
    'branch',
    'createdAt',
    'closedAt',
    'url',
  ],
  exitCodes: {
    0: 'shown',
    3: 'with --wait: still open when the timeout ran out',
    5: 'no such review',
  },
  confirm: 'read',
  seeAlso: ['eigenpal datasets reviews comment <review> <example>'],
  handler: getDatasetReview,
});

export const datasetsReviewsComment = defineCommand({
  path: 'datasets reviews comment',
  sdk: {
    op: 'automations.datasetReviewRequests.updateItem',
    custom: true,
    also: [
      'datasetReviewRequests.list',
      'automations.datasetReviewRequests.get',
      'automations.datasetReviewRequests.listEvents',
    ],
  },
  lane: 'D',
  group: 'records',
  summary:
    'Add a comment to an example of a dataset review, or to one field. A comment never changes an expected value.',
  args: [REVIEW_ARG, { name: 'example', summary: 'Example name', required: true }],
  flags: [
    { name: 'field', type: 'string', value: '<path>', summary: 'The field the comment is about' },
    {
      name: 'text',
      type: 'string',
      value: '<text|@file|->',
      required: true,
      summary: 'The comment',
    },
  ],
  examples: [
    'eigenpal datasets reviews comment dsr_12 eur-invoice --text "Is the total net or gross?"',
    'eigenpal datasets reviews comment dsr_12 eur-invoice --field total --text "The run said 1250.00"',
    'eigenpal datasets reviews comment dsr_12 eur-invoice --text @note.md',
  ],
  result: ['review', 'example', 'field', 'comment{id,text,createdAt}', 'url'],
  exitCodes: { 0: 'added', 5: 'no such review or example' },
  confirm: 'reversible',
  seeAlso: ['eigenpal datasets reviews get <review>'],
  handler: commentDatasetReview,
});

export const datasetsReviewsClose = defineCommand({
  path: 'datasets reviews close',
  sdk: {
    op: 'automations.datasetReviewRequests.update',
    custom: true,
    also: ['datasetReviewRequests.list', 'automations.datasetReviewRequests.get'],
  },
  lane: 'D',
  group: 'records',
  summary: 'Close a dataset review request; open decisions stay as they are.',
  args: [REVIEW_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal datasets reviews close dsr_12 --dry-run',
    'eigenpal datasets reviews close dsr_12 --yes',
    'eigenpal datasets reviews close dsr_12 --yes --json',
  ],
  result: ['id', 'status', 'changed', 'url'],
  exitCodes: { 0: 'closed', 2: 'needs --yes without a terminal', 5: 'no such review' },
  confirm: 'consequential',
  seeAlso: ['eigenpal datasets reviews list'],
  handler: closeDatasetReview,
});

export const datasetsReviewsCommands = [
  datasetsReviewsCreate,
  datasetsReviewsList,
  datasetsReviewsGet,
  datasetsReviewsComment,
  datasetsReviewsClose,
];
