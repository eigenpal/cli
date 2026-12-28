/**
 * Canonical S3/R2 path grammar.
 *
 * Prefer direct calls with the full canonical template. This is the primary
 * API shape: one typed path builder, one readable path string, no helper name
 * to keep in sync with the storage layout.
 *
 *   rootS3Path('automations/:automationId/runs/:runId/output.json', {
 *     tenantId,
 *     automationId,
 *     runId,
 *   });
 *
 * Use `.at()` only when one local scope needs multiple children under the same
 * long prefix:
 *
 *   const runPath = rootS3Path.at('automations/:automationId/runs/:runId', {
 *     tenantId,
 *     automationId,
 *     runId,
 *   });
 *   runPath('output.json');
 *   runPath('output/:stepName/:fileArtifactName', {
 *     stepName: 'extract',
 *     fileArtifactName: s3FileArtifactName(fileId, filename),
 *   });
 *
 * Use `.tenant()` for package-local builders that always know the tenant from
 * context, e.g. an app auth wrapper:
 *
 *   const appS3Path = rootS3Path.tenant(auth.tenantId);
 *   appS3Path('automations/:automationId/runs/:runId/output.json', { automationId, runId });
 *
 * Do not recreate a helper-per-path API on top of this file. Avoid wrappers
 * like `executionPath(execution)('output.json')` when a direct full-template
 * call is clear enough.
 *
 * Every literal segment below is a canonical storage segment. Keys starting
 * with `$` are validated dynamic path parameters.
 */

const PATH_LEAF = null;
const PATH_REST = '*';

