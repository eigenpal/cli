import {
  NEEDS_TYPESCRIPT,
  upgradeProjectInstructionsAndFiles,
  writeProjectEnvTypes,
  type LocalAgent,
} from '@eigenpal/project-compiler';
import {
  documentEvaluationSchema,
  modelCatalogFromList,
  projectEnvironmentProblems,
  projectModelProblems,
  projectModelsFor,
  projectModelSources,
  readProjectConfig,
  ROOT_CONFIG_FILE,
  setVariableCommand,
  type ProjectConfig,
} from '@eigenpal/types';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import pc from 'picocolors';
import { getProcessEnv } from '../../env';
import {
  CliError,
  defineCommand,
  emit,
  progress,
  resolveContext,
  setExitCode,
  type HandlerContext,
} from '../../kernel';
import { isAutomationId } from '../../lib/automation-id';
import { checkProject, type Diagnostic } from '../../lib/check-project';
import type { CliConfig } from '../../lib/config';
import {
  agentDetails,
  knownAutomations,
  resolveLocalAutomation,
} from '../../lib/local-automations';
import { buildLocalWorkflows } from '../../lib/workflow-build';
import { installCommand, missingDependencies, shellPath } from './lib/dependencies';
import {
  automationOfFile,
  datasetExamples,
  registeredDatasetChecks,
  requireRepo,
} from './lib/local';

/** One finding, as `eigenpal check` prints it (CLI_SPEC 4.4). */
export interface CheckDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  file: string | null;
  line: number | null;
  column: number | null;
  automation: string | null;
  message: string;
  hint: string;
  fixable: boolean;
  /** Commands that fix or follow it, ready to run ([] when the fix is an edit). */
  next: string[];
}

