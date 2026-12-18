import { generateId, ID_PREFIXES } from './core/common';
import type { DocumentRef } from './document-envelope/metadata';
import type { HumanReviewFile } from './human-review';
import { buildS3PathSuffix } from './storage/s3-paths';

export const verificationFileKey = (taskId: string, fileId: string) =>
  buildS3PathSuffix('verification/:taskId/files/:fileId', { taskId, fileId });

/** Bytes always get a new id, including a retry of an expired worker lease. */
export function verificationFile(input: {
  taskId: string;
  documentId: string;
  filename: string;
  mimeType: string;
  size: number;
  sha256: string;
}): HumanReviewFile {
  const fileId = generateId(ID_PREFIXES.FILE);
  return {
    fileId,
    fieldName: input.documentId,
    filename: input.filename,
    mimeType: input.mimeType,
    size: input.size,
    sha256: input.sha256,
    role: 'run_input',
    artifactPath: verificationFileKey(input.taskId, fileId),
  };
}

/** Bind the logical document to a verified local snapshot. Never accept a storage path from a producer. */
export function verificationDocument(document: DocumentRef, file: HumanReviewFile): DocumentRef {
  if (
    file.fieldName !== document.id ||
    !file.sha256 ||
    (document.sha256 && document.sha256 !== file.sha256)
  ) {
    throw new Error('The submitted file does not match the document.');
  }
  return {
    ...document,
    fileId: file.fileId,
    filename: file.filename,
    mimeType: file.mimeType,
    sha256: file.sha256,
  };
}
