import { ENV_VAR_MASK_MIN_LENGTH } from './schema';

/** How many times over a secret can have been written as JSON: a request's body, in an error, in an answer. */
const JSON_LEVELS = 3;

/**
 * Masks secret values in run data before it is stored: the database holds
 * `[secret:NAME]` (or `[secret:NAME:json]` for the JSON-escaped form, and
 * `[secret:NAME:trimmed]` without the space around it), never the value.
 *
 * Unmasking is deliberately narrow. Stored data can hold text from documents
 * and other runs, so a placeholder in it is not proof that the secret belongs
 * there; `unmask` only restores what the caller's step has by itself (a retry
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
  /**
   * Restores the secrets in `names`, and any secret that is in one of the texts in `held`: what the caller's
   * step has by itself.
   */
  unmask<T>(value: T, names: readonly string[], held?: unknown): T;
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
  // Text that holds such JSON can be printed as JSON again (the body of a request in an error), which escapes
  // the secret once more and adds another `:json`. Up to `JSON_LEVELS` are found.
  // A secret saved with space around it (a line break after a pasted key) loses it in a request header or a
  // trimmed output, so that form is masked too, and unmasks to itself.
  const trimmed = entries
    .map((entry) => ({
      ...entry,
      value: entry.value.trim(),
      placeholder: `[secret:${entry.name}:trimmed]`,
    }))
    .filter(
      ({ value }, i) => value.length >= ENV_VAR_MASK_MIN_LENGTH && value !== entries[i]!.value
    );
  // Longest first, so nothing of a long secret (the password in a connection URL) stays when a short one (its
  // user name) is found in it.
  const forms = [...entries, ...trimmed]
    .flatMap((entry) => {
      const written = [entry];
      for (let level = 0; level < JSON_LEVELS; level++) {
        const { value, placeholder } = written.at(-1)!;
        const escaped = JSON.stringify(value).slice(1, -1);
        if (escaped === value) break;
        written.push({
          ...entry,
          value: escaped,
          placeholder: placeholder.replace(/\]$/, ':json]'),
        });
      }
      return written;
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
    unmask: (value, names, held) => {
      const own = new Set(forms.filter((f) => names.includes(f.name)).map((f) => f.value));
      const texts: string[] = [];
      walk(held, (text) => (texts.push(text), text));
      // `mask` writes the longest secret it finds, which need not be the one the step used: two can share a
      // value, or one holds the other.
      const restore = forms.filter(
        (f) => own.has(f.value) || texts.some((text) => text.includes(f.value))
      );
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
