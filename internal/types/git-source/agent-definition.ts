import { z } from 'zod';
import { ExactDiffConfigSchema } from '../eval/exact-diff-config';
import { AgentPackageManifestSchema } from './manifests';
import { INSTRUCTIONS_MAX_CHARS } from './project-files';
import { AgentResourcesSchema } from './resources';

// No defaults or transforms: captured evaluator metadata must remain byte-for-byte data.
const compiledExactOptions = z
  .strictObject({
    rules: z
      .record(
        z.string(),
        z.strictObject({
          ignore: z.literal(true).optional(),
          order: z.enum(['ordered', 'unordered']).optional(),
          items: z.enum(['at_least', 'at_most', 'exactly']).optional(),
          matchBy: z.union([z.string(), z.array(z.string())]).optional(),
          allowExtraFields: z.boolean().optional(),
          numericTolerance: z.number().finite().nonnegative().optional(),
        })
      )
      .optional(),
    paths: z.array(z.string()).optional(),
    unorderedPaths: z.array(z.string()).optional(),
    numericTolerance: z.number().finite().nonnegative().optional(),
    allowExtraFields: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const result = ExactDiffConfigSchema.safeParse(value);
    if (!result.success)
      for (const issue of result.error.issues)
        ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  });

const evaluatorName = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
  .refine((name) => !['constructor', 'prototype', '__proto__'].includes(name));
/**
 * The compiled evaluator plan of any automation kind (an agent's `evaluation`, a workflow manifest's
 * `evaluation`): evaluator kinds and declarative options, never a callback.
 */
export const CompiledEvaluationSchema = z
  .strictObject({
    evaluators: z
      .record(
        evaluatorName,
        z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('custom') }),
          z.strictObject({
            kind: z.literal('exact_diff'),
            options: compiledExactOptions.optional(),
          }),
          z.strictObject({
            kind: z.literal('llm_judge'),
            prompt: z
              .string()
              .min(10)
              .max(128 * 1024),
            model: z.string().min(1).optional(),
            /** Output fields only this judge grades: expected.json may leave them out. */
            judgedOnly: z.array(z.string().min(1).max(256)).max(64).optional(),
            /** `false`: the judge sees only what its `select` returns, not the run's input too. */
            input: z.literal(false).optional(),
          }),
        ])
      )
      .refine(
        (values) => Object.keys(values).length > 0 && Object.keys(values).length <= 32,
        'Define between 1 and 32 evaluators'
      ),
    pass: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('callback') }),
      z.strictObject({
        kind: z.literal('weighted'),
        weights: z.record(evaluatorName, z.number().finite().nonnegative()),
        threshold: z.number().finite().min(0).max(1),
      }),
    ]),
  })
  .superRefine((evaluation, ctx) => {
    if (evaluation.pass.kind === 'weighted') {
      const entries = Object.entries(evaluation.pass.weights);
      if (
        !entries.length ||
        !Number.isFinite(entries.reduce((total, [, weight]) => total + weight, 0)) ||
        entries.reduce((total, [, weight]) => total + weight, 0) <= 0
      )
        ctx.addIssue({
          code: 'custom',
          path: ['pass', 'weights'],
          message: 'Weights must have a finite positive total',
        });
      if (entries.some(([name]) => !Object.hasOwn(evaluation.evaluators, name)))
        ctx.addIssue({
          code: 'custom',
          path: ['pass', 'weights'],
          message: 'Weight references an undefined evaluator',
        });
    }
  });
export type CompiledEvaluation = z.infer<typeof CompiledEvaluationSchema>;
/**
 * A stored evaluator type (`exact-diff`, `schema-valid`, ...) as the API and exports spell it: snake_case,
 * the rule for every value a caller reads.
 */
export const apiEvaluatorType = (type: string): string => type.replace(/-/g, '_');
/** An evaluator kind of a compiled plan (`exact_diff`, ...). */
export type CompiledEvaluatorKind = CompiledEvaluation['evaluators'][string]['kind'];
/**
 * The evaluator type the stored evaluation shape and the eval result rows use (`exact-diff`, ...) for a
 * compiled plan's kind. The plan is the 1.0 spelling; the rows keep theirs, and the API answers in snake_case.
 */