export const S3_PATH_GRAMMAR = {
  'summary-reports': {
    $reportId: {
      'runtime.json': PATH_LEAF,
      'runtime-state.json': PATH_LEAF,
      'conversation-state.json': PATH_LEAF,
      'analysis-master.json': PATH_LEAF,
      'compact-document.json': PATH_LEAF,
      'report-revisions': { $revisionId: PATH_LEAF },
    },
  },
  // Reusable uploads consumed by executions or verification.
  files: { $fileId: PATH_LEAF },
  // Verification snapshots are independent of the source upload or run.
  verification: {
    $taskId: {
      files: { $fileId: PATH_LEAF },
    },
  },
  'file-uploads': {
    $uploadId: { chunks: { $chunkIndex: PATH_LEAF } },
  },
  // Legacy/source-agent layout. Runtime artifacts are copied to
  // `automations/<automationId>/...`, but old agents, sessions, source files,
  // and migration fallbacks still read this tree.
  agents: {
    $agentSlug: {
      agent: {
        'AGENT.md': PATH_LEAF,
        'input-schema.json': PATH_LEAF,
        'output-schema.json': PATH_LEAF,
        'mistakes.md': PATH_LEAF,
        'requirements.txt': PATH_LEAF,
        'package.json': PATH_LEAF,
        'bun.lock': PATH_LEAF,
        skills: PATH_REST,
        knowledge: PATH_REST,
        rules: PATH_REST,
        env: PATH_REST,
        templates: PATH_REST,
      },
      dataset: {
        $exampleName: {
          input: PATH_REST,
          expected: PATH_REST,
          'input.json': PATH_LEAF,
          'expected.json': PATH_LEAF,
          'metadata.json': PATH_LEAF,
        },
      },
      executions: {
        $executionId: {
          input: PATH_REST,
          output: PATH_REST,
          expected: PATH_REST,
          evaluations: {
            $evaluatorId: PATH_REST,
          },
          'input.json': PATH_LEAF,
          'input-files.json': PATH_LEAF,
          'input-schema.json': PATH_LEAF,
          'output.json': PATH_LEAF,
          'expected.json': PATH_LEAF,
          'metadata.json': PATH_LEAF,
          'issues.md': PATH_LEAF,
          'trace.jsonl': PATH_LEAF,
          'human-review-continuations': {
            $taskId: PATH_LEAF,
          },
        },
      },
      sessions: {
        $sessionId: {
          '.keep': PATH_LEAF,
          'messages.jsonl': PATH_LEAF,
          uploads: PATH_REST,
          '.pi-sessions': PATH_REST,
        },
      },
      evaluators: {
        $evaluatorId: PATH_REST,
      },
      versions: {
        $versionTag: PATH_REST,
      },
    },
  },
  // Canonical public runtime layout for workflows and agents.
  automations: {
    $automationId: {
      // What a workflow release replaced in this installation, kept for rollback
      // (see packages/app/src/lib/promotion/snapshots.ts).
      'promotion-replaced': {
        $applyId: {
          'replaced.json': PATH_LEAF,
          files: { $sha256: PATH_LEAF },
        },
      },
      dataset: {
        examples: {
          $exampleName: {
            input: {
              $fieldName: {
                $fileId: {
                  $filename: PATH_LEAF,
                },
              },
            },
            expected: {
              $fileId: {
                $filename: PATH_LEAF,
              },
            },
            'input.json': PATH_LEAF,
            'expected.json': PATH_LEAF,
            'metadata.json': PATH_LEAF,
          },
        },
        reviews: {
          $reviewId: {
            items: {
              $itemId: {
                expected: {
                  $fileId: {
                    $filename: PATH_LEAF,
                  },
                },
              },
            },
          },
        },
      },
      runs: {
        $runId: {
          input: {
            $fieldName: {
              $fileArtifactName: PATH_LEAF,
            },
          },
          output: {
            $stepName: {
              $fileArtifactName: PATH_LEAF,
            },
          },
          expected: PATH_REST,
          evaluations: {
            $evaluatorId: PATH_REST,
          },
          'input.json': PATH_LEAF,
          // What an agent's evaluation run is graded against, kept when it starts; never listed or given to the agent.
          'evaluation-expected.json': PATH_LEAF,
          'input-files.json': PATH_LEAF,
          'input-schema.json': PATH_LEAF,
          'output.json': PATH_LEAF,
          'expected.json': PATH_LEAF,
          'metadata.json': PATH_LEAF,
          'issues.md': PATH_LEAF,
          'trace.jsonl': PATH_LEAF,
          'events.jsonl': PATH_LEAF,
          'usage.json': PATH_LEAF,
          'human-review-continuations': {
            $taskId: PATH_LEAF,
          },
          // What one worker stored of an agent run while it had it, by the lease it had. The names above it are
          // written only from the attempt the run's row names (`result_attempt`), so a worker that lost the run
          // and still uploads something replaces nothing. Removed once the run has ended.
          attempts: {
            $attemptId: {
              output: PATH_REST,
              'output.json': PATH_LEAF,
              'issues.md': PATH_LEAF,
              'trace.jsonl': PATH_LEAF,
            },
          },
          // Large span attributes (an LLM call's full prompt and answer) of the run's trace, one object per
          // attribute: the span row keeps a preview and `eigenpal.payloads` (span-payloads.ts). Deleted with
          // the run's prefix; written once per span.
          'span-payloads': {
            $spanId: { $payloadName: PATH_LEAF },
          },
          'step-artifacts': {
            $stepArtifactId: {
              'lineage.json': PATH_LEAF,
              'parsed-document.json': PATH_LEAF,
              // PDF an office input was converted to; parse word boxes are
              // measured on this exact file so the layout preview lines up.
              'rendered.pdf': PATH_LEAF,
            },
          },
        },
      },
    },
  },
  // Legacy workflow file rows. Kept only for historical compatibility and
  // old routes while `0006_automation_storage_backfill` moves runtime data to
  // the automation-owned tree.
  workflows: {
    $workflowId: {
      runs: {
        $runId: {
          input: {
            $fileId: PATH_LEAF,
          },
          output: {
            $stepName: {
              $fileId: PATH_LEAF,
            },
          },
        },
      },
      evals: {
        $exampleId: {
          input: {
            $fileId: PATH_LEAF,
          },
          expected: {
            $fileId: PATH_LEAF,
          },
        },
      },
    },
  },
  // Workspace document templates. Every revision key is immutable; the
  // templates DB row points at the current revision for legacy consumers.
  templates: {
    $templateId: {
      revisions: {
        $revisionId: {
          $filename: PATH_LEAF,
        },
      },
    },
  },
  // Compiled code bundles and TypeScript source of workflow versions, stored
  // once per tenant by SHA-256 of the content (packages/types/src/workflow/
  // code-artifacts.ts). Versions and run snapshots carry only the hash; the
  // `workflow_artifacts` table records each object. Content-addressed keys are
  // never overwritten with different bytes.
  'workflow-artifacts': {
    $sha256: PATH_LEAF,
  },
  // Git LFS objects of the organization's repositories (dataset files), stored once per tenant by the
  // SHA-256 of their bytes, which is the LFS object id. `lfs_objects` records which repository may read
  // which object. Content-addressed keys are never overwritten with different bytes.
  // `incoming/<repository key>/<sha256>` is where a direct (signed URL) upload lands first: only the
  // repository that asked for the upload can write there, so its bytes prove it holds the file before
  // the object is copied to its shared key. Swept by the app (`sweepLfsUploads`).
  'lfs-objects': {
    $sha256: PATH_LEAF,
    incoming: {
      $repositoryKey: { $sha256: PATH_LEAF },
    },
  },
  // Per project. `sources/<commit>`: the source snapshot of a build that holds agents (the
  // publication commit's tree as tar.gz), which an agent run's sandbox unpacks instead of cloning
  // Git; every installation. What an installation without EigenPal Git (self-hosted, its projects on
  // their route's Git host) keeps besides: each server build's stored result by its publication
  // commit (`builds/<commit>`: the manifest and compiled files, written once, read on activation and
  // in pull request checks), and the 1.0 cutover's converted history as a Git bundle, read by the
  // adoption that pushes it to the project's branch (`migration.bundle`). `one-shape.json`: which converted build
  // each stored build of the project has (the 1.1 migration's prepare writes it, its switch reads it). `resources/<commit>`: the
  // shared resources (folders with a knowledge.ts, rule.ts, skill.ts or template.ts, anywhere) a build compiled, by its publication
  // commit, which Studio's shared resources pages read; every installation. `resource-files/<commit>/<sha256>`:
  // the bytes of a File template that build captured, one object per file, kept apart from that JSON so a
  // template of up to 5 MB is read only by the run that fills it.
  projects: {
    $projectId: {
      builds: { $commit: PATH_LEAF },
      sources: { $commit: PATH_LEAF },
      resources: { $commit: PATH_LEAF },
      'resource-files': { $commit: { $sha256: PATH_LEAF } },
      'migration.bundle': PATH_LEAF,
      'one-shape.json': PATH_LEAF,
    },
  },
  // Process Discovery recordings, sources and upload staging. `recording.json` is the validated portable
  // index (absent for plain video or audio uploads until the worker derives
  // one); `media/` holds every file it references, one object per file, plus
  // `source.<ext>` for plain uploads. Keys are immutable once written.
  'process-discovery': {
    // Staging for resumable chunked uploads; deleted on complete, abort or
    // expiry. One object per part.
    uploads: {
      $uploadId: {
        parts: { $partNumber: PATH_LEAF },
      },
    },
    // Processes. The segment keeps their old name, `sessions`, on purpose:
    // deployments (the EU demo among them) hold real recordings under it, and
    // renaming it would need a copy of every stored object for no user benefit.
    sessions: {
      $processId: {
        recordings: {
          $recordingId: {
            'recording.json': PATH_LEAF,
            media: PATH_REST,
          },
        },
        // Dataset examples found in a recording: the full frame each input
        // was cropped from (`frame-<n>.png`) and the crop (`input-<n>.png`).
        // A crop is rewritten when someone adjusts it; frames are immutable.
        examples: {
          $exampleId: {
            $filename: PATH_LEAF,
          },
        },
        // Non-recording sources (documents, images): the uploaded file as
        // `source.<ext>` plus, for images browsers cannot show, `preview.jpg`.
        // Immutable; extracted text and descriptions live in the database.
        sources: {
          $sourceId: { $filename: PATH_LEAF },
        },
      },
    },
    // Synced EigenPal Capture recordings (captures), private to their owner. One bundle per
    // revision: the portable v2 ZIP with STORED entries, as uploaded. Either one object
    // (`bundle.zip`, direct S3 multipart) or fixed-size part objects (`parts/<n>`,
    // proxied transport) whose concatenation is the bundle. Never unpacked; media are
    // served by range. A revision prefix is deleted whole when superseded or expired.
    captures: {
      $captureId: {
        revisions: {
          // 'r1', 'r2', ...
          $captureRevision: {
            'bundle.zip': PATH_LEAF,
            parts: { $partNumber: PATH_LEAF },
            // Contact sheet written by ingest.
            'thumbnails.jpg': PATH_LEAF,
          },
        },
        // Files added after recording (edit list `location.kind = 'capture'`).
        attachments: { $attachmentId: { $filename: PATH_LEAF } },
      },
    },
  },
  // Org-level tools (/tools). Batch anonymizer: private to the batch owner; the
  // whole batch prefix is deleted on expiry or delete (deleteStoragePrefix).
  // `original` is the upload as received; each revision ('r1', 'r2', ...)
  // holds one analysis, which contains the original values and must never be
  // served except to the owner's review. Keys never contain filenames.
  tools: {
    anonymizer: {
      batches: {
        $anonymizerBatchId: {
          documents: {
            $anonymizerDocumentId: {
              original: PATH_LEAF,
              revisions: {
                $anonymizerRevision: {
                  // One worker's analysis, by the lease it had; the row's `result_attempt` names the one
                  // that counts. `analysis.json` above it is from before attempts had their own.
                  attempts: { $attemptId: { 'analysis.json': PATH_LEAF } },
                  'analysis.json': PATH_LEAF,
                  // Optional render cache, only if profiling needs it.
                  rendered: PATH_LEAF,
                },
              },
            },
          },
        },
      },
    },
    // Playground: one prefix per run, private to its owner and deleted whole
    // on expiry or delete (deleteStoragePrefix). Keys never contain filenames.
    playground: {
      runs: {
        $playgroundRunId: {
          original: PATH_LEAF,
          // One worker's results, by the lease it had; the row's `result_attempt` names the ones that
          // count. The same names above it are from before attempts had their own.
          attempts: {
            $attemptId: {
              // The PDF an Office file was converted to, so the layout boxes line up.
              'rendered.pdf': PATH_LEAF,
              'parsed.json': PATH_LEAF,
              'extraction.json': PATH_LEAF,
            },
          },
          'rendered.pdf': PATH_LEAF,
          'parsed.json': PATH_LEAF,
          'extraction.json': PATH_LEAF,
        },
      },
    },
  },
  shared: {
    skills: PATH_REST,
    rules: PATH_REST,
    templates: PATH_REST,
    knowledge: PATH_REST,
  },
  // Tenant-scoped platform metadata (parse cache, preflight scratch, etc.). The blob
  // migration ledger is bucket-root, see BLOB_MIGRATIONS_LEDGER_PREFIX.
  _meta: {
    // When this installation last checked the promotion repository (lib/promotion/pull-health.ts).
    'promotion-pull.json': PATH_LEAF,
    'parse-cache': {
      $parseCacheDigest: PATH_LEAF,
      // ai.parse v2 results (worker/processors/ai/parser/parse-v2-cache.ts).
      v2: {
        $parseV2CacheDigest: PATH_LEAF,
      },
    },
    // Scratch object the on-prem preflight writes, reads back and deletes
    // (packages/worker/src/preflight). Only ever exists for a second.
    preflight: {
      $preflightRunId: PATH_LEAF,
    },
  },
} as const;

