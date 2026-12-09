/**
 * The dataset part of `eigenpal eval` on local source (CLI_SPEC 11.2, DATASETS_LFS_SPEC 8.3): the
 * examples of `<automation>/dataset/` reach the draft experiment without a commit.
 *
 * 1. Read the folder with the codec's rules (`folder.ts`); a broken example fails the eval.
 * 2. Send its manifest (JSON, and per file the LFS object id and size) to the draft's dataset.
 * 3. The server answers which objects it lacks; upload only those (bytes from the folder).
 * 4. Send the manifest again; the server builds the draft's working copy and names the example
 *    refs the experiment runs. Unchanged files cost nothing on the next eval.
 *
 * Server route (CLI_SPEC 12, S7; `packages/app/src/lib/datasets/draft.ts`):
 *
 *   POST /api/v1/automations/{automation}/dataset/draft
 *   { "version": "<draft version>", "digest": "<sha256>",
 *     "examples": [ { "name", "hash", "input", "expected" | null, "meta" | null,
 *                     "files": [ { "role": "input|expected", "path", "oid", "size" } ] } ] }
 *   200 { "ready": false, "missing": [ { "oid", "size", "transfer": "direct" | "files",
 *           "actions": { "upload"?: { "href", "header"? }, "verify": { "href", "header"? } } } ],
 *         "examples": [] }
 *   200 { "ready": true, "missing": [], "examples": [ { "name", "ref", "example", "written" } ] }
 *
 * `direct`: PUT the bytes to `upload.href` (an absolute, signed bucket URL gets only the action's
 * headers, never the CLI's API key; a relative one goes through the API client), then POST
 * `{ oid, size }` to `verify`. `files`: upload the bytes with the Files API (whatever transport it
 * negotiates), then POST `{ oid, size, fileId }` to `verify`. At most `MANIFEST_EXAMPLES` examples
 * (and about `MANIFEST_BYTES` of JSON) go in one request; a bigger folder is sent in parts.
 */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CliError, progress, warning } from '../../../kernel';
import { ApiError, type ApiClient } from '../../../lib/client';
import { uploadReusableFile } from '../../../lib/upload-reusable-file';
import type { LocalDatasetArgs } from '../../runs/lib/eval';
import { readLocalDataset, type LocalDatasetFile, type LocalExample } from './folder';

type Obj = Record<string, unknown>;

interface LfsAction {
  href: string;
  header?: Record<string, string>;
}

interface Missing {
  oid: string;
  size: number;
  transfer?: 'direct' | 'files';
  actions?: { upload?: LfsAction; verify?: LfsAction };
}

/** Examples per manifest request, and the JSON size a request stays under (the server's limits). */
export const MANIFEST_EXAMPLES = 500;
export const MANIFEST_BYTES = 3 * 1024 * 1024;

interface DraftAnswer {
  ready: boolean;
  missing: Missing[];
  examples: Array<{ name: string; ref: string | null }>;
}

export const draftDatasetPath = (automationId: string) =>
  `/v1/automations/${encodeURIComponent(automationId)}/dataset/draft`;

function manifestOf(examples: LocalExample[]) {
  return examples.map((e) => ({
    name: e.name,
    hash: e.hash,
    input: e.input,
    expected: e.expected ?? null,
    meta: e.meta ?? null,
    files: e.files.map((f) => ({ role: f.role, path: f.path, oid: f.oid, size: f.size })),
  }));
}

function answerOf(body: unknown): DraftAnswer {
  const b = (body ?? {}) as Obj;
  return {
    ready: b.ready === true,
    missing: Array.isArray(b.missing) ? (b.missing as Missing[]) : [],
    examples: Array.isArray(b.examples)
      ? (b.examples as Obj[]).map((e) => ({
          name: String(e.name ?? ''),
          ref: typeof e.ref === 'string' ? e.ref : null,
        }))
      : [],
  };
}

const isAbsolute = (href: string) => /^https?:\/\//i.test(href);

