/**
 * `eigenpal datasets add --from-run <run>` (CLI_SPEC 11.2): the run as a dataset example folder in
 * this project, `<automation>/dataset/<example>/`, from `GET /v1/runs/{id}/example` (lane S, S9).
 * Writes `input.json`, `expected.json` (the reviewer's corrections win), `meta.json` and the files
 * under `input/` and `expected/`. Nothing on the server changes; the person reviews and commits.
 */
import { DATASET_NAME_PATTERN } from '@eigenpal/types';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import {
  CliError,
  defineCommand,
  emitChange,
  progress,
  resolveContext,
  warning,
} from '../../kernel';
import { ApiError } from '../../lib/client';
import { resolveLocalAutomation } from '../../lib/local-automations';
import { studioUrl } from '../../lib/studio-url';
import { requireRepo } from '../project/lib/local';
import {
  DATASET_DIR,
  DATASET_EXPECTED_JSON,
  DATASET_INPUT_JSON,
  DATASET_META_JSON,
} from './lib/folder';
import { matchDatasetLfs } from './lib/lfs-rule';

type Obj = Record<string, unknown>;

interface ExampleFile {
  path: string;
  role: 'input' | 'expected';
  download: string;
  bytes: number | null;
}

interface RunExample {
  run: { id: string; automation: { id: string; name: string | null; type?: string } };
  name: string;
  input: unknown;
  expected: unknown;
  expectedSource: string;
  /** The approved verification the expected output comes from. */
  verification: string | null;
  /** Null: a server from before corrections made in Verification were read here. */
  warnings: Array<{ code: string; message: string }> | null;
  meta: Obj | null;
  files: ExampleFile[];
}