type PathLeaf = typeof PATH_LEAF;
type PathRest = typeof PATH_REST;
type PathNode = PathLeaf | PathRest | { readonly [segment: string]: PathNode };
type PathObject = Exclude<PathNode, PathLeaf | PathRest>;
type StringKey<T> = Extract<keyof T, string>;
type DynamicKey<T> = Extract<StringKey<T>, `$${string}`>;
type DynamicChild<T> = DynamicKey<T> extends never ? never : T[DynamicKey<T>];
type DynamicSegment = string & Record<never, never>;
type TemplateSegment<Key extends string> = Key extends `$${infer Name}` ? `:${Name}` : Key;
type StripTrailingSlash<Template extends string> = Template extends `${infer Inner}/`
  ? Inner
  : Template;

export type S3PathGrammar = typeof S3_PATH_GRAMMAR;

type S3PathTemplates<Node extends PathNode = S3PathGrammar> = Node extends PathLeaf
  ? never
  : Node extends PathRest
    ? ':path'
    : {
        [Key in StringKey<Node>]: Extract<Node[Key], PathNode> extends infer Child
          ? Child extends PathLeaf
            ? TemplateSegment<Key>
            : Child extends PathRest
              ? TemplateSegment<Key> | `${TemplateSegment<Key>}/:path`
              : Child extends PathNode
                ? TemplateSegment<Key> | `${TemplateSegment<Key>}/${S3PathTemplates<Child>}`
                : never
          : never;
      }[StringKey<Node>];

type PlaceholderName<Part extends string> = Part extends `:${infer Name}` ? Name : never;
type TemplatePlaceholders<Template extends string> = Template extends `${infer Head}/${infer Tail}`
  ? PlaceholderName<Head> | TemplatePlaceholders<Tail>
  : PlaceholderName<Template>;
type TemplatePart<Part extends string> = Part extends `:${string}` ? DynamicSegment : Part;
type TemplateParts<Template extends string> = Template extends `${infer Head}/${infer Tail}`
  ? [TemplatePart<Head>, ...TemplateParts<Tail>]
  : [TemplatePart<Template>];

type S3PathTemplateInputFor<Node extends PathNode> =
  S3PathTemplates<Node> | `${S3PathTemplates<Node>}/`;
type S3PathTemplateNodeFor<
  Node extends PathNode,
  Template extends S3PathTemplateInputFor<Node>,
> = S3PathNodeAfter<Node, TemplateParts<StripTrailingSlash<Template>>>;

export type S3PathTemplate = S3PathTemplates<S3PathGrammar>;
export type S3PathTemplateInput = S3PathTemplateInputFor<S3PathGrammar>;
export type S3PathTemplateParams<Template extends string> = {
  [Key in TemplatePlaceholders<StripTrailingSlash<Template>>]: string;
};
export type RootS3PathParams<Template extends S3PathTemplateInput> =
  S3PathTemplateParams<Template> & {
    tenantId: string;
  };
export type S3PathParams<Template extends S3PathTemplateInput> = S3PathTemplateParams<Template> & {
  tenantId?: string;
};
export type S3PathTemplateNode<Template extends S3PathTemplateInput> = S3PathNodeAfter<
  S3PathGrammar,
  TemplateParts<StripTrailingSlash<Template>>
>;

export type S3PathNodeAfter<
  Node extends PathNode,
  Parts extends readonly unknown[],
> = Parts extends readonly []
  ? Node
  : Node extends PathLeaf
    ? never
    : Node extends PathRest
      ? PathRest
      : Parts extends readonly [infer Head, ...infer Tail]
        ? StripTrailingSlash<Extract<Head, string>> extends infer NormalizedHead
          ? NormalizedHead extends StringKey<Node>
            ? S3PathNodeAfter<Extract<Node[NormalizedHead], PathNode>, Tail>
            : DynamicChild<Node> extends infer Child
              ? Child extends PathNode
                ? S3PathNodeAfter<Child, Tail>
                : never
              : never
          : never
        : never;

