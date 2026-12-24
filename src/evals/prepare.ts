// Prepares a pinned dev draft for the Vitest runner (`createEvalTest`). Plain Node APIs only:
// source compilation uses esbuild.
import { resetOutput } from '../kernel/output';
import { ApiClient } from '../lib/client';
import {
  loadRepo,
  localDetails,
  prepareDevRun,
  resolveLocalAutomation,
} from '../lib/local-automations';
import { setJsonMode } from '../lib/ui';
import { evalSignIn } from './sign-in';

setJsonMode(true);
// The runner shows stderr as the reason of a failure: warnings stay out of it.
resetOutput({ json: true });
try {
  const target = process.argv[2];
  if (!target) throw new Error('An automation target is required');
  const repo = await loadRepo();
  if (!repo) throw new Error('Run evals from an EigenPal project');
  const automation = resolveLocalAutomation(repo, target);
  if (!automation) throw new Error(`Automation ${target} does not exist in this project`);
  const config = await evalSignIn();
  if (!config.apiKey) throw new Error('Sign in with eigenpal auth login before running evals');
  const details = await localDetails(repo, automation);
  if (details.error) throw new Error(details.error);
  const plan = await prepareDevRun(repo, details, new ApiClient(config), config);
  const version = plan.target.slice(plan.target.lastIndexOf('@') + 1);
  process.stdout.write(JSON.stringify({ target: `${automation.name}@${version}` }));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Could not prepare eval'}\n`);
  process.exitCode = 1;
}
