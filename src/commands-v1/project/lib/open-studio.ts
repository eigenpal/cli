import { getProcessEnv } from '../../../env';

/**
 * Whether `dev` opens Studio in the browser: `--open` / `--no-open` decide;
 * otherwise only in an interactive terminal, so an agent, a script or CI
 * running `npm run dev` never pops a tab on someone's desktop.
 */
export function shouldOpenStudio(
  open: boolean | undefined,
  terminal: { interactive: boolean; ci: boolean } = {
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    ci: Boolean(getProcessEnv().CI),
  }
): boolean {
  return open ?? (terminal.interactive && !terminal.ci);
}
