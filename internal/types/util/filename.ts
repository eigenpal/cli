export interface SanitizeFilenameOptions {
  /** Keep `(` and `)` (for names like `report (1).pdf`). Default false. */
  allowParens?: boolean;
}

/**
 * Reduce an untrusted filename to a single safe path segment.
 *
 * Takes the last path segment (split on `/` and `\`), maps both the stem and the
 * extension through the same character class so path separators, NUL bytes, shell
 * metacharacters and CR/LF cannot survive, lowercases the extension, and replaces
 * a name that reduces to nothing or a relative segment with `unnamed`.
 */
export function sanitizeFilename(name: string, options: SanitizeFilenameOptions = {}): string {
  const base = name.split(/[/\\]/).filter(Boolean).at(-1) ?? '';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot) : '';
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const sanitized = sanitizeFilenamePart(stem, options);
  const safeExt = ext ? sanitizeFilenamePart(ext.toLowerCase(), options) : '';
  const combined = (sanitized || 'unnamed') + (safeExt ? `.${safeExt}` : '');
  return combined === '.' || combined === '..' ? 'unnamed' : combined;
}

function sanitizeFilenamePart(value: string, { allowParens = false }: SanitizeFilenameOptions) {
  return (
    value
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/\.\./g, '_')
      .replace(/[/\\]/g, '_')
      .replace(/\s+/g, '_')
      .replace(allowParens ? /[^\w.()-]/g : /[^\w.-]/g, '_')
      .replace(/_+/g, '_')
      // A leading `-` makes the name look like a flag to any command that ever
      // receives it, and a leading `.` hides it from directory listings.
      .replace(/^[_.-]+|[_.-]+$/g, '')
  );
}