type TenantParams<TenantBound extends boolean> = TenantBound extends true
  ? { tenantId?: string }
  : { tenantId: string };
type S3PathBuilderParams<
  Template extends string,
  TenantBound extends boolean,
> = S3PathTemplateParams<Template> & TenantParams<TenantBound>;
type RequiredKeys<T> = {
  [Key in keyof T]-?: Record<string, never> extends Pick<T, Key> ? never : Key;
}[keyof T];
type S3PathBuilderArgs<Template extends string, TenantBound extends boolean> =
  RequiredKeys<S3PathBuilderParams<Template, TenantBound>> extends never
    ? [params?: S3PathBuilderParams<Template, TenantBound>]
    : [params: S3PathBuilderParams<Template, TenantBound>];

export interface S3PathBuilder<
  Node extends PathNode = S3PathGrammar,
  TenantBound extends boolean = false,
> {
  <Template extends S3PathTemplateInputFor<Node>>(
    template: Template,
    ...args: S3PathBuilderArgs<Template, TenantBound>
  ): string;
  at<Template extends S3PathTemplateInputFor<Node>>(
    template: Template,
    ...args: S3PathBuilderArgs<Template, TenantBound>
  ): S3PathBuilder<S3PathTemplateNodeFor<Node, Template>, true>;
  tenant(tenantId: string): S3PathBuilder<Node, true>;
  readonly segments: readonly string[];
}

export type RootS3PathBuilder = S3PathBuilder<S3PathGrammar, false>;
export type TenantS3PathBuilder<Node extends PathNode = S3PathGrammar> = S3PathBuilder<Node, true>;

const SEGMENT_RX = /^[A-Za-z0-9_.-]+$/;
const SAFE_FILENAME_RX = /[^A-Za-z0-9_.-]+/g;
const TENANT_PREFIX_RX = /^tenants\/[A-Za-z0-9_.-]+\//;
/**
 * `.` and `..` match SEGMENT_RX (the dot is in its character class), so the
 * charset alone is not a traversal defence. Keys are joined with `/`, and a
 * consumer that path-normalizes before it range-checks (the local filesystem
 * adapter did exactly that) resolves those segments and walks out of the
 * `tenants/<tenantId>/` prefix, which makes it a cross-tenant read or write.
 * Reject the two relative segments here, at the one place every builder and
 * `matchS3Path` funnel through, rather than at each call site.
 */
const RELATIVE_SEGMENTS = new Set(['.', '..']);

function assertSegment(name: string, value: string): string {
  if (!value || !SEGMENT_RX.test(value) || RELATIVE_SEGMENTS.has(value)) {
    throw new Error(`Invalid S3 path segment for ${name}: ${JSON.stringify(value)}`);
  }
  return value;
}

export function assertS3PathSegment(name: string, value: string): string {
  return assertSegment(name, value);
}

export function s3PathFilename(value: string): string {
  const base = value.split(/[\\/]/).filter(Boolean).at(-1) ?? 'file';
  const safe = base.replace(SAFE_FILENAME_RX, '_').replace(/^_+|_+$/g, '');
  // A file genuinely named `..` (or `.`) sanitizes to itself, which
  // `assertSegment` now refuses. Fall back rather than throw: this is an
  // upload the caller should be able to store, not an attack to surface.
  const named = !safe || RELATIVE_SEGMENTS.has(safe) ? 'file' : safe;
  return assertSegment('filename', named);
}

export function s3FileArtifactName(fileId: string, filename: string): string {
  return `${assertSegment('fileId', fileId)}-${s3PathFilename(filename)}`;
}

/**
 * A new URL-safe id for what a step stores: the scope-aware `stepExecutionId`
 * (`executionId:stepName:scopeHash`) and, after a newline no step id holds, a part of its own. A try
 * that was given up, or a worker that lost the run, may still be uploading when the next one stores the same
 * step's artifacts: each writes its own objects, and the step's row names the ones that count.
 * Unpadded base64url — S3 segments reject `:`.
 */
export function newStepArtifactId(stepExecutionId: string): string {
  const trimmed = stepExecutionId.trim();
  if (!trimmed) {
    throw new Error('stepExecutionId is required to build a step artifact id');
  }
  return Buffer.from(`${trimmed}\n${crypto.randomUUID()}`, 'utf8').toString('base64url');
}

/** The step an artifact id was made for. Ids from before each write had its own are the step's id alone. */
export function stepExecutionIdOfArtifact(stepArtifactId: string): string {
  return Buffer.from(stepArtifactId, 'base64url').toString('utf8').split('\n')[0]!;
}

/** New keys for one write of an extract step's sidecars ({@link newStepArtifactId}). */
export function extractSidecarS3Suffixes(input: {
  automationId: string;
  runId: string;
  stepExecutionId: string;
}): { lineageArtifactKey: string; parsedDocumentArtifactKey: string } {
  const stepArtifactId = newStepArtifactId(input.stepExecutionId);
  const params = {
    automationId: input.automationId,
    runId: input.runId,
    stepArtifactId,
  };
  return {
    lineageArtifactKey: buildS3PathSuffix(
      'automations/:automationId/runs/:runId/step-artifacts/:stepArtifactId/lineage.json',
      params
    ),
    parsedDocumentArtifactKey: buildS3PathSuffix(
      'automations/:automationId/runs/:runId/step-artifacts/:stepArtifactId/parsed-document.json',
      params
    ),
  };
}

/**
 * A new run-scoped key for the PDF a parse step rendered an office input to
 * (Word, PowerPoint, ...). Same step-artifact scope as the extract sidecars,
 * so run prefix deletion removes it.
 */
export function renderedPdfS3Suffix(input: {
  automationId: string;
  runId: string;
  stepExecutionId: string;
}): string {
  return buildS3PathSuffix(
    'automations/:automationId/runs/:runId/step-artifacts/:stepArtifactId/rendered.pdf',
    {
      automationId: input.automationId,
      runId: input.runId,
      stepArtifactId: newStepArtifactId(input.stepExecutionId),
    }
  );
}

const PARSE_CACHE_DIGEST_RX = /^[a-f0-9]{64}$/;

/** Tenant-scoped suffix for ai.parse content cache JSON (`_meta/parse-cache/<digest>.json`). */
export function buildParseCacheS3Suffix(digest: string): string {
  const safe = assertSegment('digest', digest);
  if (!PARSE_CACHE_DIGEST_RX.test(safe)) {
    throw new Error('parse cache digest must be a 64-char lowercase hex SHA-256');
  }
  return buildS3PathSuffix('_meta/parse-cache/:parseCacheDigest', {
    parseCacheDigest: `${safe}.json`,
  });
}

