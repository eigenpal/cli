import { describe, expect, test } from 'bun:test';
import { dim, error, info, setJsonMode, success, warn } from './ui';

describe('jsonMode', () => {
  test('silences status chatter on stderr but keeps errors loud', () => {
    setJsonMode(true);
    try {
      const captured = captureStdio(() => {
        success('pushed');
        info('detail');
        dim('hint');
        warn('careful');
      });
      expect(captured.stderr).toBe('');
      const errCaptured = captureStdio(() => {
        error('boom');
      });
      expect(stripAnsi(errCaptured.stderr)).toContain('boom');
    } finally {
      setJsonMode(false);
    }
  });
});

function stripAnsi(s: string): string {
  // ESLint warns about control-char regex literals; the strip is intentional here.
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

function captureStdio(fn: () => void): { stdout: string; stderr: string } {
  let stdout = '';
  let stderr = '';
  const origLog = console.log;
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  console.log = (...args: unknown[]) => {
    stdout += args.map(String).join(' ') + '\n';
  };

  (process.stderr as any).write = (chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  };
  try {
    fn();
  } finally {
    console.log = origLog;

    (process.stderr as any).write = origStderrWrite;
  }
  return { stdout, stderr };
}