/** Hints by code: always a thing to do (CLI_SPEC 4.5). */
const HINTS: Record<string, string> = {
  type_error:
    'Fix the type error at that line; `eigenpal check` runs the same compiler as the server build.',
  typescript:
    'Add TypeScript to the project (`npm install --save-dev typescript`) and commit the lockfile.',
  // Not a code: the hint of a `typescript` diagnostic when TypeScript is there (see toDiagnostic).
  typecheck_failed:
    'TypeScript is installed, but it could not check the project. Fix what the message names, often a setting in tsconfig.json or a package that is not installed completely.',
  config:
    'Fix eigenpal.config.ts: it must `export default { ... } satisfies EigenPalConfig`, written as plain values (the server reads it without running it).',
  environments_invalid:
    'Fix environments in eigenpal.config.ts: one entry ({ repo, branch, path }) per environment of the server, named as `eigenpal status` names them, in release order from the first, each on its own branch.',
  model_unavailable:
    'Set a model the server offers in eigenpal.config.ts (models, or environments.<env>.models for one environment), or ask an admin to add it to the installation. `eigenpal models list` lists what the server offers.',
  models_unchecked:
    'Run `eigenpal check --connected` again when the server answers; `eigenpal models list` lists its models.',
  module_disabled:
    'Check the server and organization with `eigenpal status`. Ask an operator to enable the module or remove the dependency.',
  modules_unchecked:
    'Check the connection with `eigenpal status`. Older servers may omit the module list.',
  environments_unchecked:
    'Run `eigenpal check --connected` again when the server answers; `eigenpal status` shows its environments.',
  package_json: 'Fix package.json: it must be valid JSON.',
  lint: "Fix what the project's lint script reports (`npm run lint`).",
  test: 'Fix the failing tests (`npm test`).',
  bundle:
    'Fix the import or build error named in the message; the server build bundles the same way.',
  compile: 'Fix the agent definition named in the message.',
  recursive_check: 'Remove `eigenpal check` from that package.json script.',
  instance_required:
    'Run `eigenpal check --connected` to check the invoked automation on the server.',
  agent_contract_unresolved:
    'Run `eigenpal check --connected` to check the invoked agent on the server.',
  invoke_target_not_found:
    'Fix the name of the invoked automation, or create it; `eigenpal automations list --live` lists what exists.',
  invoke_target_not_runnable:
    'Check the project and the name. If both are right, ask an admin of that project for Runner access; whoever starts the run needs it too.',
  invoke_target_unchecked: 'Run `eigenpal check --connected` again when the server answers.',
  invoke_target_unnamed:
    "Import the automation from its own file (agent.ts, workflow.ts, parser.ts, extractor.ts) in this project, or name it ('reviewer').",
  variable_missing:
    'Set it with `eigenpal variables set <NAME>` (add --secret for a secret), or remove it from the workflow.',
  tests_missing: 'Add a "test" script to package.json, or leave out --tests.',
  tests_none:
    'Add a test next to the automation (`<automation>/workflow.test.ts`; `eigenpal docs read guides/typescript-workflows` shows how), or leave out --tests.',
  no_automations:
    'Add a workflow (<name>/workflow.ts), an agent (agent.ts), a parser (parser.ts), an extractor (extractor.ts) or a verification queue (queue.ts) to the project folder before you push to the production branch or release: `eigenpal docs read cli/add-an-automation` shows how.',
  queue:
    'Name a queue of this project: the name of the folder that holds its queue.ts, written as plain text.',
  queue_invalid:
    'Fix the queue.ts: it default-exports createQueue({ ... }) with settings only. Access, assignments and webhook addresses are set on the server, not in Git.',
  review_queue_unknown:
    'Set reviewQueue to the name of a folder of this project that holds a queue.ts, add that queue, or leave reviewQueue out.',
  variables_unchecked: 'Run `eigenpal variables list` to see what is set, or check again later.',
  environments_unused:
    'Keep the environments for other installations or omit them if this project has no release path or named model overrides.',
  email_address_taken: 'Give each automation a unique address in triggers.email.aliases.',
  step_timeout_over_run:
    "`timeout` of createWorkflow is the longest a whole run may take. If it is meant as the limit of each step, name it `stepTimeout`; otherwise make it longer, or the step's own timeout shorter.",
  studio_read_only: 'This file is edited in Studio; change it there or remove the marker.',
};

function snake(code: string): string {
  if (/^TS\d+$/.test(code)) return 'type_error';
  return code
    .replace(/^EP_/, '')
    .replace(/^CHECK_/, '')
    .toLowerCase();
}

function hintFor(code: string): string {
  return HINTS[code] ?? 'Fix what the message says, then run `eigenpal check` again.';
}

/** The commands of a diagnostic: what to run to fix it, or to check it further. */
function nextFor(code: string, input: { fixable?: boolean; variable?: string } = {}): string[] {
  if (input.fixable) return ['eigenpal check --fix'];
  switch (code) {
    case 'typescript':
      return ['npm install --save-dev typescript'];
    case 'lint':
      return ['npm run lint'];
    case 'test':
      return ['npm test'];
    case 'instance_required':
    case 'agent_contract_unresolved':
      return ['eigenpal check --connected'];
    case 'invoke_target_not_found':
      return ['eigenpal automations list --live'];
    case 'variable_missing':
      return [setVariableCommand(input.variable ?? '<NAME>')];
    case 'variables_unchecked':
      return ['eigenpal variables list'];
    case 'module_disabled':
    case 'modules_unchecked':
      return ['eigenpal status'];
    case 'no_automations':
      return ['eigenpal docs read cli/add-an-automation'];
    default:
      return [];
  }
}

