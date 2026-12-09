// The sign-in of the Vitest eval runner: the one `eigenpal run` and `eigenpal eval` use (the kernel's
// resolution: EIGENPAL_API_KEY, the link's server, the active profile), so evals never reach another
// server or project than a run from the same folder.
import { resolveContext } from '../kernel/context';
import type { CliConfig } from '../lib/config';

export async function evalSignIn(): Promise<CliConfig> {
  return (await resolveContext({ global: { yes: false, quiet: true } })).config;
}
