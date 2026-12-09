import { ENV_VAR_MASK_MIN_LENGTH } from './schema';

/**
 * Masks secret values in run data before it is stored: the database holds
 * `[secret:NAME]` (or `[secret:NAME:json]` for the JSON-escaped form), never
 * the value.
 *
 * Unmasking is deliberately narrow. Stored data can hold text from documents
 * and other runs, so a placeholder in it is not proof that the secret belongs
 * there; `unmask` only restores the names a caller passes, which the worker
 * limits to the secrets the step's own configuration references (a retry
 * reusing its first attempt's resolved config).
 *
 * Only strings, arrays and plain objects are walked, and an object is copied
 * only when something in it changed.
 */
export interface SecretMasker {
  readonly names: readonly string[];
  /** Length of the longest secret value, so streamed text can hold back that much. */
  readonly longest?: number;
  mask<T>(value: T): T;
  unmask<T>(value: T, names: readonly string[]): T;
}

export function createSecretMasker(secrets: Record<string, string>): SecretMasker | null {
  // Longest first, so a secret that contains another is replaced whole.
  const entries = Object.entries(secrets)
    .filter(([, value]) => value.length >= ENV_VAR_MASK_MIN_LENGTH)
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([name, value]) => ({ name, value, placeholder: `[secret:${name}]` }));
  if (entries.length === 0) return null;
  // A secret with a quote, a backslash or a line break (a PEM key, a JSON
  // credential) is escaped wherever it was printed as JSON (a stringified step
  // output, a span attribute), so the escaped form is masked too, under its own
  // placeholder (`[secret:NAME:json]`) that unmasks back to the escaped form:
  // a JSON body that embedded the secret stays valid JSON after a round trip.
  // One level of escaping is covered; a value escaped twice is not recognised.
  const forms = entries
    .flatMap((entry) => {
      const escaped = JSON.stringify(entry.value).slice(1, -1);
      return escaped === entry.value
        ? [entry]
        : [entry, { ...entry, value: escaped, placeholder: `[secret:${entry.name}:json]` }];
    })
    .sort((a, b) => b.value.length - a.value.length);

  return {
    names: entries.map((e) => e.name),
    longest: forms[0]?.value.length ?? 0,
    mask: (value) =>
      walk(value, (text) =>
        forms.reduce(
          (out, { value: secret, placeholder }) =>
            out.includes(secret) ? out.replaceAll(secret, placeholder) : out,
          text
        )
      ),
    unmask: (value, names) => {
      const restore = forms.filter((f) => names.includes(f.name));
      if (restore.length === 0) return value;
      return walk(value, (text) =>
        text.includes('[secret:')
          ? // A function replacement: `$&`, `$$` and friends in a secret are literal text.
            restore.reduce((out, f) => out.replaceAll(f.placeholder, () => f.value), text)
          : text
      );
    },
  };
}

function walk<T>(value: T, text: (s: string) => string): T {
  if (typeof value === 'string') return text(value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = walk(item, text);
      if (next !== item) changed = true;
      return next;
    });
    return (changed ? out : value) as T;
  }
  if (value && typeof value === 'object' && isPlainObject(value)) {
    let out: Record<string, unknown> | null = null;
    for (const [key, child] of Object.entries(value)) {
      const next = walk(child, text);
      if (next !== child) (out ??= { ...(value as Record<string, unknown>) })[key] = next;
    }
    return (out ?? value) as T;
  }
  return value;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