export const check = defineCommand({
  path: 'check',
  sdk: {
    local: 'Checks the files in this folder.',
    also: ['auth.check', 'automations.get', 'variables.list', 'models.list', 'promotion.get'],
  },
  lane: 'P',
  group: 'project',
  summary: 'Check the project the way the server build will. Changes nothing unless --fix.',
  description:
    'Typecheck, lint, the workflow graph, dataset folders and everything the server build would refuse. Exit 1 on an error; warnings do not fail. With automation names it reports those automations and the checks of the whole project (typecheck, lint, dependencies), which every automation needs; `automations` and `scope` say what was checked.',
  args: [{ name: 'automation', summary: 'Only these automations (default: all)', variadic: true }],
  flags: [
    {
      name: 'connected',
      type: 'boolean',
      summary:
        'Also check modules, variables, models, environments and invoked automations on the server',
    },
    { name: 'tests', type: 'boolean', summary: "Also run the project's test script" },
    { name: 'fix', type: 'boolean', summary: 'Apply the mechanical fixes and report what changed' },
  ],
  examples: [
    'eigenpal check',
    'eigenpal check payment-review',
    'eigenpal check --fix',
    'eigenpal check --connected --tests',
  ],
  result: [
    'ok',
    'automations[]',
    "queues[] (the project's verification queues, always checked)",
    'scope',
    'errorCount',
    'warningCount',
    'diagnostics[]{severity,code,file,line,column,automation,message,hint,fixable,next[]}',
    'fixed[]{file,message}',
    'notChecked[] (every automation, when the dependencies are not installed; else empty)',
    "tests{status,summary} (with --tests: passed, failed or skipped, and the test runner's own count; null without --tests)",
    'next[] (after --fix wrote files: git add them)',
  ],
  exitCodes: {
    0: 'no errors (warnings do not fail)',
    1: 'errors found: fix the diagnostics, run again',
    4: 'not signed in (only with --connected): eigenpal auth login',
    5: 'not in a project, or no such automation: cd into one, eigenpal automations list',
  },
  confirm: 'read',
  seeAlso: ['eigenpal run <automation>', 'eigenpal eval <automation>'],
  handler: runCheck,
});

/** The sign-in, when there is one: it checks the project's models and environments too. `--connected` requires it. */
async function optionalSignIn(
  ctx: HandlerContext,
  required: boolean
): Promise<{ config: CliConfig; project: string | null } | undefined> {
  try {
    // The project of this folder: its link, else the one built from its Git origin.
    const resolved = await resolveContext(ctx, { preferProject: true });
    return { config: resolved.config, project: resolved.project?.ref ?? null };
  } catch (err) {
    if (required) throw err;
    return undefined;
  }
}

