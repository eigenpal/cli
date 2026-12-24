import { defineCommand, DRY_RUN, LIST_FLAGS, outFlag, TIMEOUT, WAIT } from '../../kernel';
import {
  addToBatch,
  anonymizeFiles,
  deleteBatch,
  downloadBatchCommand,
  getBatch,
  listBatches,
  rerunDocument,
} from './lib/anonymize';

const BATCH_ARG = { name: 'batch', summary: 'Batch id (anb_...)', required: true };
const PATHS_ARG = {
  name: 'path',
  summary: 'Files or folders to anonymize (folders are read with their subfolders)',
  required: true,
  variadic: true,
};
/** A file too large for one request goes to storage first. */
const UPLOAD_OPS = [
  'files.uploads.create',
  'files.uploads.parts.list',
  'files.uploads.parts.presign',
  'files.uploads.chunks.put',
  'files.uploads.abort',
];
const INCLUDE_UNREVIEWED = {
  name: 'include-unreviewed',
  type: 'boolean' as const,
  default: false,
  summary: 'Also download copies no person has reviewed yet',
};

export const anonymize = defineCommand({
  path: 'anonymize',
  sdk: {
    op: 'tools.anonymize.batches.create',
    custom: true,
    also: [
      'tools.anonymize.documents.create',
      ...UPLOAD_OPS,
      'tools.anonymize.batches.get',
      'tools.anonymize.batches.download',
    ],
  },
  lane: 'O',
  group: 'organization',
  summary:
    'Replace personal data in documents with realistic fake values, as a new batch to review in Studio.',
  description:
    'Uploads PDF, DOCX, PPTX, XLSX and text files (up to 25 MB each) into a new private batch. Other files are skipped and listed. A person reviews each copy in Studio before it is downloaded; the batch is deleted automatically after the retention period.',
  args: [PATHS_ARG],
  flags: [
    { name: 'name', type: 'string', value: '<name>', summary: 'Name of the batch' },
    {
      name: 'keep-names',
      type: 'boolean',
      default: false,
      summary: 'Name downloaded copies after the original files',
    },
    WAIT,
    TIMEOUT,
    outFlag('Download the copies: a folder, a .zip file, or - for the zip on stdout'),
    INCLUDE_UNREVIEWED,
  ],
  examples: [
    'eigenpal anonymize ./contracts --name "Loan contracts December" --wait',
    'eigenpal anonymize offer.pdf terms.docx',
    'eigenpal anonymize ./contracts --wait --out ./anonymized --include-unreviewed',
    'eigenpal anonymize ./contracts --json',
  ],
  result: [
    'id',
    'name',
    'status',
    'documentCount',
    'counts',
    'quality{proposed,kept,reverted,boxes}',
    'expiresAt',
    'documents[]{id,position,filename,status,quality,error}',
    'uploaded',
    'skipped[]',
    'rejected[]',
    'files[]',
    'url',
  ],
  exitCodes: {
    0: 'uploaded (and anonymized with --wait): review the batch at url',
    1: 'some documents failed or were refused: see documents and rejected',
    2: 'nothing to anonymize in the paths given',
    3: 'the wait ran out: eigenpal anonymize-batches get <batch> --wait',
    4: 'not allowed to anonymize documents',
    5: 'anonymizing is not available here, or a path does not exist',
  },
  confirm: 'reversible',
  seeAlso: [
    'eigenpal anonymize-batches get <batch>',
    'eigenpal anonymize-batches download <batch>',
  ],
  handler: anonymizeFiles,
});

export const anonymizeBatchesList = defineCommand({
  path: 'anonymize-batches list',
  sdk: { op: 'tools.anonymize.batches.list' },
  lane: 'O',
  group: 'organization',
  summary: 'Your anonymizer batches, newest first, with their status and expiry.',
  flags: [
    ...LIST_FLAGS,
    {
      name: 'owner',
      type: 'string',
      value: '<me|all>',
      choices: ['me', 'all'],
      default: 'me',
      summary:
        "Whose batches: yours, or everyone's (administrators; names and content stay hidden)",
    },
  ],
  examples: [
    'eigenpal anonymize-batches list',
    'eigenpal anonymize-batches list --json',
    'eigenpal anonymize-batches list --owner all',
  ],
  result: ['items[]{id,name,ownerId,documentCount,counts,quality,expiresAt,url}', 'nextCursor'],
  exitCodes: {
    0: 'listed',
    4: '--owner all needs an administrator',
    5: 'anonymizing is not available here',
  },
  confirm: 'read',
  seeAlso: ['eigenpal anonymize-batches get <batch>'],
  handler: listBatches,
});

export const anonymizeBatchesGet = defineCommand({
  path: 'anonymize-batches get',
  sdk: { op: 'tools.anonymize.batches.get', custom: true },
  lane: 'O',
  group: 'organization',
  summary:
    'A batch and its documents: status, values found and what the reviewer changed (quality).',
  args: [BATCH_ARG],
  flags: [WAIT, TIMEOUT],
  examples: [
    'eigenpal anonymize-batches get anb_123',
    'eigenpal anonymize-batches get anb_123 --json',
    'eigenpal anonymize-batches get anb_123 --wait --timeout 1h',
  ],
  result: [
    'id',
    'name',
    'status',
    'documentCount',
    'counts',
    'quality{proposed,kept,reverted,boxes}',
    'expiresAt',
    'documents[]{id,position,filename,relativePath,status,valuesFound,quality,error}',
    'url',
  ],
  exitCodes: {
    0: 'shown (with --wait: nothing is left to anonymize)',
    1: 'with --wait: some documents failed, see documents[].error',
    3: 'the wait ran out: run it again',
    5: 'no such batch of yours, or anonymizing is not available here',
  },
  confirm: 'read',
  seeAlso: ['eigenpal anonymize-batches download <batch>'],
  handler: getBatch,
});

