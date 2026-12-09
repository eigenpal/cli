/**
 * The local project build: check every automation and compile it into a
 * verified artifact, the same bytes the server builds from a push. No command
 * prints it any more (the server builds what you push; `eigenpal check` runs
 * the same compile); the worker's build test compares the two.
 */
import { bundleProject } from '@eigenpal/project-compiler';
import {
  agentArtifact,
  automationTarget,
  canonicalArtifactJson,
  verifyBuildArtifact,
  withManifestPropertyOrder,
  type BuildArtifactManifest,
} from '@eigenpal/types';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { env } from '../env';
import { checkProject, type Diagnostic, type ProjectReport } from './check-project';
import type { CliConfig } from './config';
import { gitHead, gitStatus } from './git';
import { loadRepo, type RepoContext } from './local-automations';
import { monorepoSdk } from './monorepo';
import { CLI_VERSION } from './telemetry';
import { error, success, warn } from './ui';
import { installIfOutdated } from './workflow-source';

export async function requireRepo(): Promise<RepoContext> {
  const repo = await loadRepo();
  if (!repo) {
    throw new Error(
      'Not inside an EigenPal repository: no eigenpal.config.ts in this folder or above. Create one with `eigenpal init`, or add an eigenpal.config.ts with `export default {} satisfies EigenPalConfig`.'
    );
  }
  return repo;
}

function printCheckReport(report: ProjectReport, json = false) {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  for (const check of report.checks) {
    const message = `${check.name}: ${check.status}${check.message ? ` (${check.message})` : ''}`;
    if (check.status === 'passed') success(message);
    else if (check.status === 'skipped') warn(message);
    else error(message);
  }
  for (const result of report.automations) {
    const label = `${result.kind} ${result.name}`;
    if (result.skipped) warn(`${label}: ${result.skipped}`);
    else if (result.ok) success(label);
  }
  for (const diagnostic of report.diagnostics) {
    const location = diagnostic.file
      ? `${diagnostic.file}${diagnostic.line ? `:${diagnostic.line}:${diagnostic.column}` : ''}: `
      : '';
    const message = `${location}${diagnostic.code}: ${diagnostic.message}${diagnostic.field ? ` [${diagnostic.field}]` : ''}`;
    if (diagnostic.severity === 'warning') warn(message);
    else error(message);
  }
  if (report.status === 'incomplete')
    warn('Validation is incomplete; skipped checks are not a pass.');
}

/** JSON with sorted keys, so equal content always gives equal bytes. */
const canonicalJson = canonicalArtifactJson;

type BuiltArtifact = {
  out: string;
  manifest: BuildArtifactManifest;
  files: Record<string, string>;
};

/**
 * Check and compile every automation into a verified artifact in `out`
 * (default `.eigenpal/build`). Prints the report and returns null when a check
 * or compile fails.
 */
