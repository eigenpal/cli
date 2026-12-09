/** Pure rules for a project's folder and branch names (no database). */

/** A project folder that is not a plain relative path inside the repository. */
export class InvalidProjectPathError extends Error {
  constructor(readonly path: string) {
    super(
      'Enter the project folder as a relative path inside the repository, such as retail or apps/retail. Leave it empty for the root.'
    );
  }
}

/**
 * The project's folder in canonical form: a relative POSIX path with no
 * leading slash, no backslashes, no empty, `.` or `..` segments and no
 * trailing slash. `''` (or `.`) is the repository root. Anything else throws
 * {@link InvalidProjectPathError}, so a folder can never point outside the
 * repository and one folder has exactly one spelling (the source uniqueness
 * index compares it as text).
 */
export function normalizeProjectPath(input: string): string {
  const path = input.trim().replace(/\/+$/, '');
  if (path === '' || path === '.') return '';
  if (path.length > 200 || path.startsWith('/') || path.includes('\\')) {
    throw new InvalidProjectPathError(input);
  }
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.' || segment === '..' || hasControlCharacter(segment))
      throw new InvalidProjectPathError(input);
  }
  return path;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Git's rules for a branch name (`git check-ref-format --branch`), enough to refuse what no host accepts. */
export function isValidBranchName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 200 &&
    !hasControlCharacter(name) &&
    !/[\s~^:?*[\\]/.test(name) &&
    !/^[-/]|\/\/|\.\.|@\{|\/\.|^\.|\.lock(?:\/|$)|[/.]$/.test(name) &&
    name !== '@'
  );
}