async function runCheck(ctx: HandlerContext): Promise<void> {
  if (getProcessEnv().EIGENPAL_CHECK_RUNNING)
    throw new CliError(
      'usage',
      'A package.json script of this project runs `eigenpal check` again.',
      {
        hint: 'Remove `eigenpal check` from the lint and test scripts.',
      }
    );
  const repo = await requireRepo();
  const names = (ctx.args.automation as string[] | undefined) ?? [];
  const only = names.map((name) => {
    const found = resolveLocalAutomation(repo, name);
    if (!found && repo.queues.some((queue) => queue.name === name))
      throw new CliError('not_found', `${name} is a verification queue, not an automation.`, {
        hint: 'Every check covers all queues of the project: leave the name out.',
        next: ['eigenpal check'],
      });
    // `check` reads the source in this folder: an id names an automation on the server, not a folder.
    if (!found && isAutomationId(name))
      throw new CliError('invalid_value', `${name} is an id, and \`check\` reads folders.`, {
        hint: 'Name the automation or give its path. `eigenpal automations get <id>` shows its name.',
        next: [`eigenpal automations get ${name}`],
      });
    if (!found)
      throw new CliError('not_found', `No automation named ${name} in this project.`, {
        hint: `${knownAutomations(repo)} See them with \`eigenpal automations list\`.`,
        next: ['eigenpal automations list'],
      });
    return found.name;
  });
  const connected = ctx.flags.connected === true;
  const signIn = await optionalSignIn(ctx, connected);

  const fixed: Array<{ file: string; message: string }> = [];
  if (ctx.flags.fix === true) fixed.push(...(await applyFixes(repo)));

  // Without its dependencies nothing builds: one diagnostic with the command, not a page of follow-on errors.
  const missing = missingDependencies(repo.root);
  if (missing.length > 0) {
    const command = installCommand(repo.root);
    setExitCode(1);
    const diagnostic: CheckDiagnostic = {
      severity: 'error',
      code: 'dependencies_missing',
      file: 'package.json',
      line: null,
      column: null,
      automation: null,
      message: `The project's dependencies are not installed: node_modules has no ${missing.join(', ')}.`,
      hint: `Run \`${command}\` (package.json already lists them), then \`eigenpal check\` again.`,
      fixable: false,
      next: [command, 'eigenpal check'],
    };
    return emit(
      {
        ok: false,
        automations: only.length ? only : repo.automations.map((a) => a.name),
        queues: repo.queues.map((queue) => queue.name),
        scope: only.length ? 'named' : 'project',
        errorCount: 1,
        warningCount: 0,
        diagnostics: [diagnostic],
        fixed,
        // Nothing was compiled or tested: every automation waits for the install.
        notChecked: only.length ? only : repo.automations.map((a) => a.name),
        tests: ctx.flags.tests === true ? { status: 'skipped', summary: null } : null,
        ...commitNext(fixed),
      },
      (value) => renderCheck(value as CheckDocument)
    );
  }

  progress('Checking the project...');
  const { report, agents } = await checkProject(repo, signIn?.config, {
    connected,
    tests: ctx.flags.tests === true,
    // With --env the server is another one than this folder's link: its project has another id there.
    project: ctx.global.env ? null : signIn?.project,
  });

  const diagnostics: CheckDiagnostic[] = report.diagnostics.map((d) => toDiagnostic(repo, d));
  // Tests that did not run are a warning, never a silent pass.
  for (const item of report.checks)
    if (item.name === 'test' && item.status === 'skipped')
      diagnostics.push(
        projectWarning(item.code ?? 'tests_missing', `${item.message ?? 'No test script'}.`)
      );

  // "No errors in all 0 automations" said nothing about what an empty project does. While nothing is
  // live, an empty build goes live with nothing to run; once something is live, EigenPal refuses it
  // and keeps the previous build live (it never retires everything at once).
  if (!only.length && repo.automations.length === 0 && repo.queues.length === 0)
    diagnostics.push(
      projectWarning(
        'no_automations',
        'The project holds no automation and no verification queue. If nothing of it is live yet, its build goes live with nothing to run. If something is live, EigenPal refuses to put this build live and the previous build stays live.'
      )
    );
  if (connected && signIn) diagnostics.push(...(await variableDiagnostics(repo, signIn)));
  if (signIn) diagnostics.push(...(await projectConfigDiagnostics(repo.root, signIn, connected)));
  diagnostics.push(...(await datasetDiagnostics(repo, agents)));

  const shown = only.length
    ? diagnostics.filter(
        (d) =>
          d.automation === null ||
          only.includes(d.automation) ||
          // The project loads as one bundle: one workflow that does not load leaves the named ones unchecked.
          d.code === 'bundle'
      )
    : diagnostics;
  const errors = shown.filter((d) => d.severity === 'error').length;
  const warnings = shown.length - errors;
  if (errors > 0) setExitCode(1);
  const testCheck = report.checks.find((item) => item.name === 'test');
  emit(
    {
      ok: errors === 0,
      // The automations whose diagnostics this reports; project-wide ones (no automation, or a bundle that
      // does not load) always.
      automations: only.length ? only : repo.automations.map((a) => a.name),
      queues: repo.queues.map((queue) => queue.name),
      scope: only.length ? 'named' : 'project',
      errorCount: errors,
      warningCount: warnings,
      diagnostics: shown,
      fixed,
      notChecked: [],
      tests:
        ctx.flags.tests === true
          ? {
              status: testCheck?.status ?? 'skipped',
              summary: testCheck?.message ?? null,
            }
          : null,
      ...(written(fixed).length
        ? commitNext(fixed)
        : errors === 0
          ? { next: successNext(repo, only) }
          : {}),
    },
    (value) => renderCheck(value as CheckDocument)
  );
}

