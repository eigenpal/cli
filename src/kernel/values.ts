/** Reading flag values: durations, `@path` and `-`, the dynamic flags of `run`. */
import { readFileSync } from 'node:fs';
import { CliError } from './errors';

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** `90s`, `10m`, `2h`, `7d`, `500ms` (or a bare number of seconds) in milliseconds. */
export function parseDuration(text: string): number {
  // The unit is required: `60` could be seconds or minutes, so it is refused (write 60s).
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(text.trim());
  if (!match)
    throw new CliError('invalid_value', `"${text}" is not a duration.`, {
      hint: /^\d+(\.\d+)?$/.test(text.trim())
        ? `Add the unit: ${text.trim()}s, ${text.trim()}m or ${text.trim()}h.`
        : 'Write a duration like 90s, 10m, 2h or 7d.',
    });
  return Math.round(Number(match[1]) * UNITS[match[2]!]!);
}

/** Default `--timeout`: 30 minutes. */
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;

/** `@path` reads a file, `-` reads stdin, anything else is the text itself (CLI_SPEC 3). */
export function readValue(value: string): string {
  if (value === '-') return readFileSync(0, 'utf8');
  if (value.startsWith('@')) {
    const path = value.slice(1);
    try {
      return readFileSync(path, 'utf8');
    } catch (err) {
      throw new CliError('invalid_value', `Could not read ${path}: ${(err as Error).message}`, {
        hint: 'Check the path after @.',
      });
    }
  }
  return value;
}

/** `readValue`, parsed as JSON. */
export function readJsonValue(value: string, flag: string): unknown {
  const text = readValue(value);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new CliError('invalid_value', `${flag} is not valid JSON: ${(err as Error).message}`, {
      hint: `Pass JSON, @file.json or - (stdin) to ${flag}.`,
    });
  }
}

/**
 * `--input` of `run` (CLI_SPEC 2.1): values that start with `{` or `@`, or
 * are `-`, are the whole document; anything else is `<name>=<value>`. Pairs
 * win over the document. Values of pairs stay strings (typing them by the
 * input schema is the caller's job).
 */
export function parseInputFlag(values: string[]): {
  document: Record<string, unknown> | null;
  pairs: Record<string, string>;
} {
  let document: Record<string, unknown> | null = null;
  const pairs: Record<string, string> = {};
  for (const value of values) {
    if (value === '-' || value.startsWith('{') || value.startsWith('@')) {
      const parsed = readJsonValue(value, '--input');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new CliError('invalid_value', '--input must be a JSON object.', {
          hint: 'Write --input <name>=<value> once per input, or --input \'{"name": "value"}\'.',
        });
      document = { ...(document ?? {}), ...(parsed as Record<string, unknown>) };
      continue;
    }
    const eq = value.indexOf('=');
    if (eq <= 0)
      throw new CliError(
        'invalid_value',
        `--input ${value} is neither <name>=<value> nor a JSON document.`,
        {
          hint: "Write --input <name>=<value> once per input, or --input '{...}', --input @file.json, --input -. The inputs are in `eigenpal automations get <automation>`.",
        }
      );
    pairs[value.slice(0, eq)] = value.slice(eq + 1);
  }
  return { document, pairs };
}
