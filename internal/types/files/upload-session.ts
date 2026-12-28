import { z } from 'zod';
import { buildS3PathSuffix } from '../storage/s3-paths';

/**
 * Optional upload purpose bound to a pending session and resulting `files` row.
 *
 * - omitted / null — durable reusable file (explicit `files.upload`)
 * - `run-input` — maintained-client run pre-upload; retained briefly for safe
 *   run-start retries and reaped after 24 hours. Explicit uploads must not set this.
 */
export const FILE_UPLOAD_PURPOSES = ['run-input'] as const;
export const FileUploadPurposeSchema = z.enum(FILE_UPLOAD_PURPOSES);
export type FileUploadPurpose = z.infer<typeof FileUploadPurposeSchema>;

export const FILE_PURPOSE_RUN_INPUT = 'run-input' as const satisfies FileUploadPurpose;

export function isRunInputFilePurpose(purpose: string | null | undefined): boolean {
  return purpose === FILE_PURPOSE_RUN_INPUT;
}

/** Ephemeral reusable-pool files reaped after 24 hours when not consumed. */
export function isEphemeralPoolFilePurpose(purpose: string | null | undefined): boolean {
  return isRunInputFilePurpose(purpose);
}

/** Starts the stored purpose of every review upload, see `isReviewUploadPurpose`. */
export const REVIEW_UPLOAD_PURPOSE_PREFIX = 'review:';

/** What one review upload may be used for: a review item, or the Anonymize window. */
export function reviewUploadPurpose(use: { itemId: string } | 'anonymize'): string {
  return REVIEW_UPLOAD_PURPOSE_PREFIX + (use === 'anonymize' ? use : `item:${use.itemId}`);
}

/**
 * True for an upload a reviewer started without the right to upload files. Only that person may use it, only
 * for what its purpose names, and it never becomes a file of the organization: every other reader and route
 * must treat it as missing.
 */
export function isReviewUploadPurpose(purpose: string | null | undefined): boolean {
  return purpose?.startsWith(REVIEW_UPLOAD_PURPOSE_PREFIX) ?? false;
}

/**
 * Lifecycle of a storage-direct reusable-file upload session.
 *
 * Pending sessions reserve a `file_*` id but do not create a `files` row.
 * `promoting` means completion has claimed the session and is copying into the
 * canonical key — the reaper must not delete the pending object yet.
 * `recovering` is a fenced reaper ownership state: the first stale pass takes
 * the row from `promoting` without touching storage; only a later grace-expired
 * pass may observe canonical evidence and complete or expire.
 * Only `completed` sessions are durable reusable Files API resources.
 */
export const FILE_UPLOAD_STATUSES = [
  'pending',
  'promoting',
  'recovering',
  'completed',
  'aborted',
  'expired',
] as const;

export const FileUploadStatusSchema = z.enum(FILE_UPLOAD_STATUSES);
export type FileUploadStatus = z.infer<typeof FileUploadStatusSchema>;

export const FILE_UPLOAD_TERMINAL_STATUSES = ['completed', 'aborted', 'expired'] as const;
export type FileUploadTerminalStatus = (typeof FILE_UPLOAD_TERMINAL_STATUSES)[number];

/** In-flight statuses whose pending object must not be reaped. */
export const FILE_UPLOAD_PROTECTED_STATUSES = ['pending', 'promoting', 'recovering'] as const;
export type FileUploadProtectedStatus = (typeof FILE_UPLOAD_PROTECTED_STATUSES)[number];

export function isFileUploadTerminalStatus(status: FileUploadStatus): boolean {
  return (FILE_UPLOAD_TERMINAL_STATUSES as readonly string[]).includes(status);
}

export function isFileUploadProtectedStatus(status: FileUploadStatus): boolean {
  return (FILE_UPLOAD_PROTECTED_STATUSES as readonly string[]).includes(status);
}

/**
 * Negotiated upload transport returned by session create.
 * `presigned-put` requires a storage backend that supports signed PUT.
 * `presigned-multipart` is storage-direct S3 MPU with presigned UploadPart URLs.
 * `multipart` is the API-mediated HTTP FormData fallback (local / on-prem /
 * unsupported). Distinct from S3 multipart — do not reuse this value for MPU.
 * `http-chunked` is app-server chunked PUT for on-prem files that exceed one
 * HTTP body; the server stages small chunks and assembles the object.
 */