/** The files `--fix` wrote are part of the change: `next` adds them to the commit. */
function commitNext(fixed: Array<{ file: string; message: string }>): { next?: string[] } {
  const files = written(fixed);
  return files.length ? { next: [`git add ${files.map(shellPath).join(' ')}`] } : {};
}

/**
 * After a clean check (F12): the next step of the loop. For named automations, the first one's inputs and
 * ready run command, then its eval, or without examples to eval on, how a run becomes the first one; for the
 * whole project, the automations to pick one from. Queues alone run nothing: releasing is next.
 */
function successNext(repo: Awaited<ReturnType<typeof requireRepo>>, only: string[]): string[] {
  if (repo.automations.length === 0 && repo.queues.length > 0)
    return ['eigenpal release patch --dry-run'];
  const name = only[0];
  if (!name) return ['eigenpal automations list'];
  const automation = repo.automations.find((a) => a.name === name);
  const examples = automation ? datasetExamples(repo.root, automation).length : 0;
  return [
    `eigenpal automations get ${name}`,
    examples ? `eigenpal eval ${name}` : 'eigenpal datasets add --from-run <run>',
  ];
}

const written = (fixed: Array<{ file: string; message: string }>) => fixed.map((f) => f.file);

type CheckDocument = {
  ok: boolean;
  automations: string[];
  queues: string[];
  scope: 'named' | 'project';
  errorCount: number;
  warningCount: number;
  diagnostics: CheckDiagnostic[];
  fixed: Array<{ file: string; message: string }>;
  notChecked?: string[];
  tests?: { status: string; summary: string | null } | null;
  next?: string[];
};

function projectWarning(
  code: string,
  message: string,
  file: string | null = null
): CheckDiagnostic {
  return {
    severity: 'warning',
    code,
    file,
    line: null,
    column: null,
    automation: null,
    message,
    hint: hintFor(code),
    fixable: false,
    next: nextFor(code),
  };
}

function toDiagnostic(
  repo: Awaited<ReturnType<typeof requireRepo>>,
  d: Diagnostic
): CheckDiagnostic {
  const code = snake(d.code);
  // Only a missing compiler is fixed by installing one; any other failure of the check has its own hint.
  const help = code === 'typescript' && d.message !== NEEDS_TYPESCRIPT ? 'typecheck_failed' : code;
  const file = d.file ? d.file.split('\\').join('/') : null;
  const message = code === 'type_error' ? `${d.code}: ${d.message}` : d.message;
  return {
    severity: d.severity,
    code,
    file,
    line: d.line ?? null,
    column: d.column ?? null,
    automation: d.automation ?? automationOfFile(repo, file ?? undefined)?.name ?? null,
    message: d.field ? `${message} (${d.field})` : message,
    hint: hintFor(help),
    fixable: false,
    next: nextFor(help),
  };
}

interface CatalogModel {
  id: string;
  kind: string;
  aliases?: string[];
  available?: boolean;
}

/**
 * A standalone installation can apply its named model overrides without a release path.
 * Older servers report the local name only through the path, so share that lookup with
 * the release checks. Without --connected a server that does not answer skips the check.
 */