/** Tenant-scoped suffix for ai.parse v2 cache JSON (`_meta/parse-cache/v2/<digest>.json`). */
export function buildParseV2CacheS3Suffix(digest: string): string {
  const safe = assertSegment('digest', digest);
  if (!PARSE_CACHE_DIGEST_RX.test(safe)) {
    throw new Error('parse v2 cache digest must be a 64-char lowercase hex SHA-256');
  }
  return buildS3PathSuffix('_meta/parse-cache/v2/:parseV2CacheDigest', {
    parseV2CacheDigest: `${safe}.json`,
  });
}

// Bucket-wide infrastructure metadata lives outside the tenant grammar.
// Terraform reads the same keys to scope the OCR coordinator's permissions.
export { default as BUCKET_METADATA_KEYS } from './bucket-keys.json' with { type: 'json' };

/**
 * Bucket-root prefix of the blob migration ledger (`_meta/blob-migrations/<id>.json`).
 * It is per environment, not per tenant, so it is not part of the tenant grammar.
 */
export const BLOB_MIGRATIONS_LEDGER_PREFIX = '_meta/blob-migrations/';

/**
 * Root storage prefix owned by one tenant (`tenants/<tenantId>/`). Throws on an
 * id that is empty or could introduce a path separator or relative segment.
 */
export function tenantS3Prefix(tenantId: string): string {
  return `tenants/${assertSegment('tenantId', tenantId)}/`;
}

const EPHEMERAL_DOWNLOADS_ROOT = 'tmp/ephemeral-downloads';

/**
 * Bucket-root prefix (with trailing slash) of one tenant's materialized
 * download objects (run-artifact and dataset-export ZIPs). The one place
 * customer bytes live outside `tenants/<id>/`, so organization deletion sweeps
 * it separately. The tenant segment is sanitized, not validated: generated ids
 * (`<prefix>_<nanoid>`) pass through unchanged, so the mapping is injective on
 * real ids.
 */
export function ephemeralDownloadPrefix(tenantId: string): string {
  const safeTenant = tenantId.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80) || 'tenant';
  return `${EPHEMERAL_DOWNLOADS_ROOT}/${safeTenant}/`;
}

/** Bucket-root key of one fresh materialized download object for a tenant. */
export function ephemeralDownloadObjectKey(tenantId: string, filename: string): string {
  const safe = filename.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) || 'download.bin';
  return `${ephemeralDownloadPrefix(tenantId)}${globalThis.crypto.randomUUID()}-${safe}`;
}

// Artifact names are `${fileId}-${filename}` where fileId is `file_<nanoid(21)>`
// (see `generateId` + `ID_PREFIXES.FILE` + `s3FileArtifactName`). The nanoid
// alphabet is alphanumeric. The parser also accepts `_` and `-` in historical
// suffixes, so the leading `file_…-` segment remains a fixed 5 + 21 + 1 shape we
// can strip unambiguously without knowing where the filename's own dashes fall.
const FILE_ID_ARTIFACT_RX = /^(file_[A-Za-z0-9_-]{21})-/;
const FILE_ARTIFACT_PREFIX_RX = /^file_[A-Za-z0-9_-]{21}-/;

/**
 * Parse the leading generated file id from an artifact name or scoped `$file`
 * path (`file_<21>-<filename>`). Returns null when the last segment is not
 * that shape — never treat a client-supplied string as a file id without this.
 */
export function fileIdFromArtifactName(nameOrPath: string): string | null {
  const base = nameOrPath.split('/').filter(Boolean).at(-1) ?? nameOrPath;
  const match = FILE_ID_ARTIFACT_RX.exec(base);
  return match?.[1] ?? null;
}

/**
 * Reverse of {@link s3FileArtifactName} for display: take an artifact name
 * (`file_<id>-<filename>`) or a scoped `$file` path
 * (`input/<field>/<artifactName>`) and return just the human-facing filename.
 * Degrades to the last path segment when the input does not carry a fileId
 * prefix, so it is always safe to call.
 *
 * Display-only and best-effort: never use the result as a lookup key. A user
 * file literally named `file_<21 url-safe chars>-<rest>` would have its prefix
 * stripped too, which is why callers keep the raw artifact name for downloads.
 */
export function filenameFromArtifactName(nameOrPath: string): string {
  const base = nameOrPath.split('/').filter(Boolean).at(-1) ?? nameOrPath;
  let filename = base;
  // Historical reruns could wrap an already-prefixed artifact name. Unwrap
  // every generated layer so old files recover their original display name.
  for (let depth = 0; depth < 10; depth++) {
    const unwrapped = filename.replace(FILE_ARTIFACT_PREFIX_RX, '');
    if (!unwrapped || unwrapped === filename) break;
    filename = unwrapped;
  }
  return filename || base;
}

function getDynamicEntry(node: PathObject): readonly [string, PathNode] | undefined {
  const key = Object.keys(node).find((candidate) => candidate.startsWith('$'));
  return key ? [key, node[key]] : undefined;
}

function normalizeTemplatePart(
  part: string,
  isLast: boolean
): { segment: string; trailingSlash: boolean } {
  const trailingSlash = part.endsWith('/');
  if (!trailingSlash) return { segment: part, trailingSlash: false };
  if (!isLast) {
    throw new Error(
      `S3 path segment can only have a trailing slash at the end: ${JSON.stringify(part)}`
    );
  }
  return { segment: part.slice(0, -1), trailingSlash: true };
}

function normalizeTemplateParts(parts: readonly string[]): {
  segments: string[];
  trailingSlash: boolean;
} {
  let trailingSlash = false;
  const segments = parts.map((part, index) => {
    const normalized = normalizeTemplatePart(part, index === parts.length - 1);
    trailingSlash = normalized.trailingSlash;
    return normalized.segment;
  });
  return { segments, trailingSlash };
}

function walkGrammar(node: PathNode, parts: readonly string[]): PathNode {
  let current = node;
  const { segments, trailingSlash } = normalizeTemplateParts(parts);

  for (const part of segments) {
    if (current === PATH_LEAF) {
      throw new Error(`S3 path cannot be extended past leaf segment: ${JSON.stringify(part)}`);
    }

    if (current === PATH_REST) {
      assertSegment('path', part);
      continue;
    }

    if (part in current) {
      current = current[part];
      continue;
    }

    const dynamicEntry = getDynamicEntry(current);
    if (!dynamicEntry) {
      throw new Error(`Invalid S3 path segment: ${JSON.stringify(part)}`);
    }

    assertSegment(dynamicEntry[0].slice(1), part);
    current = dynamicEntry[1];
  }

  if (trailingSlash && current === PATH_LEAF) {
    throw new Error(`S3 path leaf cannot have a trailing slash: ${JSON.stringify(parts.at(-1))}`);
  }

  return current;
}