export const FILE_UPLOAD_TRANSPORTS = [
  'presigned-put',
  'presigned-multipart',
  'multipart',
  'http-chunked',
] as const;
export const FileUploadTransportSchema = z.enum(FILE_UPLOAD_TRANSPORTS);
export type FileUploadTransport = z.infer<typeof FileUploadTransportSchema>;

export function isPresignedMultipartTransport(
  transport: string | null | undefined
): transport is 'presigned-multipart' {
  return transport === 'presigned-multipart';
}

export function isHttpChunkedTransport(
  transport: string | null | undefined
): transport is 'http-chunked' {
  return transport === 'http-chunked';
}

/**
 * Pending object key suffix (tenant prefix applied by TenantScopedStorage).
 * Server-selected; clients never supply a key. Used only by `presigned-put`
 * (pending + copy). MPU writes the canonical key directly.
 */
export function pendingFileUploadKey(uploadId: string): string {
  return buildS3PathSuffix('file-uploads/:uploadId', { uploadId });
}

/** Staging prefix for `http-chunked` parts. Never write a file at `pendingFileUploadKey`. */
export function pendingFileUploadChunkPrefix(uploadId: string): string {
  return buildS3PathSuffix('file-uploads/:uploadId/chunks/', { uploadId });
}

/** One staged `http-chunked` object. `chunkIndex` is 0-based. */
export function pendingFileUploadChunkKey(uploadId: string, chunkIndex: number): string {
  if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0) {
    throw new Error('chunkIndex must be a non-negative safe integer');
  }
  return buildS3PathSuffix('file-uploads/:uploadId/chunks/:chunkIndex', {
    uploadId,
    chunkIndex: String(chunkIndex),
  });
}

/**
 * Canonical reusable-file key suffix. MPU initiates at this key so completion
 * does not CopyObject. PUT still copies pending → this key after verify.
 */
export function canonicalReusableFileKey(fileId: string): string {
  return `files/${fileId}`;
}

/** True when `key` is a reusable-pool object (`files/<fileId>`), not a run prefix. */
export function isReusablePoolStorageKey(key: string): boolean {
  return key.startsWith('files/');
}

/**
 * True when `key` is a reusable-pool object, including tenant-prefixed forms
 * (`tenants/<tenantId>/files/<fileId>`). Used to keep whole-execution prefix
 * deletes from touching shared canonical objects.
 */
export function isReusablePoolObjectKey(key: string): boolean {
  const normalized = key.replace(/^\/+/, '');
  const suffix = normalized.replace(/^tenants\/[^/]+\//, '');
  return isReusablePoolStorageKey(suffix);
}

/**
 * Reusable-pool objects (`files/<fileId>`) can be referenced by a new files row
 * without copying bytes. Ephemeral pool files (`run-input`)
 * are included: last-reference deletion plus the blob advisory lock keep the
 * object alive while any alias remains, so the 24-hour reaper cannot delete
 * bytes a run still needs. `purpose` / `executionId` are accepted so callers
 * can pass a files row; they do not gate sharing.
 */
export function canShareReusableStorageKey(file: {
  key: string;
  purpose?: string | null;
  executionId?: string | null;
}): boolean {
  return isReusablePoolStorageKey(file.key);
}

/**
 * The API spells these values in snake_case (`run_input`, `presigned_put`, `http_chunked`), the rule for every
 * value a caller writes or reads. Storage keeps its own spelling; the routes translate at the boundary.
 */
export const API_FILE_UPLOAD_PURPOSES = ['run_input'] as const;
export const ApiFileUploadPurposeSchema = z.enum(API_FILE_UPLOAD_PURPOSES);
export const API_FILE_UPLOAD_TRANSPORTS = [
  'presigned_put',
  'presigned_multipart',
  'multipart',
  'http_chunked',
] as const;
export type ApiFileUploadTransport = (typeof API_FILE_UPLOAD_TRANSPORTS)[number];

/** A stored purpose or transport as the API spells it (`run-input` is `run_input`). */
export function apiFileValue<T extends string | null | undefined>(value: T): T {
  return (typeof value === 'string' ? value.replace(/-/g, '_') : value) as T;
}

/** An API purpose as storage spells it (`run_input` is `run-input`). */
export function storedFilePurpose(
  purpose: (typeof API_FILE_UPLOAD_PURPOSES)[number]
): FileUploadPurpose {
  return purpose.replace(/_/g, '-') as FileUploadPurpose;
}