/** A server path inside the example folder: `input/...` or `expected/...`, no `..`, no absolute. */
function safeExamplePath(path: string, role: string): boolean {
  if (!path.startsWith(`${role}/`) || path.includes('\\') || path.includes('\0')) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function exampleOf(body: unknown, runId: string): RunExample {
  const b = (body ?? {}) as Obj;
  const run = (b.run ?? {}) as Obj;
  const automation = (run.automation ?? {}) as Obj;
  if (typeof b.name !== 'string' || !Array.isArray(b.files) || typeof automation.id !== 'string')
    throw new CliError('server_error', `The server's example of run ${runId} is incomplete.`, {
      hint: 'Update the server to EigenPal 1.0, or ask an organization admin.',
    });
  return {
    run: {
      id: typeof run.id === 'string' ? run.id : runId,
      automation: {
        id: automation.id,
        name: typeof automation.name === 'string' ? automation.name : null,
        type: typeof automation.type === 'string' ? automation.type : undefined,
      },
    },
    name: b.name,
    input: b.input ?? {},
    expected: b.expected ?? null,
    expectedSource: typeof b.expectedSource === 'string' ? b.expectedSource : 'none',
    verification: typeof b.verificationTaskId === 'string' ? b.verificationTaskId : null,
    warnings: Array.isArray(b.warnings)
      ? (b.warnings as Obj[]).map((w) => ({ code: String(w.code), message: String(w.message) }))
      : null,
    meta: b.meta && typeof b.meta === 'object' ? (b.meta as Obj) : null,
    files: (b.files as Obj[]).map((f) => ({
      path: String(f.path ?? ''),
      role: f.role === 'expected' ? 'expected' : 'input',
      download: String(f.download ?? ''),
      bytes: typeof f.bytes === 'number' ? f.bytes : null,
    })),
  };
}

export const datasetsAdd = defineCommand({
  path: 'datasets add',
  sdk: {
    local: 'Writes an example folder into the Git working tree.',
    also: ['runs.example.get', 'runs.artifacts.get', 'automations.get'],
  },
  lane: 'D',
  group: 'records',
  summary: 'Write a dataset example in this folder from a run. You commit it.',
  description:
    "The example holds the run's input, its output as expected (a reviewer's corrections win) and its files. The corrections are those of the run's review, or of its approved verification. When two corrections differ, nothing is written: name the right one with --verification. Nothing is written either when you cannot read an approved verification: the person who submitted it can. When a person changed values in a review step of the run, meta.json holds those values as the step's review fixture, so the eval completes the review the same way.",
  flags: [
    {
      name: 'from-run',
      type: 'string',
      value: '<run>',
      required: true,
      summary: 'The run to turn into an example',
    },
    {
      name: 'name',
      type: 'string',
      value: '<example>',
      summary: 'Example name (default: derived from the run)',
    },
    {
      name: 'verification',
      type: 'string',
      value: '<task>',
      summary: 'Take the corrections of this approved verification; `none` ignores Verification',
    },
  ],
  examples: [
    'eigenpal datasets add --from-run exec_8f2a',
    'eigenpal datasets add --from-run exec_8f2a --name over-limit-eur',
    'eigenpal datasets add --from-run exec_8f2a --project finance-ops',
    'eigenpal datasets add --from-run exec_8f2a --verification hrt_3c1d',
  ],
  result: ['automation', 'example', 'path', 'files[]', 'next[]'],
  exitCodes: {
    0: 'written; review and commit it',
    4: 'an approved verification of the run is not yours to read',
    5: 'no such run or verification, or not in a project folder',
    6: 'an example with that name exists: pass --name; or the corrections of the run differ: pass --verification',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal check', 'eigenpal eval <automation>'],
  handler: async (ctx) => {
    const runId = String(ctx.flags.fromRun ?? '').trim();
    const name = typeof ctx.flags.name === 'string' ? ctx.flags.name.trim() : undefined;
    if (name !== undefined && (!DATASET_NAME_PATTERN.test(name) || name.length > 128))
      throw new CliError('invalid_value', `"${name}" is not a valid example name.`, {
        hint: 'An example name is 1 to 128 lowercase letters, digits, hyphens or underscores, starting with a letter or digit.',
      });
    const verification =
      typeof ctx.flags.verification === 'string' ? ctx.flags.verification.trim() : undefined;
    if (verification === '')
      throw new CliError('invalid_value', '--verification needs a task id, or `none`.', {
        hint: 'Copy the id from the address of the approved review in Studio.',
      });
    const repo = await requireRepo();
    const resolved = await resolveContext(ctx, { preferProject: true });
    const { client } = resolved;
    let body: unknown;
    try {
      body = await client.get(`/v1/runs/${encodeURIComponent(runId)}/example`, {
        ...(name ? { name } : {}),
        ...(verification === 'none'
          ? { ignoreVerification: 'true' }
          : verification
            ? { verificationTaskId: verification }
            : {}),
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404 && verification && verification !== 'none')
        throw new CliError(
          'not_found',
          `No approved verification ${verification} of run ${runId} that you can read.`,
          {
            hint: 'Check the run id, and copy the id from the address of the approved review in Studio.',
            next: [`eigenpal runs get ${runId}`],
          }
        );
      if (err instanceof ApiError && err.code === 'verification_conflict')
        throw new CliError('conflict', `${err.message} Nothing was written.`, {
          hint: 'Open the reviews in Studio and name the right one with --verification <task>. `--verification none` ignores all of them.',
          next: [`eigenpal datasets add --from-run ${runId} --verification <task>`],
        });
      if (err instanceof ApiError && err.code === 'verification_not_readable')
        throw new CliError('forbidden', `${err.message} Nothing was written.`, {
          hint: `${(err.body as Obj).hint ?? ''} \`--verification none\` writes the example without the corrections: then correct expected.json yourself.`.trim(),
        });
      if (err instanceof ApiError && err.status === 404)
        throw new CliError('not_found', `No run ${runId} here.`, {
          hint: 'Check the id with `eigenpal runs list`.',
          next: ['eigenpal runs list --limit 10'],
        });
      if (err instanceof ApiError && err.status === 409)
        throw new CliError('conflict', `Run ${runId} has not finished, so it has no output yet.`, {
          hint: 'Wait for it, then add it again.',
          next: [`eigenpal runs get ${runId} --wait`, `eigenpal datasets add --from-run ${runId}`],
        });
      throw err;
    }
    const example = exampleOf(body, runId);
    if (example.warnings === null && verification && verification !== 'none') {
      // Servers before 1.2 drop the unknown parameter and answer with the uncorrected output.
      if (example.expectedSource !== 'review')
        throw new CliError(
          'not_found',
          `This server did not use verification ${verification}. Nothing was written.`,
          { hint: 'Check the profile, or ask an organization admin to update the server.' }
        );
    }
    if (!DATASET_NAME_PATTERN.test(example.name) || example.name.length > 128)
      throw new CliError('server_error', `The server named the example "${example.name}".`, {
        hint: 'Pass a name with --name.',
      });
    for (const file of example.files)
      if (!safeExamplePath(file.path, file.role))
        throw new CliError('server_error', `The server sent an unsafe file path: ${file.path}.`, {
          hint: 'Nothing was written. Ask an organization admin to check the server version.',
        });

    for (const { code, message } of example.warnings ?? []) warning(code, message);
    if (example.warnings === null && verification !== 'none')
      warning(
        'verification_not_checked',
        verification
          ? `This older server does not say which correction it used. Check that expected.json holds the answer of verification ${verification}.`
          : 'This server does not read corrections made in Verification for an example. If the run was corrected there, correct expected.json by hand.'
      );

    // The run names its automation: find its folder here.
    const shown = example.run.automation.name ?? example.run.automation.id;
    const automation = resolveLocalAutomation(repo, shown);
    if (!automation)
      throw new CliError(
        'not_found',
        `Run ${runId} is a run of ${shown}, which is not an automation of this folder.`,
        {
          hint: 'Run the command inside the project that holds that automation.',
          next: ['eigenpal automations list'],
        }
      );

    const datasetAbs = join(repo.root, automation.dir, DATASET_DIR);
    const datasetRel = [automation.dir, DATASET_DIR].filter(Boolean).join('/');
    const rel = `${datasetRel}/${example.name}`;
    const target = join(datasetAbs, example.name);
    if (existsSync(target))
      throw new CliError('already_exists', `The example ${rel} already exists.`, {
        hint: 'Pick another name with --name, or delete the folder first.',
        next: [`eigenpal datasets add --from-run ${runId} --name ${example.name}-2`],
      });

    // Write into a hidden folder first, then move it in place: a failed download leaves nothing.
    await mkdir(datasetAbs, { recursive: true });
    const temp = join(datasetAbs, `.${example.name}.partial-${process.pid}`);
    await rm(temp, { recursive: true, force: true });
    const written: Array<{ path: string; role: string; bytes: number | null }> = [];
    try {
      await mkdir(temp, { recursive: true });
      await writeFile(join(temp, DATASET_INPUT_JSON), json(example.input));
      if (example.expected !== null)
        await writeFile(join(temp, DATASET_EXPECTED_JSON), json(example.expected));
      if (example.meta && Object.keys(example.meta).length)
        await writeFile(join(temp, DATASET_META_JSON), json(example.meta));
      for (const file of example.files) {
        progress(`Downloading ${file.path}`);
        const dest = join(temp, ...file.path.split('/'));
        await mkdir(dirname(dest), { recursive: true });
        const res = await client.getStream(file.download);
        if (!res.body) throw new Error(`No content for ${file.path}`);
        await pipeline(
          Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>),
          createWriteStream(dest)
        );
        written.push({ path: `${rel}/${file.path}`, role: file.role, bytes: file.bytes });
      }
      await rename(temp, target);
    } catch (err) {
      await rm(temp, { recursive: true, force: true });
      throw err;
    }

    // Migrated datasets keep their files in LFS by a rule of their own: a new dataset follows them.
    const lfsRule = await matchDatasetLfs({
      root: repo.root,
      datasetAbs,
      datasetRel,
      files: written.map((file) => file.path),
    });
    const files = [
      ...(lfsRule ? [{ path: lfsRule, role: 'gitattributes', bytes: null }] : []),
      { path: `${rel}/${DATASET_INPUT_JSON}`, role: 'json', bytes: null },
      ...(example.expected !== null
        ? [{ path: `${rel}/${DATASET_EXPECTED_JSON}`, role: 'json', bytes: null }]
        : []),
      ...(example.meta && Object.keys(example.meta).length
        ? [{ path: `${rel}/${DATASET_META_JSON}`, role: 'json', bytes: null }]
        : []),
      ...written,
    ];
    const project = resolved.project?.slug ?? resolved.project?.ref ?? null;
    const record = {
      automation: automation.name,
      example: example.name,
      path: rel,
      run: example.run.id,
      expectedSource: example.expectedSource,
      verification: example.verification,
      files,
      url: studioUrl(
        resolved.baseUrl,
        project,
        `/runs?selected=${encodeURIComponent(example.run.id)}`
      ),
    };
    emitChange(record, {
      changed: true,
      message: `Wrote ${rel} from run ${example.run.id} (${files.length} files)${example.verification ? `, with the corrected output of verification ${example.verification}` : ''}${example.meta?.review ? ", with the reviewer's changes in meta.json so the eval completes the review the same way" : ''}${lfsRule ? `, and ${lfsRule} so its files go to Git LFS like the other datasets` : ''}. Review it, then commit it.`,
      next: [
        lfsRule ? `git add ${lfsRule} ${rel}` : `git add ${rel}`,
        `eigenpal check ${automation.name}`,
        `eigenpal eval ${automation.name} --example ${example.name}`,
      ],
    });
  },
});