function normalizeTemplate<Template extends string>(
  template: Template
): StripTrailingSlash<Template> {
  return (
    template.endsWith('/') ? template.slice(0, -1) : template
  ) as StripTrailingSlash<Template>;
}

function renderTemplate<Template extends string>(
  template: Template,
  params: S3PathTemplateParams<Template>
): string[] {
  return normalizeTemplate(template)
    .split('/')
    .flatMap((part) => {
      if (!part.startsWith(':')) {
        return [part];
      }

      const name = part.slice(1) as TemplatePlaceholders<StripTrailingSlash<Template>>;
      const value = params[name];
      if (typeof value !== 'string') {
        throw new Error(`Missing S3 path parameter: ${part}`);
      }

      if (name === 'path') {
        return value.split('/').map((segment) => assertSegment('path', segment));
      }

      return [assertSegment(String(name), value)];
    });
}

export function buildS3Path<Template extends S3PathTemplateInput>(
  tenantId: string,
  template: Template,
  params: S3PathTemplateParams<Template>
): string {
  const tenant = assertSegment('tenantId', tenantId);
  const parts = renderTemplate(template, params);
  const node = walkGrammar(S3_PATH_GRAMMAR, parts);
  if (template.endsWith('/') && node === PATH_LEAF) {
    throw new Error(`S3 path leaf cannot have a trailing slash: ${JSON.stringify(template)}`);
  }
  const path = ['tenants', tenant, ...parts].join('/');
  return template.endsWith('/') ? `${path}/` : path;
}

/**
 * Build a canonical key without the `tenants/<tenantId>/` prefix. Use this
 * only at tenant-scoped storage boundaries, where `TenantScopedStorage` adds
 * the prefix. Prefer `rootS3Path` for raw bucket operations.
 */
export function buildS3PathSuffix<Template extends S3PathTemplateInput>(
  template: Template,
  params: S3PathTemplateParams<Template>
): string {
  const parts = renderTemplate(template, params);
  const node = walkGrammar(S3_PATH_GRAMMAR, parts);
  if (template.endsWith('/') && node === PATH_LEAF) {
    throw new Error(`S3 path leaf cannot have a trailing slash: ${JSON.stringify(template)}`);
  }
  const path = parts.join('/');
  return template.endsWith('/') ? `${path}/` : path;
}

/** Strip the leading `tenants/<tenantId>/` prefix; pass-through if absent. */
export function stripTenantPrefix(key: string): string {
  return key.replace(TENANT_PREFIX_RX, '');
}

/**
 * Match a suffix-only or tenant-prefixed key against one grammar template.
 * Returns the dynamic params when it matches, otherwise null.
 */
export function matchS3Path<Template extends S3PathTemplateInput>(
  template: Template,
  key: string
): S3PathTemplateParams<Template> | null {
  const keyParts = stripTenantPrefix(key).split('/');
  const templateParts = normalizeTemplate(template).split('/');
  const params: Record<string, string> = {};
  let keyIndex = 0;

  for (let templateIndex = 0; templateIndex < templateParts.length; templateIndex += 1) {
    const templatePart = templateParts[templateIndex];
    if (!templatePart.startsWith(':')) {
      if (keyParts[keyIndex] !== templatePart) return null;
      keyIndex += 1;
      continue;
    }

    const name = templatePart.slice(1);
    if (name === 'path') {
      if (templateIndex !== templateParts.length - 1) return null;
      const rest = keyParts.slice(keyIndex);
      if (rest.length === 0) return null;
      try {
        params.path = rest.map((segment) => assertSegment('path', segment)).join('/');
        walkGrammar(S3_PATH_GRAMMAR, keyParts);
      } catch {
        return null;
      }
      return params as S3PathTemplateParams<Template>;
    }

    const value = keyParts[keyIndex];
    if (value == null) return null;
    try {
      params[name] = assertSegment(name, value);
    } catch {
      return null;
    }
    keyIndex += 1;
  }

  if (keyIndex !== keyParts.length) return null;
  try {
    walkGrammar(S3_PATH_GRAMMAR, keyParts);
  } catch {
    return null;
  }
  return params as S3PathTemplateParams<Template>;
}

function createBuilder<Node extends PathNode>(
  grammarNode: Node,
  prefixSegments: readonly string[],
  boundTenantId?: string
): S3PathBuilder<Node, boolean> {
  const resolveTenantId = (params?: { tenantId?: string }) => {
    const tenantId = params?.tenantId ?? boundTenantId;
    if (!tenantId) {
      throw new Error('Missing tenantId for S3 path');
    }

    return assertSegment('tenantId', tenantId);
  };

  const build = <Template extends S3PathTemplateInputFor<Node>>(
    template: Template,
    params?: S3PathTemplateParams<Template> & { tenantId?: string }
  ) => {
    const tenant = resolveTenantId(params);
    const parts = renderTemplate(template, (params ?? {}) as S3PathTemplateParams<Template>);
    const node = walkGrammar(grammarNode, parts);
    if (template.endsWith('/') && node === PATH_LEAF) {
      throw new Error(`S3 path leaf cannot have a trailing slash: ${JSON.stringify(template)}`);
    }
    const path = ['tenants', tenant, ...prefixSegments, ...parts].join('/');
    return template.endsWith('/') ? `${path}/` : path;
  };

  const builder = build as S3PathBuilder<Node, boolean>;

  builder.at = (<Template extends S3PathTemplateInputFor<Node>>(
    template: Template,
    params?: S3PathTemplateParams<Template> & { tenantId?: string }
  ) => {
    const tenant = resolveTenantId(params);
    const parts = renderTemplate(template, (params ?? {}) as S3PathTemplateParams<Template>);
    const nextNode = walkGrammar(grammarNode, parts);
    if (template.endsWith('/') && nextNode === PATH_LEAF) {
      throw new Error(`S3 path leaf cannot have a trailing slash: ${JSON.stringify(template)}`);
    }
    return createBuilder(nextNode, [...prefixSegments, ...parts], tenant) as S3PathBuilder<
      S3PathTemplateNodeFor<Node, Template>,
      true
    >;
  }) as S3PathBuilder<Node, boolean>['at'];

  builder.tenant = (tenantId: string) =>
    createBuilder(
      grammarNode,
      prefixSegments,
      assertSegment('tenantId', tenantId)
    ) as S3PathBuilder<Node, true>;

  Object.defineProperty(builder, 'segments', {
    enumerable: true,
    value: Object.freeze([...prefixSegments]),
  });

  return builder;
}

