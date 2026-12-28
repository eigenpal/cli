/**
 * Compile the agents of a project on this machine, to check them: no sign-in and no server. The server's
 * compile (a QuickJS sandbox with the platform's SDK) stays the one that decides what a deploy runs.
 *
 * All agents go into one bundle, each loaded on its own, and one child process evaluates it the way a workflow
 * is evaluated (compile.ts): Node's permission model, no environment. The compiler is the project's own
 * `@eigenpal/automations/compiler`. What the server's sandbox does not have is taken away (agent-sandbox.ts),
 * so an agent that loads here loads there.
 */
import {
  automationOfEntry,
  CompiledAgentDataSchema,
  isProjectFileImport,
  isSkillEntry,
  projectFileModule,
  validateAgentSchema,
  type CapturedSourceFile,
  type CompiledAgentData,
} from '@eigenpal/types';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { matchAgentSandbox } from './agent-sandbox';
import { captureAgentSourceFiles, skillFolderLocalFiles } from './agent-source';
import {
  bundleSource,
  declarationLine,
  evaluateAgentsBundle,
  type BundlePlugin,
  type CompileOptions,
} from './compile';
import { isBuildInterruption, WorkflowSourceError, type BuildDiagnostic } from './errors';
import { SANDBOX_GLOBALS } from './sandbox-globals.generated';
import { isOldSdkManifest, OLD_SDK, sdkVersionOf } from './sdk-version';

export type LocalAgent = {
  /** The entry as given, project-relative: `sales/triage/agent.ts`. */
  entry: string;
  /** The agent's name: its folder's name. */
  name: string;
} & (
  | {
      ok: true;
      /**
       * What the server's compile gives for the same source, apart from `executable`: `manifest` (with `name`),
       * `inputSchema`, `outputSchema`, `instructions`, `tools`, `resources` and `evaluation`.
       */
      definition: CompiledAgentData;
      /** The project files it imports, skill folder files included, project-relative. */
      projectFiles: string[];
    }
  | {
      ok: false;
      /** At least one. `file` is project-relative; `line` is there when it is known. */
      errors: Array<BuildDiagnostic & { file: string }>;
    }
);

type Evaluated = { ok: true; value: unknown } | { ok: false; message: string; stack: string };

/**
 * Compile `entries` (project-relative `agent.ts` paths), in the order given. Never rejects for a fault in an
 * agent: each one has its own result. It does not install packages; run `installPackages` first when needed.
 */
export async function compileAgentsLocally(
  projectRoot: string,
  entries: readonly string[],
  options: CompileOptions = {}
): Promise<LocalAgent[]> {
  if (!entries.length) return [];
  // Real path: the bundler and Node report files by it (/var is /private/var on macOS).
  const root = realpathSync(resolve(projectRoot));
  const failed = (entry: string, errors: BuildDiagnostic[]): LocalAgent => ({
    entry,
    name: nameOf(entry),
    ok: false,
    errors: errors.map((error) => ({ ...error, file: projectPath(root, error.file) ?? entry })),
  });
  let evaluated: Record<string, Evaluated>;
  try {
    const bundle = await bundleSource(join(root, ENTRY), [agentEntryPlugin(root, entries)], {
      ...options,
      projectRoot: root,
      sourceRoot: `${pathToFileURL(root).href}/`,
      maxBytes: Infinity,
      agentSandbox: true,
      projectFileModule: (path) => projectFileModule(path, readProjectFile(root, path)),
    });
    evaluated = (await evaluateAgentsBundle(bundle.code, options)) as Record<string, Evaluated>;
  } catch (error) {
    if (isBuildInterruption(error)) throw error;
    // One agent that does not bundle fails the bundle of all: compile each alone to say which.
    if (entries.length > 1) {
      const each: LocalAgent[] = [];
      for (const entry of entries)
        each.push(...(await compileAgentsLocally(projectRoot, [entry], options)));
      return each;
    }
    return [failed(entries[0]!, problemsOf(error))];
  }
  return entries.map((entry): LocalAgent => {
    const result = evaluated[entry]!;
    const source = readFileSync(join(root, entry), 'utf8');
    if (!result.ok) {
      const frame = authorFrame(root, result.stack);
      // Found by the compiler after the file was loaded (a schema it cannot use): the option it names.
      const option = /^([a-zA-Z]+)[.:]/.exec(result.message)?.[1];
      const line = option ? declarationLine(source, option) : undefined;
      return failed(entry, [{ ...(frame ?? (line ? { line } : {})), message: result.message }]);
    }
    try {
      const { projectFiles } = captureAgentSourceFiles(join(root, dirname(entry)), 'agent.ts', {
        projectRoot: root,
      });
      return {
        entry,
        name: nameOf(entry),
        ok: true,
        definition: definitionOf(root, entry, result.value),
        projectFiles,
      };
    } catch (error) {
      return failed(entry, problemsOf(error));
    }
  });
}

