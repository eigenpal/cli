import {
  artifactSha256,
  BUILD_REF_PREFIX,
  buildDigest,
  canonicalArtifactJson,
  verifyBuildArtifact,
  type BuildArtifactManifest,
} from '@eigenpal/types';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Where a published build lives in the organization repository (`refs/eigenpal/builds/`, never a branch). */
export { BUILD_REF_PREFIX };

const GIT_TIMEOUT_MS = 60_000;

/** Run git without blocking the event loop, with a time limit and an optional abort signal. */
function runGit(
  root: string,
  args: string[],
  env: Record<string, string | undefined>,
  input = '',
  signal?: AbortSignal
): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn('git', args, { cwd: root, env, signal, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error(`git ${args[0]} took longer than ${GIT_TIMEOUT_MS / 1000} seconds`));
    }, GIT_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) done(stdout.trim());
      else fail(new Error(stderr.trim() || 'Git publication failed'));
    });
    child.stdin.end(input);
  });
}

/**
 * The publication commit for a verified build: the project's source tree at
 * `sourceCommit` plus the compiled files and `.eigenpal-artifact/manifest.json`,
 * with fixed identity and dates so the same build always gives the same
 * commit. Written to the object database only; HEAD, the index and every ref
 * stay untouched. A CLI deploy and a server build push it to `ref`.
 *
 * `digest` is the build's digest (`buildDigest`): the same for every commit
 * with the same project folder, so promotion can compare builds of different
 * commits. `ref` (`refs/eigenpal/builds/<sha256 of the manifest>`) is named after
 * the manifest, which records the source commit, so every publication commit
 * has its own ref: build refs are only ever created, never moved.
 *
 * `sourceTree` is the project's folder when the project is not the repository
 * root (`<commit>:<folder>`); by default the whole tree of `sourceCommit`.
 */
export async function createPublicationCommit(
  root: string,
  input: {
    manifest: BuildArtifactManifest;
    files: Record<string, string>;
    sourceCommit: string;
    sourceTree?: string;
    env?: Record<string, string | undefined>;
    /** Stops the git commands; the abort reason is thrown. */
    signal?: AbortSignal;
  }
): Promise<{ commit: string; digest: string; ref: string }> {
  verifyBuildArtifact(input.manifest, input.files);
  if (input.manifest.source.commit !== input.sourceCommit)
    throw new Error('The build manifest does not record the commit it is published from.');
  const scratch = await mkdtemp(join(tmpdir(), 'eigenpal-publish-'));
  try {
    const env = {
      // A library has no env module of its own: the caller's environment, or this process's.
      // eslint-disable-next-line no-process-env
      ...(input.env ?? process.env),
      GIT_INDEX_FILE: join(scratch, 'index'),
      GIT_AUTHOR_NAME: 'EigenPal build',
      GIT_AUTHOR_EMAIL: 'build@eigenpal.invalid',
      GIT_COMMITTER_NAME: 'EigenPal build',
      GIT_COMMITTER_EMAIL: 'build@eigenpal.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    };
    const git = (args: string[], stdin?: string) => runGit(root, args, env, stdin, input.signal);
    await git(['read-tree', input.sourceTree ?? input.sourceCommit]);
    const manifestJson = canonicalArtifactJson(input.manifest);
    const entries = Object.entries({
      ...input.files,
      '.eigenpal-artifact/manifest.json': manifestJson,
    });
    // One hash-object and one update-index for all files, however many there are.
    const blobs = join(scratch, 'blobs');
    await mkdir(blobs);
    const paths = await Promise.all(
      entries.map(async ([, content], index) => {
        const file = join(blobs, String(index));
        await writeFile(file, content);
        return file;
      })
    );
    const hashes = (
      await git(['hash-object', '-w', '--stdin-paths'], `${paths.join('\n')}\n`)
    ).split('\n');
    if (hashes.length !== entries.length) throw new Error('Git publication failed: hash-object');
    await git(
      ['update-index', '-z', '--index-info'],
      entries.map(([path], index) => `100644 ${hashes[index]}\t${path}\0`).join('')
    );
    const tree = await git(['write-tree']);
    const commit = await git(['commit-tree', tree, '-m', 'EigenPal verified build']);
    return {
      commit,
      digest: buildDigest(input.manifest),
      ref: `${BUILD_REF_PREFIX}${artifactSha256(manifestJson)}`,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