export function evaluatorTypeOfKind(
  kind: CompiledEvaluatorKind
): 'exact-diff' | 'llm-judge' | 'custom-script' {
  return kind === 'custom' ? 'custom-script' : kind === 'exact_diff' ? 'exact-diff' : 'llm-judge';
}
/** The agent name of {@link CompiledEvaluationSchema}. */
export const CompiledAgentEvaluationSchema = CompiledEvaluationSchema;
export type CompiledAgentEvaluation = CompiledEvaluation;

/** Data only. Validation must not insert defaults into a captured definition. */
export const CompiledAgentDataSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('agent'),
    /** The SDK version that built it (the project's `@eigenpal/automations`), as a workflow definition holds it. */
    sdkVersion: z.string().min(1),
    manifest: AgentPackageManifestSchema,
    instructions: z
      .string()
      .min(1)
      .max(INSTRUCTIONS_MAX_CHARS)
      .refine((v) => v.trim().length > 0)
      .optional(),
    resources: AgentResourcesSchema.optional(),
    evaluation: CompiledAgentEvaluationSchema.optional(),
    tools: z
      .record(
        z
          .string()
          .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
          .refine(
            (name) =>
              ![
                '__proto__',
                'constructor',
                'prototype',
                'finish',
                'read',
                'write',
                'edit',
                'bash',
                'grep',
                'find',
                'ls',
                'request_human_review',
                'report_step_progress',
                'web_search',
                'fetch_url',
                'write_workflow_output_json',
                'write_workflow_output_file',
              ].includes(name)
          ),
        z.strictObject({
          description: z.string().min(1),
          inputSchema: z.record(z.string(), z.unknown()),
          outputSchema: z.record(z.string(), z.unknown()),
        })
      )
      .refine((v) => Object.keys(v).length <= 21)
      .optional(),
    executable: z
      .strictObject({
        code: z.string().max(2 * 1024 * 1024),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .optional(),
    inputSchema: z.record(z.string(), z.unknown()).optional(),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (definition) =>
      !Object.values(definition.resources ?? {}).some((resource) => resource.kind === 'skill') ||
      definition.manifest.filesystem === true,
    'Skills require .withFilesystem()'
  );
export type CompiledAgentData = z.infer<typeof CompiledAgentDataSchema>;

/**
 * What is wrong with an agent that has nothing to follow, or null. Every run of such an agent fails before its
 * first model call. An agent with `.withFilesystem()` may leave instructions out: it runs from its input, files
 * and skills. `entry` is its `agent.ts`, as the reader knows it.
 */
export function agentInstructionsProblem(
  definition: Pick<CompiledAgentData, 'instructions'> & {
    manifest: Pick<CompiledAgentData['manifest'], 'filesystem' | 'instructions'>;
  },
  entry: string
): string | null {
  if (definition.manifest.filesystem) return null;
  if ((definition.manifest.instructions ?? definition.instructions)?.trim()) return null;
  return `The agent in ${entry} has no instructions, so every run of it fails. Write what it should do in \`instructions\` of createAgent, or in ${entry.replace(/agent\.ts$/, 'AGENT.md')}.`;
}

/**
 * A compiled agent: its definition and the hash of the source it came from.
 * Nothing about the platform that compiled it (its Bun, SDK or Zod versions):
 * a build's `agent.json` is this snapshot, and the build digest covers it, so
 * one project folder must compile to the same bytes on every environment
 * running the same compiler. When the platform changes what an agent compiles
 * to, the compiled bytes (the definition and its executable code) change, and
 * with them the digest.
 */
export const CompiledAgentSnapshotSchema = z.strictObject({
  definition: CompiledAgentDataSchema,
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  /**
   * Written by compilers before project compiler 1.2.0 and still read from
   * stored lockfiles and published builds. Never written now: the bundle's
   * hash and the platform's versions were provenance nothing read, and they
   * made one project's digest differ between platform releases.
   */
  bundleSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  toolchain: z
    .strictObject({
      sdkVersion: z.string().min(1),
      zodVersion: z.string().min(1),
      bunVersion: z.string().min(1),
    })
    .optional(),
});
export type CompiledAgentSnapshot = z.infer<typeof CompiledAgentSnapshotSchema>;