async function projectConfigDiagnostics(
  root: string,
  signIn: { config: CliConfig },
  connected: boolean
): Promise<CheckDiagnostic[]> {
  let config: ProjectConfig;
  try {
    const read = readProjectConfig(readFileSync(join(root, ROOT_CONFIG_FILE), 'utf8'), {
      strict: false,
    });
    if (!read.ok) return [];
    config = read.config;
  } catch {
    return [];
  }
  const pins =
    config.models ||
    Object.values(config.environments ?? {}).some((environment) => environment.models);
  if (!pins && !config.environments) return [];
  const { ApiClient, ApiError } = await import('../../lib/client');
  const client = new ApiClient(signIn.config);
  const diagnostics: CheckDiagnostic[] = [];
  let models: CatalogModel[] | undefined;
  let environment: string | null = null;
  let standalone = false;
  // The headers identify standalone deployments even for Git-only environments.
  // Old servers may lack this endpoint. Their promotion settings are still useful.
  try {
    const { body, headers } = await client.getWithHeaders('/v1/models');
    if (pins) models = (body as { data?: CatalogModel[] }).data ?? [];
    environment = headers.get('X-Eigenpal-Environment');
    standalone = headers.get('X-Eigenpal-Promotion') === 'disabled';
  } catch (error) {
    if (pins && connected) {
      const why = error instanceof Error ? ` (${error.message})` : '';
      diagnostics.push(
        projectWarning(
          'models_unchecked',
          `The server did not list its models${why}, so the models in eigenpal.config.ts were not checked.`,
          ROOT_CONFIG_FILE
        )
      );
    }
  }
  if (config.environments && !standalone) {
    try {
      const settings = (await client.get('/v1/promotion')) as {
        environment?: string;
        path?: Array<{ name: string }>;
      };
      environment ??= settings.environment ?? null;
      const environments = (settings.path ?? []).map((env) => env.name);
      for (const message of projectEnvironmentProblems(config, { environments }))
        diagnostics.push({
          ...projectWarning('environments_invalid', message, ROOT_CONFIG_FILE),
          severity: 'error',
        });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'promotion_disabled') standalone = true;
      else if (connected) {
        const why = error instanceof Error ? ` (${error.message})` : '';
        diagnostics.push(
          projectWarning(
            'environments_unchecked',
            `The server did not list its environments${why}, so environments in eigenpal.config.ts were not checked.`,
            ROOT_CONFIG_FILE
          )
        );
      }
    }
  }
  if (config.environments && standalone && !environment)
    diagnostics.push(
      projectWarning(
        'environments_unused',
        pins
          ? 'This installation follows the tracked branch and reported no environment name for model overrides.'
          : 'This installation follows the tracked branch and does not use a release path.',
        ROOT_CONFIG_FILE
      )
    );
  if (models) diagnostics.push(...modelDiagnostics(config, environment, models));
  return diagnostics;
}

/** The public catalog tells LLMs from OCR models. Server builds also check the exact roles. */
function modelDiagnostics(
  config: ProjectConfig,
  environment: string | null,
  models: CatalogModel[]
): CheckDiagnostic[] {
  const catalog = modelCatalogFromList({
    models: models
      .filter((model) => model.available !== false)
      .map((model) => ({
        id: model.id,
        aliases: model.aliases,
        roles: model.kind === 'ocr' ? ['ocr'] : ['workflowStep', 'agentInference', 'judge'],
      })),
  });
  return projectModelProblems({
    models: projectModelsFor(config, environment),
    sources: projectModelSources(config, environment),
    environment,
    catalog,
  }).map((message) => ({
    ...projectWarning('model_unavailable', message, ROOT_CONFIG_FILE),
    severity: 'error' as const,
  }));
}