export const rootS3Path = createBuilder(S3_PATH_GRAMMAR, []) as RootS3PathBuilder;

/**
 * Bucket key of one workflow code artifact (`tenants/<tenantId>/workflow-artifacts/<sha256>`).
 * The hash comes from a stored definition, so it is checked to be a lowercase
 * hex SHA-256 here rather than trusted as a path segment.
 */
export function workflowArtifactS3Path(tenantId: string, sha256: string): string {
  if (!PARSE_CACHE_DIGEST_RX.test(sha256)) {
    throw new Error('workflow artifact hash must be a 64-char lowercase hex SHA-256');
  }
  return rootS3Path('workflow-artifacts/:sha256', { tenantId, sha256 });
}

/** Bucket key of one Git LFS object (`tenants/<tenantId>/lfs-objects/<sha256>`). */
export function lfsObjectS3Path(tenantId: string, oid: string): string {
  if (!PARSE_CACHE_DIGEST_RX.test(oid)) {
    throw new Error('an LFS object id must be a 64-char lowercase hex SHA-256');
  }
  return rootS3Path('lfs-objects/:sha256', { tenantId, sha256: oid });
}

const COMMIT_RX = /^[a-f0-9]{40}$/;

function anonymizerRevisionSegment(revision: number): string {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error('an anonymizer document revision must be a positive integer');
  }
  return `r${revision}`;
}

/**
 * Tenant-relative prefix (trailing slash) of one anonymizer batch, for
 * `deleteStoragePrefix` through `createTenantStorage(storage, tenantId)`.
 */
export function anonymizerBatchS3Prefix(batchId: string): string {
  return buildS3PathSuffix('tools/anonymizer/batches/:anonymizerBatchId/', {
    anonymizerBatchId: batchId,
  });
}

/** Tenant-relative prefix (trailing slash) of one document: its original and every revision. */
export function anonymizerDocumentS3Prefix(batchId: string, documentId: string): string {
  return buildS3PathSuffix(
    'tools/anonymizer/batches/:anonymizerBatchId/documents/:anonymizerDocumentId/',
    { anonymizerBatchId: batchId, anonymizerDocumentId: documentId }
  );
}

/** Tenant-relative prefix (trailing slash) of one playground run, for `deleteStoragePrefix`. */
export function playgroundRunS3Prefix(runId: string): string {
  return buildS3PathSuffix('tools/playground/runs/:playgroundRunId/', { playgroundRunId: runId });
}

/** Tenant-relative key of a playground run's uploaded file. */
export function playgroundOriginalS3Path(runId: string): string {
  return buildS3PathSuffix('tools/playground/runs/:playgroundRunId/original', {
    playgroundRunId: runId,
  });
}

/** `attempt`: the run's `result_attempt`; null on a run from before attempts had their own keys. */
function playgroundResultS3Path(
  runId: string,
  attempt: string | null,
  file: 'rendered.pdf' | 'parsed.json' | 'extraction.json'
): string {
  return attempt === null
    ? buildS3PathSuffix(`tools/playground/runs/:playgroundRunId/${file}`, {
        playgroundRunId: runId,
      })
    : buildS3PathSuffix(`tools/playground/runs/:playgroundRunId/attempts/:attemptId/${file}`, {
        playgroundRunId: runId,
        attemptId: attempt,
      });
}

/** Tenant-relative key of the PDF an Office upload was converted to while parsing. */
export function playgroundRenderedS3Path(runId: string, attempt: string | null): string {
  return playgroundResultS3Path(runId, attempt, 'rendered.pdf');
}

/** Tenant-relative key of a playground run's parse result (`PlaygroundParsedFile`). */
export function playgroundParsedS3Path(runId: string, attempt: string | null): string {
  return playgroundResultS3Path(runId, attempt, 'parsed.json');
}

/** Tenant-relative key of a playground run's extraction result (`PlaygroundExtractionFile`). */
export function playgroundExtractionS3Path(runId: string, attempt: string | null): string {
  return playgroundResultS3Path(runId, attempt, 'extraction.json');
}

/** Tenant-relative key of a document's uploaded original. */
export function anonymizerOriginalS3Path(batchId: string, documentId: string): string {
  return buildS3PathSuffix(
    'tools/anonymizer/batches/:anonymizerBatchId/documents/:anonymizerDocumentId/original',
    { anonymizerBatchId: batchId, anonymizerDocumentId: documentId }
  );
}

/** Tenant-relative prefix (trailing slash) of one document revision; delete it when superseded. */
export function anonymizerRevisionS3Prefix(
  batchId: string,
  documentId: string,
  revision: number
): string {
  return buildS3PathSuffix(
    'tools/anonymizer/batches/:anonymizerBatchId/documents/:anonymizerDocumentId/revisions/:anonymizerRevision/',
    {
      anonymizerBatchId: batchId,
      anonymizerDocumentId: documentId,
      anonymizerRevision: anonymizerRevisionSegment(revision),
    }
  );
}

/**
 * Tenant-relative key of one revision's `analysis.json` (`AnonymizerAnalysisFile`). `attempt`: the document's
 * `result_attempt`; null on a document from before attempts had their own keys.
 */
export function anonymizerAnalysisS3Path(
  batchId: string,
  documentId: string,
  revision: number,
  attempt: string | null
): string {
  const params = {
    anonymizerBatchId: batchId,
    anonymizerDocumentId: documentId,
    anonymizerRevision: anonymizerRevisionSegment(revision),
  };
  return attempt === null
    ? buildS3PathSuffix(
        'tools/anonymizer/batches/:anonymizerBatchId/documents/:anonymizerDocumentId/revisions/:anonymizerRevision/analysis.json',
        params
      )
    : buildS3PathSuffix(
        'tools/anonymizer/batches/:anonymizerBatchId/documents/:anonymizerDocumentId/revisions/:anonymizerRevision/attempts/:attemptId/analysis.json',
        { ...params, attemptId: attempt }
      );
}

