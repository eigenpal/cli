import { isInside } from '@eigenpal/project-compiler';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, resolve } from 'node:path';
import { guessMimeType } from '../lib/fs-helpers';

/** Resolve fixtures before any API mutations. Keep bytes in the revision hash. */
export async function resolveEvalFixtures(
  value: unknown,
  root: string,
  dir: string
): Promise<unknown> {
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => resolveEvalFixtures(item, root, dir)));
  }
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  if ('$fixture' in object) {
    if (
      Object.keys(object).length !== 1 ||
      typeof object.$fixture !== 'string' ||
      !object.$fixture.trim()
    )
      throw new Error('Invalid eval fixture reference');
    const path = object.$fixture;
    if (isAbsolute(path)) throw new Error('Eval fixtures must use repository-relative paths');
    const project = await realpath(root);
    let file: string;
    try {
      file = await realpath(resolve(root, dir, path));
    } catch {
      throw new Error(`Eval fixture not found: ${path}`);
    }
    if (!isInside(project, file))
      throw new Error(`Eval fixture must stay inside the project: ${path}`);
    const info = await stat(file);
    if (!info.isFile()) throw new Error(`Eval fixture is not a file: ${path}`);
    if (info.size > 50 * 1024 * 1024) throw new Error(`Eval fixture exceeds 50 MB: ${path}`);
    const bytes = await readFile(file);
    return {
      $inline: {
        filename: basename(file),
        mimeType: guessMimeType(file) || 'application/octet-stream',
        base64: bytes.toString('base64'),
      },
    };
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(object))
    result[key] = await resolveEvalFixtures(item, root, dir);
  return result;
}