const problemsOf = (error: unknown): BuildDiagnostic[] =>
  error instanceof WorkflowSourceError && error.diagnostics.length
    ? error.diagnostics.map((problem) => ({ ...problem, message: bundlerMessage(problem.message) }))
    : [{ message: error instanceof Error ? error.message : String(error) }];
/** The bundler's own words for what `agentSandbox` refuses name its settings, not the fix. */
const BUNDLER_MESSAGES: Array<[RegExp, string]> = [
  [
    /^Top-level await/,
    'An agent cannot use await at the top level: its definition is loaded synchronously. Do that work in a step of a workflow.',
  ],
  [/"import\.meta"/, 'import.meta has no value in an agent: its code is not run from its file.'],
  [
    /will not be bundled/,
    'An agent cannot load a file by a computed path with import() or require(): import it at the top of the file by its name.',
  ],
];
const bundlerMessage = (message: string): string =>
  BUNDLER_MESSAGES.find(([said]) => said.test(message))?.[1] ?? message;
const nameOf = (entry: string) => automationOfEntry(entry)?.name ?? '';

/** The same finishing the server's compile does: AGENT.md, then the platform's own checks. */
function definitionOf(root: string, entry: string, value: unknown): CompiledAgentData {
  const compiled = value as CompiledAgentData;
  if (isOldSdkManifest(compiled.manifest)) throw new Error(OLD_SDK);
  const agentMd = join(root, dirname(entry), 'AGENT.md');
  const instructions =
    compiled.manifest.instructions ??
    (existsSync(agentMd) ? readFileSync(agentMd, 'utf8') : undefined);
  const parsed = CompiledAgentDataSchema.safeParse({
    ...compiled,
    sdkVersion: sdkVersionOf(root),
    manifest: { ...compiled.manifest, name: nameOf(entry) },
    ...(instructions?.trim() ? { instructions } : {}),
  });
  if (!parsed.success)
    throw new Error(
      parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
    );
  for (const field of ['inputSchema', 'outputSchema'] as const) {
    const schema = parsed.data[field];
    if (!schema) continue;
    const checked = validateAgentSchema(JSON.stringify(schema), field);
    if (!checked.valid) throw new Error(`${field}: ${checked.errors.join('; ')}`);
  }
  return parsed.data;
}

/** The generated entry, in the project so that its boundary holds; never written to disk. */
const ENTRY = '.eigenpal-agents.js';

const SANDBOX =
  "an agent's code runs in a sandbox without Node.js modules, npm packages and web or Node.js globals such as console, URL, setTimeout and fetch. It can import files of the project, @eigenpal/automations and zod; do other work in a step of a workflow.";