/** Tenant-relative key of one revision's optional render cache. */
export function anonymizerRenderedS3Path(
  batchId: string,
  documentId: string,
  revision: number
): string {
  return buildS3PathSuffix(
    'tools/anonymizer/batches/:anonymizerBatchId/documents/:anonymizerDocumentId/revisions/:anonymizerRevision/rendered',
    {
      anonymizerBatchId: batchId,
      anonymizerDocumentId: documentId,
      anonymizerRevision: anonymizerRevisionSegment(revision),
    }
  );
}

/** Revision number of a revision prefix or key under a document, or null. */
export function anonymizerRevisionFromS3Path(key: string): number | null {
  const match = /\/revisions\/r(\d+)(\/|$)/.exec(key);
  return match ? Number(match[1]) : null;
}

/**
 * Bucket key of a server build's stored result on an installation without EigenPal Git
 * (`tenants/<tenantId>/projects/<projectId>/builds/<publication commit>`).
 */
export function projectBuildS3Path(tenantId: string, projectId: string, commit: string): string {
  if (!COMMIT_RX.test(commit)) throw new Error('a publication commit must be a 40-char hex SHA-1');
  return rootS3Path('projects/:projectId/builds/:commit', { tenantId, projectId, commit });
}

/**
 * Bucket key of a build's source snapshot for agent runs
 * (`tenants/<tenantId>/projects/<projectId>/sources/<commit>`, the commit's tree as tar.gz).
 */
export function projectSourceS3Path(tenantId: string, projectId: string, commit: string): string {
  if (!COMMIT_RX.test(commit)) throw new Error('a source commit must be a 40-char hex SHA-1');
  return rootS3Path('projects/:projectId/sources/:commit', { tenantId, projectId, commit });
}

/**
 * Bucket key of the shared resources a build compiled
 * (`tenants/<tenantId>/projects/<projectId>/resources/<publication commit>`, JSON).
 */
export function projectResourcesS3Path(
  tenantId: string,
  projectId: string,
  commit: string
): string {
  if (!COMMIT_RX.test(commit)) throw new Error('a publication commit must be a 40-char hex SHA-1');
  return rootS3Path('projects/:projectId/resources/:commit', { tenantId, projectId, commit });
}

/**
 * Bucket key of one file a build's shared resources hold apart from their JSON (a File template's bytes)
 * (`tenants/<tenantId>/projects/<projectId>/resource-files/<publication commit>/<sha256>`).
 */
export function projectResourceFileS3Path(
  tenantId: string,
  projectId: string,
  commit: string,
  sha256: string
): string {
  if (!COMMIT_RX.test(commit)) throw new Error('a publication commit must be a 40-char hex SHA-1');
  if (!PARSE_CACHE_DIGEST_RX.test(sha256))
    throw new Error('a resource file digest must be a 64-char lowercase hex SHA-256');
  return rootS3Path('projects/:projectId/resource-files/:commit/:sha256', {
    tenantId,
    projectId,
    commit,
    sha256,
  });
}

/** Bucket key of the 1.0 cutover's history bundle of a project (installations without EigenPal Git). */
export function projectMigrationBundleS3Path(tenantId: string, projectId: string): string {
  return rootS3Path('projects/:projectId/migration.bundle', { tenantId, projectId });
}

/** Bucket key of the 1.1 migration's record of a project: each stored build's converted copy. */
export function projectOneShapeS3Path(tenantId: string, projectId: string): string {
  return rootS3Path('projects/:projectId/one-shape.json', { tenantId, projectId });
}

/**
 * Where one repository's direct upload of an LFS object lands before verify copies it to
 * `lfsObjectS3Path` (`tenants/<tenantId>/lfs-objects/incoming/<repository key>/<sha256>`). The
 * repository key is the SHA-256 of the repository path, so any path fits one segment.
 */
export function lfsIncomingS3Path(tenantId: string, repositoryKey: string, oid: string): string {
  if (!PARSE_CACHE_DIGEST_RX.test(oid) || !PARSE_CACHE_DIGEST_RX.test(repositoryKey)) {
    throw new Error('an LFS object id and repository key must be 64-char lowercase hex SHA-256');
  }
  return rootS3Path('lfs-objects/incoming/:repositoryKey/:sha256', {
    tenantId,
    repositoryKey,
    sha256: oid,
  });
}

/** Longest single segment a dataset example file path may carry (S3 caps whole keys at 1024 bytes). */
const DATASET_FILE_SEGMENT_MAX_LENGTH = 255;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;

/**
 * Validate the relative path of a dataset example file (the part after
 * `examples/<name>/input/` or `.../expected/`) and return it joined with `/`.
 *
 * These paths are user-named: `$file` refs in `input.json`/`expected.json`
 * point at them and they round-trip through dataset ZIPs and Git promotion,
 * so they keep the author's spelling (spaces, accents, parentheses) instead
 * of the strict `SEGMENT_RX` charset the rest of the grammar uses. Dataset
 * import has always stored them that way. Only what can escape the folder or
 * corrupt a key is refused: empty, `.` and `..` segments, backslashes and
 * control characters (NUL included).
 */
export function datasetExampleFilePath(path: string | readonly string[]): string {
  const segments = typeof path === 'string' ? path.split('/') : [...path];
  if (segments.length === 0) {
    throw new Error('Invalid dataset file path: path is empty');
  }
  for (const segment of segments) {
    if (
      !segment ||
      RELATIVE_SEGMENTS.has(segment) ||
      segment.includes('/') ||
      segment.includes('\\') ||
      CONTROL_CHAR_RX.test(segment) ||
      segment.length > DATASET_FILE_SEGMENT_MAX_LENGTH
    ) {
      throw new Error(`Invalid dataset file path segment: ${JSON.stringify(segment)}`);
    }
  }
  return segments.join('/');
}

/**
 * Full storage key of one dataset example file: the grammar-built example
 * prefix plus a `datasetExampleFilePath`-checked relative path. Use this
 * rather than appending a path to the example prefix by hand.
 */
export function datasetExampleFileS3Path(args: {
  tenantId: string;
  automationId: string;
  exampleName: string;
  role: 'input' | 'expected';
  path: string | readonly string[];
}): string {
  return `${datasetExampleFolderS3Path(args)}${datasetExampleFilePath(args.path)}`;
}

/** Storage prefix (with trailing slash) of an example's `input/` or `expected/` folder. */
export function datasetExampleFolderS3Path(args: {
  tenantId: string;
  automationId: string;
  exampleName: string;
  role: 'input' | 'expected';
}): string {
  const prefix = rootS3Path('automations/:automationId/dataset/examples/:exampleName', {
    tenantId: args.tenantId,
    automationId: args.automationId,
    exampleName: args.exampleName,
  });
  return `${prefix}/${args.role}/`;
}
