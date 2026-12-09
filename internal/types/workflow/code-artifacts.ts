/**
 * Content-addressed storage of a TypeScript workflow's code.
 *
 * the project build emits a definition that carries its compiled code inline:
 * `bundles` (SHA-256 -> bundle text) and `source.files` (path -> TypeScript).
 * That is the wire format. When the platform stores a version it moves each
 * piece of code to object storage once per tenant, addressed by the SHA-256 of
 * its content (`workflow-artifacts/<sha256>`, one `workflow_artifacts` row
 * each), and keeps only references in the definition:
 *
 *   bundles: { <sha>: "<code>" }          ->  bundleRefs: { <sha>: { bytes } }
 *   source: { files: { <path>: "<ts>" } } ->  source: { filesRef: { sha256, bytes } }
 *
 * Run snapshots copy the stored definition, so ten thousand runs of one
 * version reference one stored bundle instead of carrying ten thousand copies.
 * Older rows keep the inline shape and stay readable everywhere.
 *
 * {@link externalizeWorkflowCode} and {@link inlineWorkflowCode} are inverses
 * on the definition object and keep its key order; `source.files` come back
 * with their paths sorted. They do not restore the text a
 * user uploaded (comments, JSON formatting): the platform stores that text as
 * its own artifact (`documentRef`) and exports return it unchanged.
 *
 * Pure: the hash function is injected, so this module stays usable in the browser.
 */

/**
 * Most code one workflow version may carry: compiled bundles plus TypeScript
 * source, measured in UTF-8 bytes. A single bundle is capped at 10 MiB
 * (`SANDBOX_BUNDLE_MAX_BYTES`); the compiler emits one bundle per workflow, so
 * this leaves room for the source and a few bundles without letting one
 * version store an unbounded amount of code.
 */
export const WORKFLOW_CODE_MAX_BYTES_PER_VERSION = 32 * 1024 * 1024;

export type WorkflowCodeArtifactKind = 'bundle' | 'source';

/** Every kind of stored workflow artifact, including the uploaded document. */
export type WorkflowArtifactKind = WorkflowCodeArtifactKind | 'document';

/** One piece of code to store under its hash. */
export interface WorkflowCodeArtifact {
  sha256: string;
  kind: WorkflowCodeArtifactKind;
  /** UTF-8 byte length of `content`. */
  bytes: number;
  content: string;
}

/** A stored piece of code a definition refers to. */
export interface WorkflowCodeRef {
  sha256: string;
  kind: WorkflowCodeArtifactKind;
  bytes: number;
}

export class WorkflowCodeArtifactError extends Error {
  constructor(
    message: string,
    readonly code: 'hash_mismatch' | 'too_large' | 'missing'
  ) {
    super(message);
    this.name = 'WorkflowCodeArtifactError';
  }
}

const SHA256_RX = /^[a-f0-9]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** UTF-8 byte length without allocating an encoded copy of a 10 MiB string. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * The stored form of `source.files`: their JSON with paths sorted, so the
 * hash depends only on the files, not on the order they were emitted or the
 * order a jsonb round trip leaves them in. Artifacts stored before paths
 * were sorted keep their hash; equal files now always hash the same.
 */
export function sourceArtifactContent(files: Record<string, string>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.keys(files)
        .sort()
        .map((path) => [path, files[path]])
    )
  );
}

/** Replace `from` with `to` at the position of `from`, dropping any other `to`. */
function replaceKey(
  record: Record<string, unknown>,
  from: string,
  to: string,
  value: unknown
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, existing] of Object.entries(record)) {
    if (key === from) out[to] = value;
    else if (key !== to) out[key] = existing;
  }
  if (!(to in out)) out[to] = value;
  return out;
}

/** References to the code a definition keeps in storage (none for inline definitions). */
export function workflowCodeRefs(definition: unknown): WorkflowCodeRef[] {
  if (!isRecord(definition)) return [];
  const refs: WorkflowCodeRef[] = [];
  if (isRecord(definition.bundleRefs)) {
    for (const [sha256, ref] of Object.entries(definition.bundleRefs)) {
      const bytes = isRecord(ref) && typeof ref.bytes === 'number' ? ref.bytes : 0;
      refs.push({ sha256, kind: 'bundle', bytes });
    }
  }
  const source = definition.source;
  if (isRecord(source) && isRecord(source.filesRef)) {
    const { sha256, bytes } = source.filesRef;
    if (typeof sha256 === 'string')
      refs.push({ sha256, kind: 'source', bytes: typeof bytes === 'number' ? bytes : 0 });
  }
  return refs;
}

/** The stored upload of a definition (`documentRef`), when its code was moved to storage. */
export function workflowDocumentRef(
  definition: unknown
): { sha256: string; bytes: number } | undefined {
  if (!isRecord(definition) || !isRecord(definition.documentRef)) return undefined;
  const { sha256, bytes } = definition.documentRef;
  return typeof sha256 === 'string' && SHA256_RX.test(sha256)
    ? { sha256, bytes: typeof bytes === 'number' ? bytes : 0 }
    : undefined;
}

/** True when a definition still carries code inline (`bundles` or `source.files`). */
export function hasInlineWorkflowCode(definition: unknown): boolean {
  if (!isRecord(definition)) return false;
  if (isRecord(definition.bundles) && Object.keys(definition.bundles).length > 0) return true;
  return isRecord(definition.source) && isRecord(definition.source.files);
}

