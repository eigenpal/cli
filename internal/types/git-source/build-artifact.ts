import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DOCUMENT_KINDS } from '../modules';
import { stableJson } from '../util/stable-json';
import { findCodeBundleIssues } from '../workflow/code-bundles';
import { SdkWorkflowManifestSchema } from '../workflow/sdk-definition';
import { CompiledAgentSnapshotSchema, type CompiledAgentSnapshot } from './agent-definition';
import { AUTOMATION_KIND_NAMES } from './automation-kinds';
import { definitionOfEntry, queueOfEntry } from './discovery';
import { SOURCE_PACKAGE_SEGMENT_PATTERN } from './grammar';
import { VerificationQueueDefinitionSchema } from './verification-queue';

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const relativePath = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !path.includes('\\') &&
      !path.includes('\0') &&
      path.split('/').every((p) => p !== '' && p !== '.' && p !== '..'),
    'Artifact paths must be relative and cannot traverse directories'
  );

/**
 * Shared contract for CI builds and repository builds. No environment credentials or activation state.
 *
 * Format 4 (EigenPal 1.1): a workflow is `project/workflows/<name>/manifest.json` (what `describe()`
 * gives) and every workflow runs the one project bundle named by `bundle` (`project/project.js`). An agent is
 * `agents/<name>/agent.json`. An automation is its name alone, without a `target`. Format 2
 * (`workflows/<name>/definition.json`, the compiled YAML-shaped definition) is still read, for builds made
 * before 1.0.0. A format 3 build (SDK 1.0) is rewritten as format 4 by the migration that came with 1.1.
 */
export const BuildArtifactManifestSchema = z
  .strictObject({
    format: z.union([z.literal(2), z.literal(4)]),
    /** Format 4: the project bundle every workflow of the build runs. */
    bundle: z
      .strictObject({
        file: relativePath,
        sha256,
        /** The SDK version the bundle was built with. */
        sdkVersion: z.string().min(1),
      })
      .optional(),
    compiler: z.strictObject({
      /**
       * Who compiled: the CLI (a CLI deploy, versioned with the platform)
       * or a server build (`@eigenpal/project-compiler`, with its own version).
       */
      name: z.enum(['@eigenpal/cli', '@eigenpal/project-compiler']),
      version: z.string().min(1),
      runtimeProtocol: z.literal(1),
    }),
    source: z.strictObject({
      commit: z
        .string()
        .regex(/^[a-f0-9]{40,64}$/)
        .nullable(),
    }),
    automations: z.array(
      z.strictObject({
        name: z.string().min(1),
        kind: z.enum(AUTOMATION_KIND_NAMES),
        /** A parser or an extractor: what it is to people. It runs as a workflow. Only in format 4. */
        documentKind: z.enum(DOCUMENT_KINDS).optional(),
        /** Only in format 2: the name after its kind, `workflows.<name>`. Nothing reads it. */
        target: z.string().min(1).optional(),
        path: relativePath,
        file: relativePath,
        sha256,
      })
    ),
    /**
     * The project's verification queues, whole: they are settings, not code. Absent when the project has
     * none, so a build without queues keeps the manifest and digest it always had.
     */
    queues: z.array(VerificationQueueDefinitionSchema).min(1).optional(),
  })
  .superRefine((manifest, ctx) => {
    const names = new Set<string>();
    const files = new Set<string>();
    manifest.automations.forEach((entry, index) => {
      const expectedFile =
        entry.kind === 'agent'
          ? `agents/${entry.name}/agent.json`
          : manifest.format === 2
            ? `workflows/${entry.name}/definition.json`
            : `project/workflows/${entry.name}/manifest.json`;
      // The entry file decides the identity (`sales/scoring/workflow.ts` is `scoring`).
      const source = definitionOfEntry(entry.path);
      if (
        (manifest.format === 4) !== (entry.target === undefined) ||
        entry.file !== expectedFile ||
        source?.kind !== entry.kind ||
        source.name !== entry.name ||
        source.documentKind !== entry.documentKind ||
        (entry.documentKind !== undefined && manifest.format !== 4) ||
        !SOURCE_PACKAGE_SEGMENT_PATTERN.test(entry.name)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['automations', index],
          message: 'Artifact identity does not match its source and file paths',
        });
      }
      if (names.has(entry.name) || files.has(entry.file)) {
        ctx.addIssue({
          code: 'custom',
          path: ['automations', index],
          message: 'Duplicate artifact automation',
        });
      }
      names.add(entry.name);
      files.add(entry.file);
    });
    manifest.queues?.forEach((queue, index) => {
      if (manifest.format !== 4 || queueOfEntry(queue.path)?.name !== queue.name)
        ctx.addIssue({
          code: 'custom',
          path: ['queues', index],
          message: 'Queue identity does not match its source path',
        });
      if (names.has(queue.name))
        ctx.addIssue({
          code: 'custom',
          path: ['queues', index],
          message: 'Duplicate queue name',
        });
      names.add(queue.name);
    });
    const hasWorkflows = manifest.automations.some((entry) => entry.kind === 'workflow');
    if (manifest.format !== 2 && hasWorkflows && !manifest.bundle)
      ctx.addIssue({
        code: 'custom',
        path: ['bundle'],
        message: 'A build with workflows names its bundle',
      });
    if (manifest.format === 2 && manifest.bundle)
      ctx.addIssue({
        code: 'custom',
        path: ['bundle'],
        message: 'A format 2 build has no project bundle',
      });
  });
