/**
 * The usability-loop trace (CLI_SPEC 14): with `EIGENPAL_TRACE=<file>`, one
 * JSON line per invocation. Values of secret-ish flags are replaced by "***".
 */
import { appendFileSync } from 'node:fs';

const SECRET_FLAG = /(key|token|secret|password|passwd|credential|auth)/i;
const ALWAYS_SECRET = new Set(['--value', '--with-token']);

export interface TraceRecord {
  ts: string;
  argv: string[];
  command: string | null;
  exitCode: number;
  errorCode: string | null;
  durationMs: number;
  stdoutBytes: number;
  stderrBytes: number;
}

/** argv with the values of secret-ish flags (and the value of `variables set NAME <value>`) masked. */
export function redactArgv(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    const eq = token.indexOf('=');
    const name = token.startsWith('--') ? (eq > 0 ? token.slice(0, eq) : token) : null;
    const secret = name !== null && (ALWAYS_SECRET.has(name) || SECRET_FLAG.test(name));
    if (secret && eq > 0) {
      out.push(`${name}=***`);
      continue;
    }
    out.push(token);
    if (secret && name !== '--with-token' && i + 1 < argv.length && !argv[i + 1]!.startsWith('-')) {
      out.push('***');
      i++;
    }
  }
  // `variables set NAME <value>`: the value is an argument.
  const words = out.filter((t) => !t.startsWith('-'));
  if (words[0] === 'variables' && words[1] === 'set' && words.length >= 4) {
    const index = out.indexOf(words[3]!);
    if (index >= 0) out[index] = '***';
  }
  return out;
}

export function writeTrace(file: string, record: TraceRecord): void {
  try {
    appendFileSync(file, `${JSON.stringify({ ...record, argv: redactArgv(record.argv) })}\n`);
  } catch {
    // A trace must never break the command.
  }
}