/** `--connected`: every variable a workflow declares must be defined on the server. */
async function variableDiagnostics(
  repo: Awaited<ReturnType<typeof requireRepo>>,
  signIn: { config: CliConfig; project: string | null }
): Promise<CheckDiagnostic[]> {
  const { ApiClient, ApiError } = await import('../../lib/client');
  const client = new ApiClient(signIn.config);
  const list = async (query: Record<string, string>) =>
    (
      ((await client.get('/v1/variables', query)) as { data?: Array<{ name: string }> }).data ?? []
    ).map((v) => v.name);
  let defined: Set<string>;
  // A project key sees only its project's own variables: one set organization-wide may still exist.
  let projectOnly = false;
  try {
    defined = new Set(await list(signIn.project ? { project: signIn.project } : {}));
  } catch (error) {
    const projectKey =
      error instanceof ApiError && error.code === 'project_key_out_of_scope' && signIn.project;
    try {
      if (!projectKey) throw error;
      defined = new Set(await list({ project: signIn.project!, scope: 'project' }));
      projectOnly = true;
    } catch (cause) {
      const why = cause instanceof Error ? ` (${cause.message})` : '';
      return [
        projectWarning(
          'variables_unchecked',
          `The server did not list its variables${why}, so they were not checked.`
        ),
      ];
    }
  }
  const build = await buildLocalWorkflows(repo);
  const out: CheckDiagnostic[] = [];
  for (const automation of repo.automations) {
    const env = build.manifests.get(automation.name)?.env ?? [];
    for (const name of env)
      if (!defined.has(name))
        out.push({
          // A project key cannot see organization-wide variables: not set here is not proof it is missing.
          severity: projectOnly ? 'warning' : 'error',
          code: 'variable_missing',
          file: automation.entry,
          line: null,
          column: null,
          automation: automation.name,
          message: projectOnly
            ? `${automation.name} needs the variable ${name}, which is not set in project ${signIn.project}. This key cannot see organization-wide variables; if ${name} is not set there either, runs are refused until it is.`
            : `${automation.name} needs the variable ${name}, which is not set on the server. Runs are refused until it is.`,
          hint: hintFor('variable_missing').replace('<NAME>', name),
          fixable: false,
          next: nextFor('variable_missing', { variable: name }),
        });
  }
  return out;
}

/** The dataset folder checks lane D registers (CLI_SPEC 11.2). */
async function datasetDiagnostics(
  repo: Awaited<ReturnType<typeof requireRepo>>,
  agents: Map<string, LocalAgent>
): Promise<CheckDiagnostic[]> {
  const checks = registeredDatasetChecks();
  if (checks.length === 0) return [];
  const withData = repo.automations.filter((a) => datasetExamples(repo.root, a).length > 0);
  if (withData.length === 0) return [];
  const build = await buildLocalWorkflows(repo);
  const out: CheckDiagnostic[] = [];
  for (const automation of withData) {
    const agent = agents.get(automation.name);
    const manifest = build.manifests.get(automation.name);
    const compiled =
      automation.kind === 'workflow' ? manifest : agent && agentDetails(automation, agent);
    for (const item of checks) {
      const found = await item.check({
        root: repo.root,
        automation,
        examples: datasetExamples(repo.root, automation),
        inputSchema: compiled?.inputSchema,
        // An extractor's examples hold the extracted data alone, never the envelope around it.
        outputSchema:
          automation.documentKind && manifest
            ? documentEvaluationSchema({
                documentKind: automation.documentKind,
                outputSchema: manifest.outputSchema as Record<string, unknown> | undefined,
              })
            : compiled?.outputSchema,
        evaluation: compiled?.evaluation,
      });
      for (const d of found)
        out.push({
          severity: d.severity,
          code: d.code,
          file: d.file,
          line: d.line ?? null,
          column: d.column ?? null,
          automation: automation.name,
          message: d.message,
          hint: d.hint ?? hintFor(d.code),
          fixable: d.fixable ?? false,
          next: nextFor(d.code, { fixable: d.fixable }),
        });
    }
  }
  return out;
}

/** Whether to commit eigenpal-env.d.ts: yes, typed invokes in a fresh clone and in CI need it. */
const ENV_TYPES_COMMIT = 'Commit it with your change: a fresh clone and CI type-check with it.';

/**
 * `--fix`: the generated types, and nothing else. It does not run the project's formatter, which
 * would rewrite files the check never flagged; `npm run format` is the user's to run.
 */
