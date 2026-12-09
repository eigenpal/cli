/** Which streams are terminals. The kernel sets this per invocation (tests override it). */
export interface Terminal {
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  stderrIsTTY: boolean;
}

let current: Terminal | undefined;

export function terminal(): Terminal {
  return (
    current ?? {
      stdinIsTTY: Boolean(process.stdin.isTTY),
      stdoutIsTTY: Boolean(process.stdout.isTTY),
      stderrIsTTY: Boolean(process.stderr.isTTY),
    }
  );
}

export function setTerminal(value: Terminal | undefined): void {
  current = value;
}