export const anonymizeBatchesAdd = defineCommand({
  path: 'anonymize-batches add',
  sdk: {
    op: 'tools.anonymize.documents.create',
    custom: true,
    also: [...UPLOAD_OPS, 'tools.anonymize.batches.get'],
  },
  lane: 'O',
  group: 'organization',
  summary: 'Add files or folders to one of your batches.',
  args: [BATCH_ARG, PATHS_ARG],
  examples: [
    'eigenpal anonymize-batches add anb_123 ./more-contracts',
    'eigenpal anonymize-batches add anb_123 offer.pdf',
    'eigenpal anonymize-batches add anb_123 ./scans --json',
  ],
  result: ['id', 'name', 'added[]{id,position,path}', 'skipped[]', 'rejected[]', 'url', 'changed'],
  exitCodes: {
    0: 'added',
    1: 'some files were refused: see rejected',
    2: 'nothing to anonymize in the paths given',
    5: 'no such batch of yours, or anonymizing is not available here',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal anonymize-batches get <batch> --wait'],
  handler: addToBatch,
});

export const anonymizeBatchesDownload = defineCommand({
  path: 'anonymize-batches download',
  sdk: {
    op: 'tools.anonymize.batches.download',
    custom: true,
    also: ['tools.anonymize.batches.get', 'tools.anonymize.documents.download'],
  },
  lane: 'O',
  group: 'organization',
  summary: 'Download the anonymized copies of a batch: reviewed ones by default.',
  args: [BATCH_ARG],
  flags: [
    {
      name: 'document',
      type: 'string',
      value: '<document>',
      summary: 'Only this document (and_...)',
    },
    outFlag('A folder (default ./anonymized-<batch name>), a .zip file, or - for stdout'),
    INCLUDE_UNREVIEWED,
  ],
  examples: [
    'eigenpal anonymize-batches download anb_123 --out ./anonymized',
    'eigenpal anonymize-batches download anb_123 --out batch.zip',
    'eigenpal anonymize-batches download anb_123 --document and_456 --out -',
    'eigenpal anonymize-batches download anb_123 --include-unreviewed',
  ],
  result: ['id', 'files[]{documentId,path,bytes,savedTo}', 'skippedUnreviewed'],
  exitCodes: {
    0: 'downloaded (or nothing reviewed yet: see warnings)',
    5: 'no such batch or document of yours',
    6: 'the document is not reviewed or not ready yet',
  },
  confirm: 'read',
  seeAlso: ['eigenpal anonymize-batches get <batch>'],
  handler: downloadBatchCommand,
});

export const anonymizeBatchesRerun = defineCommand({
  path: 'anonymize-batches rerun',
  sdk: { op: 'tools.anonymize.documents.rerun', also: ['tools.anonymize.documents.get'] },
  lane: 'O',
  group: 'organization',
  summary: "Anonymize one document again. Discards the reviewer's changes on it.",
  args: [BATCH_ARG, { name: 'document', summary: 'Document id (and_...)', required: true }],
  flags: [DRY_RUN],
  examples: [
    'eigenpal anonymize-batches rerun anb_123 and_456 --yes',
    'eigenpal anonymize-batches rerun anb_123 and_456 --dry-run',
    'eigenpal anonymize-batches rerun anb_123 and_456 --yes --json',
  ],
  result: ['id', 'batchId', 'position', 'status', 'url', 'changed'],
  exitCodes: {
    0: 'queued again',
    2: 'needs --yes without a terminal',
    5: 'no such batch or document of yours',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal anonymize-batches get <batch> --wait'],
  handler: rerunDocument,
});

export const anonymizeBatchesDelete = defineCommand({
  path: 'anonymize-batches delete',
  sdk: { op: 'tools.anonymize.batches.delete', also: ['tools.anonymize.batches.get'] },
  lane: 'O',
  group: 'organization',
  summary: 'Delete a batch and every file in it now, before it expires.',
  args: [BATCH_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal anonymize-batches delete anb_123 --yes',
    'eigenpal anonymize-batches delete anb_123 --dry-run',
    'eigenpal anonymize-batches delete anb_123 --yes --json',
  ],
  result: ['id', 'name', 'deleted', 'changed'],
  exitCodes: {
    0: 'deleted',
    2: 'needs --yes without a terminal',
    4: "another person's batch needs an administrator",
    5: 'no such batch',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal anonymize-batches list'],
  handler: deleteBatch,
});

export const anonymizeCommands = [
  anonymize,
  anonymizeBatchesList,
  anonymizeBatchesGet,
  anonymizeBatchesAdd,
  anonymizeBatchesDownload,
  anonymizeBatchesRerun,
  anonymizeBatchesDelete,
];
