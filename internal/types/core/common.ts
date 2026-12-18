import { customAlphabet } from 'nanoid';
import { z } from 'zod';

/**
 * Standard ID prefixes for all entities
 */
export const ID_PREFIXES = {
  WORKFLOW: 'wf',
  WORKFLOW_VERSION: 'wfv',
  WORKFLOW_HISTORY: 'wfh',
  JOB: 'job',
  EXECUTION: 'exec',
  STEP_EXECUTION: 'step',
  FILE: 'file',
  TEMPLATE: 'tmpl',
  TEMPLATE_REVISION: 'tmpr',
  USER: 'user',
  /** User row of a non-human service account (never signs in). */
  SERVICE_ACCOUNT: 'svc',
  /** `eigenpal dev` session connecting a working tree to Studio. */
  DEV_SESSION: 'dev',
  TENANT: 'org',
  TENANT_INVITE: 'inv',
  /** Row in the durable per-user organization-creation ledger. */
  ORGANIZATION_CREATION: 'orgc',
  API_KEY: 'eig',
  PROCESSOR: 'proc',
  AI_PROVIDER: 'aip',
  // Auth
  ACCOUNT: 'acct',
  SESSION: 'sess',
  VERIFICATION: 'vrf',
  // Datasets & Evaluations
  DATASET: 'ds',
  DATASET_EXAMPLE: 'dex',
  DATASET_REVIEW_REQUEST: 'dsr',
  DATASET_REVIEW_ITEM: 'dsri',
  DATASET_REVIEW_EVENT: 'dsre',
  EXPERIMENT: 'exp',
  EXPERIMENT_RUN: 'exr',
  EXPERIMENT_EVALUATION: 'evl',
  EVAL_EXAMPLE: 'evx',
  EVAL_RESULT: 'evr',
  EVAL_BATCH: 'evb',
  RUN_REVIEW: 'rev',
  RUN_REVIEW_CORRECTION: 'rvc',
  HUMAN_REVIEW_TASK: 'hrt',
  VERIFICATION_QUEUE: 'vq',
  VERIFICATION_QUEUE_GRANT: 'vqg',
  VERIFICATION_OUTBOX: 'vob',
  HUMAN_REVIEW_FIELD_DECISION: 'hrd',
  HUMAN_REVIEW_FIELD_MUTATION: 'hrm',
  // Table view (legacy — eval examples used to live in workflow_table_rows)
  TABLE_ROW: 'row',
  // Folders
  FOLDER: 'fldr',
  // Access control (workflow / folder grants and access groups)
  ACCESS_GRANT: 'agr',
  ACCESS_GROUP: 'grp',
  // Agent workflows
  AGENT_WORKFLOW: 'awf',
  AGENT_EXECUTION: 'aex',
  AGENT_EXAMPLE: 'aeg',
  AGENT_VERSION: 'avr',
  AGENT_TRAINING_SESSION: 'ats',
  AGENT_EXPERIMENT: 'aexp',
  // Email triggers
  AGENT_EMAIL_ALIAS: 'aea',
  AGENT_EMAIL_INVOCATION: 'aei',
  // Projects: Git repositories of workflows and agents (`prj_…`)
  PROJECT: 'prj',
  PROJECT_BUILD: 'pbd',
  PROJECT_RELEASE: 'prl',
  PROJECT_BRANCH: 'pbr',
  PROJECT_PULL_REQUEST_CHECK: 'pchk',
  // Automation trigger projection (runtime gate)
  AUTOMATION_TRIGGER: 'atr',
  // External file-source resolver instance config (single-tenant)
  FILE_SOURCE_CONFIG: 'fsc',
  // Storage-direct reusable file upload sessions (`fup_…`)
  FILE_UPLOAD: 'fup',
  // Environment variables (`env_…`)
  ENV_VAR: 'env',
  // Outbound email servers (`ems_…`)
  EMAIL_SERVER: 'ems',
  // Outbound webhooks
  WEBHOOK_ENDPOINT: 'whep',
  WEBHOOK_EVENT: 'whev',
  WEBHOOK_DELIVERY: 'whdl',
  WEBHOOK_ATTEMPT: 'what',
  // Git provider connections and the webhooks EigenPal set up on repositories
  GIT_PROVIDER_CONNECTION: 'gitp',
  GIT_REPOSITORY_WEBHOOK: 'grw',
  // Promotion routes and the Git tokens entered for them in the app
  PROMOTION_ROUTE: 'prte',
  PROMOTION_CREDENTIAL: 'pcrd',
  // Inbound workflow webhook deliveries
  WORKFLOW_WEBHOOK_DELIVERY: 'whd',
  // Billing — prepaid paid-allowance grants (OpenParser top-ups)
  PAID_ALLOWANCE_GRANT: 'pag',
  PAID_ALLOWANCE_ADJUSTMENT: 'paa',
  // OpenParser API — tenant-scoped saved extraction pipelines (`oppl_…`)
  OCR_EXTRACTION_PIPELINE: 'oppl',
  // OpenParser API — public OCR job / batch parent / child IDs (`opj_…`)
  OCR_JOB: 'opj',
  // Process Discovery (sessions, recordings, jobs, map versions, messages,
  // observations) and EigenPal Capture sign-in codes
  PROCESS_DISCOVERY_PROCESS: 'pds',
  PROCESS_DISCOVERY_RECORDING: 'pdr',
  PROCESS_DISCOVERY_JOB: 'pdj',
  PROCESS_DISCOVERY_MAP_VERSION: 'pdv',
  PROCESS_DISCOVERY_MESSAGE: 'pdm',
  PROCESS_DISCOVERY_OBSERVATION: 'pdo',
  PROCESS_DISCOVERY_UPLOAD: 'pdu',
  // Dataset examples found in a recording
  PROCESS_DISCOVERY_EXAMPLE: 'pdx',
  PROCESS_DISCOVERY_SOURCE: 'pdsrc',
  PROCESS_DISCOVERY_CAPTURE: 'pdc',
  PROCESS_DISCOVERY_MODEL_CALL: 'pdmc',
  PROCESS_DISCOVERY_STORAGE_PURGE: 'pdpg',
  PROCESS_DISCOVERY_VOICE_CALL: 'pdvc',
  CAPTURE_AUTH_CODE: 'cpc',
  CAPTURE_DEVICE: 'cps',
  // Tools: batch anonymizer batches and documents, and tool model calls (usage)
  ANONYMIZER_BATCH: 'anb',
  ANONYMIZER_DOCUMENT: 'and',
  TOOL_MODEL_CALL: 'tmc',
  // Tools: playground runs
  PLAYGROUND_RUN: 'plr',
  // Token prefixes (not IDs, but follow the same registry)
  SANDBOX_WS_TOKEN: 'sws',
} as const;