/** UTF-8 bytes of all code a definition carries, inline or by reference. */
export function workflowCodeBytes(definition: unknown): number {
  if (!isRecord(definition)) return 0;
  let total = 0;
  if (isRecord(definition.bundles)) {
    for (const code of Object.values(definition.bundles))
      if (typeof code === 'string') total += utf8ByteLength(code);
  }
  for (const ref of workflowCodeRefs(definition)) total += ref.bytes;
  const source = definition.source;
  if (isRecord(source) && isRecord(source.files))
    total += utf8ByteLength(sourceArtifactContent(source.files as Record<string, string>));
  return total;
}

const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);

/** Refuse a version whose code exceeds {@link WORKFLOW_CODE_MAX_BYTES_PER_VERSION}. */
export function assertWorkflowCodeWithinLimit(definition: unknown): void {
  const total = workflowCodeBytes(definition);
  if (total > WORKFLOW_CODE_MAX_BYTES_PER_VERSION) {
    throw new WorkflowCodeArtifactError(
      `This workflow carries ${mib(total)} MiB of code (compiled bundles plus TypeScript source); one version can carry at most ${mib(WORKFLOW_CODE_MAX_BYTES_PER_VERSION)} MiB. Move large dependencies out of code steps or split the workflow.`,
      'too_large'
    );
  }
}

/**
 * Take a definition's inline code out: returns the definition with references
 * in place of `bundles` and `source.files`, plus the artifacts to store. A
 * definition without inline code comes back unchanged (the same object).
 * Throws when a bundle does not match its hash or the code is over the limit.
 */
export function externalizeWorkflowCode<T extends object>(
  definition: T,
  sha256: (text: string) => string
): { definition: T; artifacts: WorkflowCodeArtifact[] } {
  assertWorkflowCodeWithinLimit(definition);
  const record = definition as Record<string, unknown>;
  const artifacts: WorkflowCodeArtifact[] = [];
  let out = record;

  if (isRecord(record.bundles)) {
    const refs: Record<string, { bytes: number }> = isRecord(record.bundleRefs)
      ? ({ ...record.bundleRefs } as Record<string, { bytes: number }>)
      : {};
    for (const [hash, code] of Object.entries(record.bundles)) {
      if (typeof code !== 'string' || !SHA256_RX.test(hash) || sha256(code) !== hash) {
        throw new WorkflowCodeArtifactError(
          `Code bundle ${hash.slice(0, 12)}... does not match its SHA-256. Push the project again (the server rebuilds it) instead of editing compiled output.`,
          'hash_mismatch'
        );
      }
      const bytes = utf8ByteLength(code);
      artifacts.push({ sha256: hash, kind: 'bundle', bytes, content: code });
      refs[hash] = { bytes };
    }
    out = replaceKey(out, 'bundles', 'bundleRefs', refs);
  }

  const source = out.source;
  if (isRecord(source) && isRecord(source.files)) {
    const content = sourceArtifactContent(source.files as Record<string, string>);
    const hash = sha256(content);
    const bytes = utf8ByteLength(content);
    artifacts.push({ sha256: hash, kind: 'source', bytes, content });
    out = { ...out, source: replaceKey(source, 'files', 'filesRef', { sha256: hash, bytes }) };
  }

  return { definition: (out === record ? definition : out) as T, artifacts };
}

/**
 * Put stored code back inline: the inverse of {@link externalizeWorkflowCode}.
 * `contentOf` returns the stored text for a hash. `parts` limits which pieces
 * are restored (a page that shows the source has no use for the bundles).
 * Throws when a referenced piece is unavailable.
 */
export function inlineWorkflowCode<T extends object>(
  definition: T,
  contentOf: (sha256: string) => string | undefined,
  parts: { bundles?: boolean; source?: boolean } = { bundles: true, source: true }
): T {
  const record = definition as Record<string, unknown>;
  let out = record;
  const need = (sha: string) => {
    const content = contentOf(sha);
    if (content === undefined)
      throw new WorkflowCodeArtifactError(
        `Stored workflow code ${sha.slice(0, 12)}... is missing.`,
        'missing'
      );
    return content;
  };

  if (parts.bundles && isRecord(record.bundleRefs)) {
    const bundles: Record<string, string> = isRecord(record.bundles)
      ? ({ ...record.bundles } as Record<string, string>)
      : {};
    for (const sha of Object.keys(record.bundleRefs)) bundles[sha] = need(sha);
    out = replaceKey(out, 'bundleRefs', 'bundles', bundles);
  }

  const source = out.source;
  if (parts.source && isRecord(source) && isRecord(source.filesRef)) {
    const sha = String(source.filesRef.sha256);
    const files = JSON.parse(need(sha)) as Record<string, string>;
    out = { ...out, source: replaceKey(source, 'filesRef', 'files', files) };
  }

  return (out === record ? definition : out) as T;
}

/**
 * A definition with its code reduced to references, for responses that show a
 * run (the code is large and the run page never displays it). Inline bundles
 * become `bundleRefs` with their sizes; inline source files are dropped.
 */
export function withoutInlineWorkflowCode<T>(definition: T): T {
  if (!isRecord(definition) || !hasInlineWorkflowCode(definition)) return definition;
  let out: Record<string, unknown> = definition;
  if (isRecord(out.bundles)) {
    const refs: Record<string, { bytes: number }> = isRecord(out.bundleRefs)
      ? ({ ...out.bundleRefs } as Record<string, { bytes: number }>)
      : {};
    for (const [sha, code] of Object.entries(out.bundles))
      refs[sha] = { bytes: typeof code === 'string' ? utf8ByteLength(code) : 0 };
    out = replaceKey(out, 'bundles', 'bundleRefs', refs);
  }
  const source = out.source;
  if (isRecord(source) && isRecord(source.files)) {
    const { files: _files, ...rest } = source;
    out = { ...out, source: rest };
  }
  return out as T;
}
