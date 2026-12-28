import {
  annotateHttpChunkedCompleteFailure,
  annotateMultipartCompleteFailure,
  annotatePresignedPutCompleteFailure,
  ChunkUploadHttpError,
  DEFAULT_MULTIPART_MAX_BYTES,
  destroyUnreadNodeReadable,
  ensureNodeReadableFullySent,
  filterStorageHeaders,
  isNodeReadableStream,
  multipartFileByteBudget,
  PartUploadHttpError,
  shouldAbortHttpChunkedUploadSession,
  shouldAbortMultipartUploadSession,
  shouldAbortPresignedPutUploadSession,
  toPutBody,
  uploadHttpChunks,
  uploadPresignedMultipartParts,
  type HttpChunkedSession,
  type ListedUploadPart,
  type StreamableRequestInit,
} from '@eigenpal/sdk/upload';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { sayingWhenUnanswered } from '../kernel/output';
import { apiPath } from './api-paths';
import { ApiError, type ApiClient } from './client';
import { guessMimeType } from './fs-helpers';

/** Tenant-scoped create-session idempotency key (matches SDK/Studio). */
export function newIdempotencyKey(): string {
  return randomUUID();
}

type UploadNegotiation =
  | {
      transport: 'presigned_put';
      uploadId: string;
      fileId: string;
      url: string;
      headers?: Record<string, string>;
      expiresAt: string;
      maxFileSizeBytes: number;
    }
  | {
      transport: 'presigned_multipart';
      uploadId: string;
      fileId: string;
      partSizeBytes: number;
      partCount: number;
      partsUrl: string;
      completeUrl: string;
      expiresAt: string;
      maxFileSizeBytes: number;
    }
  | {
      transport: 'http_chunked';
      uploadId: string;
      fileId: string;
      chunkSizeBytes: number;
      chunkCount: number;
      chunksUrl: string;
      completeUrl: string;
      expiresAt: string;
      maxFileSizeBytes: number;
    }
  | {
      transport: 'multipart';
      url: string;
      maxFileSizeBytes: number;
    };

type ReusableFileUploadResult = {
  id: string;
  filename: string;
  contentType?: string | null;
  size?: number | null;
  purpose?: string | null;
  createdAt?: string;
};

type ReusableFileUploadInput = {
  filename: string;
  mimeType?: string;
  purpose?: 'run_input';
  idempotencyKey?: string;
} & ({ content: Buffer; filePath?: never } | { filePath: string; content?: never });

type ResolvedUploadSource =
  | { kind: 'buffer'; content: Buffer; size: number; filename: string; contentType: string }
  | { kind: 'path'; filePath: string; size: number; filename: string; contentType: string };

/**
 * Upload one file through the Files API, negotiating storage-direct when
 * available. Pass `purpose: 'run_input'` for CLI/SDK run pre-uploads so the
 * server can consume the pool object after run-input materialization.
 *
 * Disk paths use `fs.stat` plus range streams so large files stay bounded by
 * part size. The Buffer overload remains for tests and small programmatic callers.
 */
export async function uploadReusableFile(
  client: ApiClient,
  input: ReusableFileUploadInput
): Promise<ReusableFileUploadResult> {
  const source = await resolveUploadSource(input);
  return sendSource(client, source, input, {
    stored: async (uploadId) =>
      (await client.post(
        apiPath(`/files/uploads/${uploadId}/complete`),
        {}
      )) as ReusableFileUploadResult,
    fits: async (url) => {
      const form = new FormData();
      form.append('file', await blobOf(source), source.filename);
      if (input.purpose) form.append('purpose', input.purpose);
      return (await client.postFormData(apiPath(url), form)) as ReusableFileUploadResult;
    },
  });
}

/**
 * Post a form with one file to a route that takes the file as `file` or, when it does not fit in
 * one request to this server (EigenPal Cloud takes 4.5 MB), as the `uploadId` of an upload session
 * that is sent but not completed. The server says which: a server without a request limit, and one
 * that does not know `uploadId` here, get the file in the request.
 */