export async function buildArtifact(
  repo: RepoContext,
  config: CliConfig | undefined,
  opts: {
    out?: string;
    json?: boolean;
    connected?: boolean;
    tests?: boolean;
    missingVariablesAsWarnings?: boolean;
    /** Every problem the checks found, warnings included (CI annotations). */
    onDiagnostics?: (diagnostics: Diagnostic[]) => void;
  } = {}
): Promise<BuiltArtifact | null> {
  if (env.EIGENPAL_CHECK_RUNNING)
    throw new Error('Recursive eigenpal check/build in a project script.');
  const checked = await checkProject(repo, config, opts);
  opts.onDiagnostics?.(checked.report.diagnostics);
  // An incomplete check (a pinned revision, an agent or workflow outside the
  // repository) still builds: the instance resolves those references when it
  // activates. Only a failure, or an automation the check could not compile,
  // stops the build.
  if (
    checked.report.status === 'failed' ||
    checked.report.automations.some((automation) => automation.status === 'skipped')
  ) {
    printCheckReport(checked.report, opts.json);
    return null;
  }
  for (const diagnostic of checked.report.diagnostics)
    if (diagnostic.severity === 'warning')
      warn(`${diagnostic.file ? `${diagnostic.file}: ` : ''}${diagnostic.message}`);
  const out = resolve(repo.root, opts.out ?? '.eigenpal/build');
  const inside = (path: string, parent: string) =>
    path === parent || path.startsWith(`${parent}${sep}`);
  if (
    inside(repo.root, out) ||
    inside(out, join(repo.root, '.git')) ||
    repo.automations.some(
      (a) => inside(join(repo.root, a.dir), out) || inside(out, join(repo.root, a.dir))
    )
  ) {
    throw new Error('Build output must be separate from repository source.');
  }
  if (existsSync(out)) {
    const previous = JSON.parse(
      await readFile(join(out, 'manifest.json'), 'utf8').catch(() => 'null')
    );
    if (!previous || ![1, 2, 3].includes(previous.format) || !Array.isArray(previous.automations)) {
      throw new Error(
        'Refusing to replace an output directory without an EigenPal build manifest.'
      );
    }
  }
  const files: Record<string, string> = {};
  const entries: Array<{
    name: string;
    kind: string;
    target: string;
    path: string;
    file: string;
    sha256: string;
  }> = [];
  const failures: string[] = [];
  // SDK 1.0.0 workflows are one bundle for the project and a manifest per workflow, written to project/.
  const workflowFiles = Object.fromEntries(
    repo.automations
      .filter((a) => a.kind === 'workflow')
      .map((a) => [a.name, join(repo.root, a.entry)])
  );
  for (const automation of repo.automations) {
    if (automation.kind === 'workflow') continue;
    const detail = checked.details.get(automation.entry)!;
    if (detail.error) {
      failures.push(`${automation.kind} ${automation.name}: ${detail.error}`);
      continue;
    }
    if (!config) {
      failures.push(
        `${automation.kind} ${automation.name}: agents compile on the server; sign in with eigenpal auth login`
      );
      continue;
    }
    const { compileLocalAgent } = await import('../lib/agent-definition');
    // The server that compiled it may report provenance; the artifact keeps only what is digested.
    const artifact = agentArtifact(
      await compileLocalAgent(join(repo.root, automation.dir), config)
    );
    const content = canonicalJson(artifact);
    const sha256 = createHash('sha256').update(content).digest('hex');
    const file = `agents/${automation.name}/agent.json`;
    files[file] = content;
    entries.push({
      name: automation.name,
      kind: automation.kind,
      target: automationTarget(automation),
      path: automation.entry,
      file,
      sha256,
    });
  }
  if (failures.length > 0) {
    for (const failure of failures) error(failure);
    return null;
  }
  const head = gitHead(repo.root);
  const dirty = gitStatus(repo.root, ['.eigenpal', relative(repo.root, out)]);
  await mkdir(dirname(out), { recursive: true });
  const staged = await mkdtemp(join(dirname(out), '.eigenpal-build-'));
  let backup: string | undefined;
  let manifest: BuildArtifactManifest;
  try {
    // Format 3 (SDK 1.0.0): one bundle for the project and a manifest per workflow, under project/.
    let bundle: BuildArtifactManifest['bundle'];
    if (Object.keys(workflowFiles).length) {
      const installed = existsSync(
        join(repo.root, 'node_modules/@eigenpal/automations/package.json')
      );
      const sdk = installed ? undefined : monorepoSdk();
      const bundled = await bundleProject(repo.root, {
        outDir: join(staged, 'project'),
        workflows: workflowFiles,
        agents: {},
        compile: { install: installIfOutdated },
        ...(sdk ? { sdkSource: dirname(sdk) } : {}),
      });
      await writeFile(
        join(staged, 'project', 'build.json'),
        canonicalJson({
          format: bundled.format,
          bundle: 'project.js',
          sha256: bundled.sha256,
          workflows: bundled.ids,
        })
      );
      files['project/project.js'] = await readFile(bundled.bundle, 'utf8');
      const sdkPackage = installed
        ? join(repo.root, 'node_modules/@eigenpal/automations/package.json')
        : join(dirname(dirname(sdk!)), 'package.json');
      const sdkVersion =
        (JSON.parse(await readFile(sdkPackage, 'utf8').catch(() => '{}')) as { version?: string })
          .version ?? '1.0.0';
      bundle = {
        file: 'project/project.js',
        sha256: createHash('sha256').update(files['project/project.js']).digest('hex'),
        sdkVersion,
      };
      for (const automation of repo.automations) {
        if (automation.kind !== 'workflow') continue;
        const manifest = bundled.manifests[automation.name];
        if (!manifest) {
          error(`workflow ${automation.name}: eigenpal check refused it`);
          return null;
        }
        const file = `project/workflows/${automation.name}/manifest.json`;
        // Canonical JSON sorts keys: the declared input and output order travels beside them.
        files[file] = canonicalJson(withManifestPropertyOrder(manifest));
        entries.push({
          name: automation.name,
          kind: 'workflow',
          target: automationTarget(automation),
          path: automation.entry,
          file,
          sha256: createHash('sha256').update(files[file]).digest('hex'),
        });
      }
    }
    manifest = verifyBuildArtifact(
      {
        format: 3,
        compiler: { name: '@eigenpal/cli', version: CLI_VERSION, runtimeProtocol: 1 },
        source: {
          commit: head && dirty?.length === 0 ? head : null,
        },
        ...(bundle ? { bundle } : {}),
        automations: entries.sort((a, b) => a.path.localeCompare(b.path)),
      },
      files
    );
    for (const [file, content] of Object.entries(files)) {
      await mkdir(dirname(join(staged, file)), { recursive: true });
      await writeFile(join(staged, file), content);
    }
    await writeFile(join(staged, 'manifest.json'), canonicalJson(manifest));
    if (existsSync(out)) {
      backup = await mkdtemp(join(dirname(out), '.eigenpal-previous-'));
      await rename(out, backup);
    }
    try {
      await rename(staged, out);
    } catch (error) {
      if (backup) {
        await rename(backup, out);
        backup = undefined;
      }
      throw error;
    }
    if (backup) await rm(backup, { recursive: true, force: true });
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  return { out, manifest, files };
}
