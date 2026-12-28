#!/usr/bin/env node
/**
 * The `eigenpal` bin: the CLI 1.0 command table (`src/commands-v1`) run by the
 * kernel (`src/kernel`, guide in `src/kernel/KERNEL.md`).
 */
import { realpathSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { allCommands } from './commands-v1';
import { buildCommanderProgram } from './kernel/commander-tree';
import { clearWaitingLine, takeInterruptHandler, takeInterruptNote } from './kernel/output';
import { runCli, setDefaultCommands } from './kernel/run';

const __filename = path.resolve(fileURLToPath(import.meta.url));

setDefaultCommands(allCommands);

/** The command table as a commander tree, for tooling (`getCliHelpStructure`). */
export const program = buildCommanderProgram(allCommands());

// Only run when this file is the entry point (`bun cli.ts` or the installed
// bin), not when imported. Both sides go through realpath because npm and bun
// install the bin as a symlink.
function isEntryPoint(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(__filename);
  } catch {
    return false;
  }
}

/**
 * A reader that closes the pipe early (`eigenpal docs list | head`) is not a
 * failure: stop writing and exit quietly instead of printing Node's EPIPE
 * stack trace.
 */
function exitQuietlyOnClosedPipe(stream: NodeJS.WriteStream): void {
  stream.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE')
      process.exit(typeof process.exitCode === 'number' ? process.exitCode : 0);
    throw err;
  });
}

if (isEntryPoint()) {
  // Stopped (Ctrl-C, or an agent's shell at its timeout): say what keeps running on the server first.
  const stop = (code: number) => {
    const close = takeInterruptHandler();
    if (close) return close();
    clearWaitingLine();
    const note = takeInterruptNote();
    if (note) process.stderr.write(`\n${note}\n`);
    process.exit(code);
  };
  process.on('SIGINT', () => stop(130));
  process.on('SIGTERM', () => stop(143));
  exitQuietlyOnClosedPipe(process.stdout);
  exitQuietlyOnClosedPipe(process.stderr);
  const code = await runCli(process.argv.slice(2));
  // Let stdout drain before exiting (a large JSON document through a pipe).
  process.exitCode = code;
}