export async function postFormWithFile(
  client: ApiClient,
  route: string,
  file: { filePath: string; filename: string; mimeType: string },
  fields: Record<string, string> = {}
): Promise<unknown> {
  const post = (extra: Record<string, string>, content?: Blob) => {
    const form = new FormData();
    for (const [name, value] of Object.entries({ ...fields, ...extra })) form.append(name, value);
    if (content) form.append('file', content, file.filename);
    return client.postFormData(route, form);
  };
  // The session does not get the file's name, only its type.
  const source = await resolveUploadSource({
    ...file,
    filename: `document${path.extname(file.filename).toLowerCase()}`,
  });
  const inRequest = async () => post({}, await blobOf(source));
  if (source.size <= multipartFileByteBudget(DEFAULT_MULTIPART_MAX_BYTES)!) return inRequest();

  const uploadId = await sendSource<string | null>(
    client,
    source,
    {},
    { stored: async (id) => id, fits: async () => null }
  );
  if (uploadId === null) return inRequest();
  try {
    return await post({ uploadId, filename: file.filename });
  } catch (error) {
    await abortUpload(client, uploadId);
    // What servers up to 1.2 answer: they do not know `uploadId` on this route.
    if (error instanceof ApiError && error.status === 400 && /^Missing file\b/.test(error.message))
      return inRequest();
    throw error;
  }
}

const abortUpload = (client: ApiClient, uploadId: string) =>
  client.delete(apiPath(`/files/uploads/${uploadId}`)).catch(() => undefined);

const blobOf = async (source: ResolvedUploadSource) =>
  new Blob(
    [
      (source.kind === 'buffer'
        ? source.content
        : await readWholeFile(source.filePath)) as BlobPart,
    ],
    { type: source.contentType }
  );

/** What to do once the server has said how it takes the file. */
interface UploadEnd<T> {
  /** The bytes are in storage: end the session. */
  stored: (uploadId: string) => Promise<T>;
  /** The server takes the file in one request to `url`. */
  fits: (url: string) => Promise<T>;
}

/** Send the bytes the way the server says. */
async function sendSource<T>(
  client: ApiClient,
  source: ResolvedUploadSource,
  input: Pick<ReusableFileUploadInput, 'purpose' | 'idempotencyKey'>,
  end: UploadEnd<T>
): Promise<T> {
  const idempotencyKey = input.idempotencyKey ?? newIdempotencyKey();
  const negotiation = (await client.post(apiPath('/files/uploads'), {
    filename: source.filename,
    contentType: source.contentType,
    size: source.size,
    idempotencyKey,
    ...(input.purpose ? { purpose: input.purpose } : {}),
  })) as UploadNegotiation;

  if (source.size > negotiation.maxFileSizeBytes) {
    throw new Error(
      `File too large. Maximum size: ${Math.floor(negotiation.maxFileSizeBytes / (1024 * 1024))}MB`
    );
  }

  if (negotiation.transport === 'multipart') {
    return end.fits(negotiation.url);
  }

  if (negotiation.transport === 'presigned_multipart') {
    return uploadPresignedMultipart(client, source, negotiation, end.stored);
  }

  if (negotiation.transport === 'http_chunked') {
    return uploadHttpChunked(client, source, negotiation, end.stored);
  }

  let putReady = false;
  try {
    const putBody =
      source.kind === 'buffer'
        ? toPutBody(new Uint8Array(source.content))
        : toPutBody(createReadStream(source.filePath));
    const putResponse = await putStorageObject(negotiation.url, negotiation.headers, putBody, {
      stream: source.kind === 'path',
      expectedByteLength: source.size,
    });
    if (!putResponse.ok) {
      throw new Error(`Storage upload failed (${putResponse.status}); retry the upload`);
    }
    putReady = true;
  } catch (error) {
    if (shouldAbortPresignedPutUploadSession({ putReady })) {
      await abortUpload(client, negotiation.uploadId);
    }
    throw error;
  }

  try {
    return await end.stored(negotiation.uploadId);
  } catch (error) {
    throw annotatePresignedPutCompleteFailure(negotiation.uploadId, error);
  }
}

async function resolveUploadSource(input: ReusableFileUploadInput): Promise<ResolvedUploadSource> {
  const contentType = input.mimeType || guessMimeType(input.filename) || 'application/octet-stream';
  if ('filePath' in input && input.filePath) {
    const info = await stat(input.filePath);
    if (!info.isFile()) {
      throw new Error(`Upload path is not a file: ${input.filePath}`);
    }
    return {
      kind: 'path',
      filePath: input.filePath,
      size: info.size,
      filename: input.filename || path.basename(input.filePath),
      contentType,
    };
  }
  if (!('content' in input) || input.content === undefined) {
    throw new Error('Upload requires either content or filePath');
  }
  return {
    kind: 'buffer',
    content: input.content,
    size: input.content.byteLength,
    filename: input.filename,
    contentType,
  };
}