async function upload(
  client: ApiClient,
  missing: Missing,
  file: LocalDatasetFile,
  fetchImpl: typeof fetch
) {
  const action = missing.actions?.upload;
  let fileId: string | undefined;
  if (missing.transfer === 'files') {
    const uploaded = await uploadReusableFile(client, {
      filePath: file.abs,
      filename: basename(file.abs),
      purpose: 'run_input',
    });
    fileId = uploaded.id;
  } else if (action) {
    const bytes = readFileSync(file.abs);
    if (isAbsolute(action.href)) {
      const res = await fetchImpl(action.href, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', ...(action.header ?? {}) },
        body: bytes,
      });
      if (!res.ok)
        throw new CliError('server_error', `Uploading ${file.file} failed (HTTP ${res.status}).`, {
          hint: 'Run the eval again; files already uploaded are not sent twice.',
        });
    } else await client.putBytes(action.href, bytes);
  }
  const verify = missing.actions?.verify;
  if (verify) {
    const payload = { oid: missing.oid, size: missing.size, ...(fileId ? { fileId } : {}) };
    if (isAbsolute(verify.href)) {
      const res = await fetchImpl(verify.href, {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.git-lfs+json', ...(verify.header ?? {}) },
        body: JSON.stringify(payload),
      });
      if (!res.ok)
        throw new CliError(
          'server_error',
          `The server did not accept ${file.file} (HTTP ${res.status}).`,
          {
            hint: 'Run the eval again. If it keeps failing, the file on disk may have changed while it was sent.',
          }
        );
    } else await client.post(verify.href, payload);
  }
}

/** The manifest in parts the server accepts in one request each. */
export function manifestParts<T>(examples: T[]): T[][] {
  const parts: T[][] = [];
  let part: T[] = [];
  let bytes = 0;
  for (const example of examples) {
    const size = JSON.stringify(example).length;
    if (part.length && (part.length >= MANIFEST_EXAMPLES || bytes + size > MANIFEST_BYTES)) {
      parts.push(part);
      part = [];
      bytes = 0;
    }
    part.push(example);
    bytes += size;
  }
  if (part.length) parts.push(part);
  return parts;
}

/** What `stageLocalDataset` put into the draft's dataset. */
export interface StagedDataset {
  examples: LocalExample[];
  /** The folder's digest (`readLocalDataset`). */
  digest: string;
  /** Per example folder name: the ref an experiment runs it by. */
  refs: Map<string, string | null>;
}

/**
 * Put the examples of `<dir>/dataset/` into the dataset of `automationId` for the draft
 * `sourceRef`, without a commit: the server never commits draft examples, so this works for any
 * draft, branch or dev session. Returns null when the server has no such route yet (an older
 * build). `eigenpal eval` and `eigenpal dev` both stage through here.
 */