/** Each agent is loaded by its own import, so that one that throws leaves the others their result. */
const entrySource = (entries: readonly string[]) => `
import { compileAgent } from '@eigenpal/automations/compiler';
const agents = { ${entries.map((entry) => `${JSON.stringify(entry)}: () => import(${JSON.stringify(`./${entry}`)})`).join(', ')} };
export async function compileAgents() {
  const removed = (${matchAgentSandbox.toString()})(${JSON.stringify(SANDBOX_GLOBALS)});
  const out = {};
  for (const [entry, load] of Object.entries(agents))
    try {
      const agent = (await load()).default;
      if (agent?.kind !== 'agent')
        throw new Error('agent.ts must default-export createAgent({ ... }).');
      out[entry] = { ok: true, value: compileAgent(agent) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const missing = /^(\\S+) is not defined$/.exec(message)?.[1];
      out[entry] = {
        ok: false,
        message: removed.includes(missing) ? message + ${JSON.stringify(`: ${SANDBOX}`)} : message,
        stack: String(error?.stack ?? ''),
      };
    }
  return out;
}
`;

/** Serves the generated entry, and refuses at its line every import the server's compile refuses. */
function agentEntryPlugin(root: string, entries: readonly string[]): BundlePlugin {
  const entryPath = join(root, ENTRY);
  return {
    name: 'eigenpal-agents',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') return { path: entryPath };
        const importer = projectPath(root, args.importer);
        if (
          !importer ||
          importer === ENTRY ||
          importer.split('/').includes('node_modules') ||
          isProjectFileImport(importer)
        )
          return undefined;
        if (args.kind !== 'import-statement')
          return refuse('import() and require() cannot load code here');
        if (/^(\.|@eigenpal\/automations$|zod$)/.test(args.path)) return undefined;
        return refuse(`${args.path} cannot be imported here`);
      });
      build.onLoad({ filter: /\.eigenpal-agents\.js$/ }, (args) =>
        args.path === entryPath
          ? { contents: entrySource(entries), loader: 'js', resolveDir: root }
          : undefined
      );
      // Only .ts, .js and .json files are code or data; any other file is its text, byte for byte as on the server.
      build.onLoad({ filter: /.*/ }, (args) => {
        const file = projectPath(root, args.path);
        if (
          !file ||
          (args.with.type !== 'text' && (args.with.type || /\.(ts|js|json)$/.test(file))) ||
          file.split('/').includes('node_modules')
        )
          return undefined;
        return {
          contents: `export default ${JSON.stringify(readFileSync(args.path, 'utf8'))};`,
          loader: 'js',
        };
      });
    },
  };
}

const refuse = (what: string) => ({
  errors: [
    {
      text: `${what}: ${SANDBOX}`,
    },
  ],
});

/** An imported project file, or every file of the skill folder a SKILL.md stands for, as captured source. */
function readProjectFile(root: string, path: string): Record<string, CapturedSourceFile> {
  const dir = posix.dirname(path);
  const paths =
    isSkillEntry(path) && dir !== '.'
      ? skillFolderLocalFiles(join(root, dir), { symlinks: 'throw' }).map((f) => `${dir}/${f}`)
      : [path];
  return Object.fromEntries(
    paths.map((file) => [
      file,
      { encoding: 'base64', content: readFileSync(join(root, file)).toString('base64') },
    ])
  );
}

/** `file` as a project-relative path with forward slashes, or undefined when it is outside the project. */
function projectPath(root: string, file: string | undefined): string | undefined {
  if (!file) return undefined;
  const path = relative(root, resolve(root, file)).split(sep).join('/');
  return path && !path.startsWith('../') ? path : undefined;
}

/** The first frame of a source-mapped stack that is in the author's own code. */
export function authorFrame(
  root: string,
  stack: string
): Omit<BuildDiagnostic, 'message'> | undefined {
  for (const [, at, line, column] of stack.matchAll(/^ +at (?:.*\()?(.+):(\d+):(\d+)\)?$/gm)) {
    const file = projectPath(root, at!.startsWith('file://') ? fileURLToPath(at!) : at);
    // The SDK's own frames are in node_modules, or name a file the project does not have.
    if (!file || file.split('/').includes('node_modules') || !existsSync(join(root, file)))
      continue;
    return { file, line: Number(line), column: Number(column) };
  }
  return undefined;
}