async function applyFixes(
  repo: Awaited<ReturnType<typeof requireRepo>>
): Promise<Array<{ file: string; message: string }>> {
  const fixed: Array<{ file: string; message: string }> = [];
  const types = writeProjectEnvTypes(repo.root);
  if (types.changed)
    fixed.push({
      file: relative(repo.root, types.path),
      message: `Wrote the generated types. ${ENV_TYPES_COMMIT}`,
    });
  // Source of a 1.0 release candidate: AI-step prompt, rules and context, agent rules, knowledge and
  // .withFilesystem({ skills }) become instructions and files.
  const upgrade = upgradeProjectInstructionsAndFiles(repo.root);
  for (const file of upgrade.files)
    fixed.push({
      file,
      message: `Moved the old settings into instructions and files: ${upgrade.changed
        .filter((line) => line.startsWith(`${file}: `))
        .map((line) => line.slice(file.length + 2))
        .join('; ')}.`,
    });
  return fixed;
}

/** "3 automations", "1 verification queue" or both. */
function counted({ automations, queues }: CheckDocument): string {
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
  const held = queues.length ? count(queues.length, 'verification queue') : '';
  return automations.length || !held
    ? `${count(automations.length, 'automation')}${held ? ` and ${held}` : ''}`
    : held;
}

function renderCheck(doc: CheckDocument): string {
  const lines: string[] = [];
  for (const fix of doc.fixed) lines.push(`${pc.green('✓')} ${fix.file}: ${fix.message}`);
  const files = written(doc.fixed);
  if (files.length)
    lines.push(
      `  --fix wrote ${files.length} file${files.length === 1 ? '' : 's'}; commit ${files.length === 1 ? 'it' : 'them'} with your change: git add ${files.map(shellPath).join(' ')}`
    );
  for (const d of doc.diagnostics) {
    const where = d.file
      ? `${d.file}${d.line ? `:${d.line}${d.column ? `:${d.column}` : ''}` : ''}  `
      : '';
    const mark = d.severity === 'error' ? pc.red('✗') : pc.yellow('!');
    lines.push(`${mark} ${where}${d.message} ${pc.dim(`(${d.code})`)}`);
    lines.push(`  ${pc.dim(d.hint)}`);
    if (d.next.length) lines.push(`  ${pc.dim('Next:')} ${d.next.join('   ')}`);
  }
  if (doc.tests && doc.tests.status !== 'skipped')
    lines.push(
      `${doc.tests.status === 'passed' ? pc.green('✓') : pc.red('✗')} Tests ${doc.tests.status}${doc.tests.summary ? `: ${doc.tests.summary}` : ''}`
    );
  const summary = `${doc.errorCount} error${doc.errorCount === 1 ? '' : 's'}, ${doc.warningCount} warning${doc.warningCount === 1 ? '' : 's'}`;
  // What was checked: the named automations (and the checks of the whole project), or all of them,
  // never counting one this check could not compile.
  const notChecked = doc.notChecked ?? [];
  const checked = doc.automations.length - notChecked.length;
  const scope =
    doc.scope === 'named'
      ? `${doc.automations.filter((name) => !notChecked.includes(name)).join(', ') || 'none of the named automations'} and the project-wide checks`
      : notChecked.length
        ? `${checked} of the ${doc.automations.length} automations of the project`
        : `all ${counted(doc)} of the project`;
  const unchecked = notChecked.length ? ` Not checked: ${notChecked.join(', ')} (see above).` : '';
  lines.push(
    doc.ok
      ? `${pc.green('✓')} No errors in ${scope} (${summary}).`
      : `${pc.red('✗')} ${summary} in ${scope}.${unchecked}`
  );
  if (doc.ok && doc.next?.length && !files.length)
    lines.push(`${pc.dim('Next:')} ${doc.next.join('   ')}`);
  return `${lines.join('\n')}\n`;
}
