import { mimeTypeForExtension } from '@eigenpal/types';
import { extname } from 'node:path';

/** The MIME type of a file name by its extension; empty for an unknown extension. */
export function guessMimeType(filename: string): string {
  return mimeTypeForExtension(extname(filename)) ?? '';
}