async function uploadHttpChunked<T>(
  client: ApiClient,
  source: ResolvedUploadSource,
  session: HttpChunkedSession,
  stored: UploadEnd<T>['stored']
): Promise<T> {
  const chunksPath = apiPath(session.chunksUrl);
  let chunksReady = false;
  try {
    await uploadHttpChunks({
      chunkCount: session.chunkCount,
      chunkSizeBytes: session.chunkSizeBytes,
      totalSize: source.size,
      putChunk: async ({ chunkIndex, start, length }) => {
        const body =
          source.kind === 'buffer'
            ? toPutBody(source.content.subarray(start, start + length))
            : length === 0
              ? toPutBody(new Uint8Array())
              : toPutBody(createReadStream(source.filePath, { start, end: start + length - 1 }));
        try {
          await client.putBytes(`${chunksPath}/${chunkIndex}`, body);
        } catch (error) {
          if (error instanceof ApiError) throw new ChunkUploadHttpError(error.status);
          throw error;
        }
      },
    });
    chunksReady = true;
    return await stored(session.uploadId);
  } catch (error) {
    if (shouldAbortHttpChunkedUploadSession({ chunksReady })) {
      await abortUpload(client, session.uploadId);
      throw error;
    }
    throw annotateHttpChunkedCompleteFailure(session.uploadId, error);
  }
}

async function uploadPresignedMultipart<T>(
  client: ApiClient,
  source: ResolvedUploadSource,
  session: Extract<UploadNegotiation, { transport: 'presigned_multipart' }>,
  stored: UploadEnd<T>['stored']
): Promise<T> {
  const partsPath = apiPath(session.partsUrl);
  let partsReady = false;
  try {
    await uploadPresignedMultipartParts({
      partCount: session.partCount,
      partSizeBytes: session.partSizeBytes,
      totalSize: source.size,
      listParts: async () => {
        const body = (await client.get(partsPath)) as { parts?: ListedUploadPart[] };
        return body.parts ?? [];
      },
      presignPart: async (partNumber) => {
        return (await client.post(partsPath, { partNumber })) as {
          url: string;
          headers?: Record<string, string>;
          partSizeBytes: number;
        };
      },
      putPart: async ({ url, headers, start, length }) => {
        const body =
          source.kind === 'buffer'
            ? toPutBody(source.content.subarray(start, start + length))
            : length === 0
              ? toPutBody(new Uint8Array())
              : toPutBody(createReadStream(source.filePath, { start, end: start + length - 1 }));
        const response = await putStorageObject(url, headers, body, {
          stream: source.kind === 'path' && length > 0,
          expectedByteLength: length,
        });
        if (!response.ok) throw new PartUploadHttpError(response.status);
      },
    });
    partsReady = true;
    return await stored(session.uploadId);
  } catch (error) {
    if (shouldAbortMultipartUploadSession({ partsReady })) {
      await abortUpload(client, session.uploadId);
      throw error;
    }
    throw annotateMultipartCompleteFailure(session.uploadId, error);
  }
}

async function putStorageObject(
  url: string,
  headers: Record<string, string> | undefined,
  body: BodyInit,
  options: { stream: boolean; expectedByteLength?: number }
): Promise<Response> {
  const stream = options.stream && isNodeReadableStream(body);
  const init: StreamableRequestInit = {
    method: 'PUT',
    headers: filterStorageHeaders(headers, !stream),
    body,
    ...(stream ? { duplex: 'half' as const } : {}),
  };
  let response: Response;
  try {
    response = await sayingWhenUnanswered(url, body, () => fetch(url, init));
  } catch (error) {
    if (stream) destroyUnreadNodeReadable(body as NodeJS.ReadableStream);
    throw error;
  }
  if (stream) {
    await ensureNodeReadableFullySent(body as NodeJS.ReadableStream, options.expectedByteLength);
  }
  return response;
}

async function readWholeFile(filePath: string): Promise<Buffer> {
  const { readFile } = await import('node:fs/promises');
  return readFile(filePath);
}
