import { isAbsolute, relative, sep } from 'node:path';

/** `path` relative to the working directory when it lies below it, else as given: for messages. */
export function displayPath(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel && !rel.startsWith('..') ? rel : path;
}

/** A relative path that leaves its base folder (`..`, `../x`, or absolute); `..cache` does not. */
export function leavesFolder(rel: string): boolean {
  return isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`);
}

/** `path` is `root` or lies below it (a sibling named `..cache` is not above it). */
export function isInside(root: string, path: string): boolean {
  return !leavesFolder(relative(root, path));
}