export async function stageLocalDataset(
  client: ApiClient,
  args: {
    root: string;
    dir: string;
    /** For hints: the automation's name. */
    name: string;
    automationId: string;
    sourceRef: string;
    /** Example folder names to include; all when omitted. */
    examples?: string[];
    /** The command that sends the dataset again, for hints (`eigenpal eval <name>`). */
    again?: string;
  },
  options: { fetch?: typeof fetch; quiet?: boolean } = {}
): Promise<StagedDataset | null> {
  const fetchImpl = options.fetch ?? fetch;
  const { examples, problems, digest } = await readLocalDataset(args.root, args.dir, args.examples);
  const errors = problems.filter((p) => p.severity === 'error');
  if (errors.length)
    throw new CliError(
      'check_failed',
      `${errors.length} problem${errors.length === 1 ? '' : 's'} in ${join(args.dir, 'dataset')}: ${errors
        .slice(0, 3)
        .map((p) => `${p.file ?? ''} ${p.message}`.trim())
        .join('; ')}`,
      {
        hint: `Run \`eigenpal check ${args.name}\` and fix what it reports, then ${args.again ? 'eval again' : 'save again'}.`,
        next: [`eigenpal check ${args.name}`],
      }
    );
  const byOid = new Map<string, LocalDatasetFile>();
  const pointers = new Map<string, LocalDatasetFile>();
  for (const f of examples.flatMap((e) => e.files)) (f.local ? byOid : pointers).set(f.oid, f);
  const refs = new Map<string, string | null>();
  const parts = manifestParts(manifestOf(examples));
  for (const [index, part] of parts.entries()) {
    const body = { version: args.sourceRef, digest, examples: part };
    const send = async (): Promise<DraftAnswer> => {
      try {
        return answerOf(
          await client.post(draftDatasetPath(args.automationId), body, { replaySafe: true })
        );
      } catch (err) {
        if (err instanceof ApiError && routeMissing(err)) throw ROUTE_MISSING;
        throw err;
      }
    };
    let answer: DraftAnswer;
    try {
      answer = await send();
    } catch (err) {
      if (err !== ROUTE_MISSING || index > 0) throw err;
      return null;
    }
    if (!answer.ready) {
      const total = answer.missing.reduce((n, m) => n + (m.size ?? 0), 0);
      if (answer.missing.length && !options.quiet)
        progress(
          `Uploading ${answer.missing.length} file${answer.missing.length === 1 ? '' : 's'} (${Math.ceil(total / 1024)} KB) the server does not have yet`
        );
      for (const missing of answer.missing) {
        const file = byOid.get(missing.oid);
        if (!file) {
          const pointer = pointers.get(missing.oid);
          throw new CliError(
            'not_found',
            `The server does not have ${pointer?.file ?? `the object ${missing.oid}`}, and this folder holds only its LFS pointer.`,
            {
              hint: `Run \`git lfs pull\` to fetch the file here, then ${args.again ? 'eval again' : 'save again'}.`,
              next: ['git lfs pull', ...(args.again ? [args.again] : [])],
            }
          );
        }
        await upload(client, missing, file, fetchImpl);
      }
      answer = await send();
      if (!answer.ready)
        throw new CliError(
          'server_error',
          'The server still lacks dataset files after the upload.',
          {
            hint: 'Try again. If it keeps failing, ask an organization admin to check the dataset storage.',
          }
        );
    }
    for (const e of answer.examples) refs.set(e.name, e.ref);
  }
  return { examples, digest, refs };
}

/**
 * `evalHooks.localDataset`: put the local examples into the draft's dataset and return the example
 * refs for the experiment. Returns [] (with a warning) when the server has no such route yet.
 */
export async function localDatasetForEval(
  args: LocalDatasetArgs,
  options: { fetch?: typeof fetch } = {}
): Promise<string[]> {
  const { client, root, automation, automationId, sourceRef, examples: names } = args;
  const staged = await stageLocalDataset(
    client,
    {
      root,
      dir: automation.dir,
      name: automation.name,
      automationId,
      sourceRef,
      examples: names,
      again: `eigenpal eval ${automation.name}`,
    },
    options
  );
  if (!staged) {
    warning(
      'dataset_not_run',
      `This server cannot run local dataset examples yet, so the ${names.length} example${names.length === 1 ? '' : 's'} in ${join(automation.dir, 'dataset')} ${names.length === 1 ? 'is' : 'are'} skipped.`
    );
    return [];
  }
  return staged.examples.map(
    (e) => staged.refs.get(e.name) ?? `name:${encodeURIComponent(e.name)}`
  );
}

const ROUTE_MISSING = new Error('route missing');

/**
 * The server has no such route (an older build): 405, or a 404 that is not the API's error envelope.
 * The route's own 404 (an automation this key cannot see) names what is missing in `issues` and stays
 * an error.
 */
function routeMissing(err: ApiError): boolean {
  if (err.status === 405) return true;
  if (err.status !== 404) return false;
  const body = err.body as { issues?: unknown } | null | undefined;
  return !(body && typeof body === 'object' && Array.isArray(body.issues) && body.issues.length);
}
