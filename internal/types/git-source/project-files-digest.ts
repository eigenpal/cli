/**
 * Digests of project files. Apart from `project-files`, which Studio's pages use: in a browser
 * `node:crypto` is a large polyfill, and only builds and the server hash files.
 */
import { createHash } from 'node:crypto';

/** The SHA-256 of bytes, hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The digest of a set of imported project files (`path` and content SHA-256, sorted by path), or undefined
 * for none. A workflow definition carries it (`filesDigest`): a version is written only when the definition
 * changes, so a commit that changes only a .docx or .md must change the definitions that import it.
 */
export function projectFilesDigest(
  files: ReadonlyArray<{ path: string; sha256: string }>
): string | undefined {
  if (!files.length) return undefined;
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)))
    hash.update(`${file.path}\0${file.sha256}\n`);
  return hash.digest('hex');
}