export type IdPrefix = (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES];

const generateRandomId = customAlphabet(
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  21
);

/**
 * Generate a unique ID with optional prefix.
 * Uses a 21-character alphanumeric nanoid, keeping the optional prefix
 * separator as the ID's only non-alphanumeric character.
 *
 * @example
 * generateId() // "V1StGXR8QZ5jdHi6B7myT"
 * generateId('wf') // "wf_V1StGXR8QZ5jdHi6B7myT"
 * generateId(ID_PREFIXES.WORKFLOW) // "wf_V1StGXR8QZ5jdHi6B7myT"
 */
export function generateId(prefix?: string): string {
  const id = generateRandomId();
  return prefix ? `${prefix}_${id}` : id;
}

// Public parsers remain backward-compatible with IDs generated using nanoid's
// historical default alphabet, which also included underscores.
const NANOID_SUFFIX_PATTERN = '[A-Za-z0-9_-]{21}';

export const TemplateIdSchema = z
  .string()
  .regex(
    new RegExp(`^${ID_PREFIXES.TEMPLATE}_${NANOID_SUFFIX_PATTERN}$`),
    'Expected tmpl_… id; file_… ids are not public template identities'
  );

export const TemplateRevisionIdSchema = z
  .string()
  .regex(
    new RegExp(`^${ID_PREFIXES.TEMPLATE_REVISION}_${NANOID_SUFFIX_PATTERN}$`),
    'Expected tmpr_… id'
  );

/**
 * Timestamp schema - accepts Date or ISO string
 */
export const TimestampSchema = z.union([z.date(), z.string().datetime()]).transform((val) => {
  return typeof val === 'string' ? new Date(val) : val;
});

/**
 * JSON Schema representation (for storing in DB)
 */
export const JsonSchemaSchema = z.record(z.string(), z.unknown());
export type JsonSchema = z.infer<typeof JsonSchemaSchema>;

/**
 * Base entity with common fields
 */
export const BaseEntitySchema = z.object({
  id: z.string(),
  createdAt: TimestampSchema.optional(),
  updatedAt: TimestampSchema.optional(),
});

export type BaseEntity = z.infer<typeof BaseEntitySchema>;

/**
 * Plain JSON Schema object — emitted by `z.toJSONSchema()` and consumed by
 * the worker registry, agent tools, and the CLI skill reference.
 * Equivalent to the old `zod-to-json-schema`'s `JsonSchema7Type` for our use.
 */
export type JsonSchema7Type = Record<string, unknown>;

/**
 * Convert a Zod schema to JSON Schema (draft-07).
 * Use this for storing in DB, JSON Schema form generators, or LLM consumption.
 */
export function toJsonSchema(schema: z.ZodType): JsonSchema7Type {
  return z.toJSONSchema(schema, { target: 'draft-7' }) as JsonSchema7Type;
}

/**
 * Template placeholder definition (auto-extracted for DOCX templates; XLSX placeholders are not auto-extracted)
 */
export interface TemplatePlaceholder {
  name: string; // e.g., "items.title" for nested
  path?: string[]; // e.g., ["items", "title"]
  kind?: 'variable' | 'loop'; // Simple var or loop section
  type?: 'string' | 'number' | 'date' | 'boolean' | 'array' | 'object';
  required?: boolean;
  description?: string;
}