export type BuildArtifactManifest = z.infer<typeof BuildArtifactManifestSchema>;

/** The bytes a build stores for a JSON artifact (see {@link stableJson}). */
export const canonicalArtifactJson = stableJson;
/**
 * A workflow's source fingerprint (`sourceSha256` of a build's automation): sha256 over the
 * project-relative path and bytes of every project file it reaches, in the order given. The compiler
 * computes it at build time; the app recomputes it from an older build's stored source when that build
 * has none (the 1.0 migration's), so the two must never differ.
 */
export function workflowSourceFingerprint(
  files: Iterable<{ path: string; bytes: Uint8Array }>
): string {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(`${file.path}\0`);
    hash.update(file.bytes);
    hash.update('\0');
  }
  return hash.digest('hex');
}

export const artifactSha256 = (content: string) =>
  createHash('sha256').update(content).digest('hex');

/**
 * What a build stores as an agent's `agent.json`: the compiled definition and
 * its source hash, whatever else the compiler reported. A server that compiled
 * the agent for a CLI deploy may run another platform release and still
 * send provenance fields; they never reach the digested bytes.
 */
export function agentArtifact(snapshot: CompiledAgentSnapshot): CompiledAgentSnapshot {
  return { definition: snapshot.definition, sourceSha256: snapshot.sourceSha256 };
}

/**
 * The digest of a build: what `project_builds.digest` holds, a pull request
 * check records and promotion compares (`EigenPal-Digest: v1:<digest>`). It
 * covers the compiled files only: the sorted `<automation name>:<sha256>`
 * lines, and from format 3 the project bundle that holds the workflows'
 * code (its manifests do not), and the verification queues when there are any. Not the compiler's name or version, the SDK
 * version, the commit (`source.commit`) or the machine: the same compiled
 * files have the same digest whoever built them. All of those stay in the
 * manifest, which the publication commit stores.
 */
export function buildDigest(manifest: BuildArtifactManifest): string {
  const lines = manifest.automations.map((entry) => `${entry.name}:${entry.sha256}`);
  // `*` is in no automation name, so the bundle's line cannot pass for one.
  if (manifest.bundle) lines.push(`*bundle:${manifest.bundle.sha256}`);
  if (manifest.queues?.length)
    lines.push(
      `*queues:${artifactSha256(
        canonicalArtifactJson([...manifest.queues].sort((a, b) => (a.name < b.name ? -1 : 1)))
      )}`
    );
  return artifactSha256(lines.sort().join('\n'));
}

/** Verify the exact bytes to promote. This checks integrity, not publisher authorization. */
export function verifyBuildArtifact(
  raw: unknown,
  files: Readonly<Record<string, string>>
): BuildArtifactManifest {
  const manifest = BuildArtifactManifestSchema.parse(raw);
  if (Object.keys(files).length !== manifest.automations.length + (manifest.bundle ? 1 : 0))
    throw new Error('Unexpected or missing artifact files');
  if (manifest.bundle) {
    const code = files[manifest.bundle.file];
    if (typeof code !== 'string' || artifactSha256(code) !== manifest.bundle.sha256)
      throw new Error(`Artifact hash mismatch: ${manifest.bundle.file}`);
  }
  for (const entry of manifest.automations) {
    const content = files[entry.file];
    if (typeof content !== 'string' || artifactSha256(content) !== entry.sha256)
      throw new Error(`Artifact hash mismatch: ${entry.file}`);
    const definition = JSON.parse(content);
    if (entry.kind === 'agent') {
      const snapshot = CompiledAgentSnapshotSchema.parse(definition);
      const executable = snapshot.definition.executable;
      if (executable && artifactSha256(executable.code) !== executable.sha256)
        throw new Error(`Invalid agent executable: ${entry.file}`);
      continue;
    }
    if (manifest.format !== 2) {
      // An SDK workflow's manifest (`describe()`): its name is its folder's name.
      const parsed = SdkWorkflowManifestSchema.safeParse(definition);
      if (!parsed.success) throw new Error(`Invalid workflow manifest: ${entry.file}`);
      if (parsed.data.name !== entry.name) throw new Error(`Workflow name mismatch: ${entry.file}`);
      if (parsed.data.documentKind !== entry.documentKind)
        throw new Error(`Document kind mismatch: ${entry.file}`);
      continue;
    }
    if (definition.name !== entry.name) throw new Error(`Workflow name mismatch: ${entry.file}`);
    const [issue] = findCodeBundleIssues(definition, artifactSha256);
    if (issue) throw new Error(`Invalid workflow bundle in ${entry.file}: ${issue.message}`);
  }
  return manifest;
}
