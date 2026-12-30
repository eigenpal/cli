/**
 * @eigenpal/types
 *
 * Core type definitions for Eigenpal.
 * Uses Zod for runtime validation + TypeScript types.
 */

export { AGENT_REFERENCE_TOPICS, type AgentReferenceTopic } from './docs/topic-ids';
export * from './processor/configs/document-parser-v2';
export * from './processor/configs/parse-v2-migration';
export { PROVIDER_LOGO_DATA, type ProviderLogoName } from './provider-logo-data.generated';

// Core utilities (ID generation, timestamps, pagination, JSON Schema)
export {
  BaseEntitySchema,
  DEFAULT_PAGE_SIZE,
  ID_PREFIXES,
  INPUT_KINDS,
  JsonSchemaSchema,
  MAX_PAGE_SIZE,
  PARSER_IDS,
  PROCESSOR_IDS,
  PaginationParamsSchema,
  TEMPLATE_NUMBER_FILTERS,
  TemplateIdSchema,
  TemplateRevisionIdSchema,
  TimestampSchema,
  UnclearAmountError,
  ambiguousReading,
  generateId,
  isRecord,
  parseTypedNumber,
  plainNumber,
  toJsonSchema,
  type BaseEntity,
  type IdPrefix,
  type InputPortKind,
  type JsonSchema,
  type JsonSchema7Type,
  type PaginatedResponse,
  type PaginationParams,
  type ParserId,
  type ProcessorId,
  type TemplatePlaceholder,
} from './core';

export {
  HUMAN_REVIEW_CONTINUATION_EXPIRED_REASON,
  HUMAN_REVIEW_FILE_ROLES,
  HUMAN_REVIEW_LIMITS,
  HUMAN_REVIEW_LIST_STATUSES,
  HUMAN_REVIEW_REQUIRED_SELECTION_REASONS,
  HUMAN_REVIEW_SKIP_SELECTION_REASONS,
  HUMAN_REVIEW_TASK_SELECTION_POINTER,
  HumanReviewAgentContinuationManifestSchema,
  HumanReviewApproveSchema,
  HumanReviewCategoricalConfidenceSchema,
  HumanReviewConfidenceValueSchema,
  HumanReviewConfirmFieldSchema,
  HumanReviewConflictSchema,
  HumanReviewFieldDecisionSchema,
  HumanReviewFieldMetadataSchema,
  HumanReviewFieldPolicySchema,
  HumanReviewFileRoleSchema,
  HumanReviewFileSchema,
  HumanReviewFilesSchema,
  HumanReviewInputProjectionSchema,
  HumanReviewJsonPointerPatternSchema,
  HumanReviewJsonPointerSchema,
  HumanReviewLineageSourceSchema,
  HumanReviewListStatusSchema,
  HumanReviewMetadataFromSchema,
  HumanReviewNumericConfidenceSchema,
  HumanReviewRejectSchema,
  HumanReviewResolvedConfidenceSchema,
  HumanReviewResolvedRequestSchema,
  HumanReviewScalarSchema,
  HumanReviewSelectionInputSchema,
  HumanReviewSelectionReasonSchema,
  HumanReviewSelectionSchema,
  HumanReviewSourceKindSchema,
  HumanReviewStepConfigSchema,
  HumanReviewTaskListResponseSchema,
  HumanReviewTaskStatusSchema,
  HumanReviewTaskSummarySchema,
  HumanReviewWarningSchema,
  applyHumanReviewEdits,
  coerceHumanReviewConfidence,
  continuationExpiresAt,
  decodeHumanReviewJsonPointer,
  decodeJsonPointerSegment,
  encodeJsonPointerSegment,
  enrichHumanReviewFieldMetadata,
  enumerateHumanReviewLeaves,
  humanReviewReviewsWholeRecord,
  humanReviewSelectionReasonText,
  humanReviewSkipsPerson,
  humanReviewTaskReviewsWholeRecord,
  isHumanReviewAgentContinuationExpired,
  isRequiredHumanReviewSelectionReason,
  parseHumanReviewAgentToolArgs,
  readHumanReviewEffectiveThreshold,
  removeHumanReviewPaths,
  resolveHumanReviewSelection,
  validateHumanReviewEffectiveSchema,
  valueAtHumanReviewPointer,
  type HumanReviewAgentContinuationManifest,
  type HumanReviewApprove,
  type HumanReviewConfidence,
  type HumanReviewConfirmField,
  type HumanReviewConflict,
  type HumanReviewEditValue,
  type HumanReviewFieldDecision,
  type HumanReviewFieldMetadata,
  type HumanReviewFieldPolicy,
  type HumanReviewFile,
  type HumanReviewFileRole,
  type HumanReviewInputProjection,
  type HumanReviewLeaf,
  type HumanReviewLineageSource,
  type HumanReviewListStatus,
  type HumanReviewMetadataFrom,
  type HumanReviewReject,
  type HumanReviewResolvedRequest,
  type HumanReviewScalar,
  type HumanReviewSelection,
  type HumanReviewSelectionReason,
  type HumanReviewSelectionResult,
  type HumanReviewSourceKind,
  type HumanReviewStepConfig,
  type HumanReviewTaskListResponse,
  type HumanReviewTaskStatus,
  type HumanReviewTaskSummary,
  type HumanReviewWarning,
} from './human-review';
export {
  HumanReviewEvaluationFieldFixtureSchema,
  HumanReviewEvaluationFixtureSchema,
  HumanReviewEvaluationObservationSchema,
  HumanReviewEvaluationStepFixtureSchema,
  type HumanReviewEvaluationFixture,
  type HumanReviewEvaluationObservation,
  type HumanReviewEvaluationStepFixture,
} from './human-review-evaluation';
export {
  humanReviewInputFieldFromArtifactPath,
  humanReviewRunInputFieldNames,
  humanReviewRunInputs,
  inferHumanReviewFileRole,
  isHumanReviewRunInputArtifactPath,
  normalizeHumanReviewFiles,
  orderHumanReviewFilesByInput,
  projectHumanReviewInput,
} from './human-review-input';
export {
  applyAiExtractReviewAdapter,
  applyHumanReviewProducerAdapter,
  fieldMetadataFromAiExtractGrounding,
  inferAiExtractSchemaFromWorkflow,
  stripGroundingFromJsonSchema,
  wholeStepOutputRef,
} from './human-review-producer';
export {
  HUMAN_REVIEW_BYPASS_REASONS,
  HUMAN_REVIEW_CONFLICT_CODES,
  HUMAN_REVIEW_RESUME_FAILURE_CODES,
  HUMAN_REVIEW_TELEMETRY_EVENTS,
  HUMAN_REVIEW_TELEMETRY_FORBIDDEN_KEYS,
  HUMAN_REVIEW_TELEMETRY_KEYS,
  HUMAN_REVIEW_TELEMETRY_OUTCOMES,
  HUMAN_REVIEW_TELEMETRY_PRODUCERS,
  buildHumanReviewLifecycleEvents,
  buildHumanReviewLogFields,
  classifyHumanReviewConflict,
  classifyHumanReviewResumeFailure,
  collectSensitiveHumanReviewFragments,
  humanReviewWaitDurationMs,
  logHumanReviewTelemetry,
  serializedHumanReviewSurfaceContains,
  type HumanReviewConflictCode,
  type HumanReviewLifecycleEvent,
  type HumanReviewLifecycleEventInput,
  type HumanReviewResumeFailureCode,
  type HumanReviewTelemetryEvent,
  type HumanReviewTelemetryFields,
  type HumanReviewTelemetryLogger,
  type HumanReviewTelemetryOutcome,
  type HumanReviewTelemetryProducer,
} from './human-review-telemetry';
export * from './verification';
export * from './verification-files';

// File references
export {
  LEGACY_FILE_REF_COMPATIBILITY,
  type LegacyFileRefCompatibilityId,
} from './files/legacy-boundary';
export {
  DbFileRefSchema,
  InlineFileRefSchema,
  LegacyFileIdInputSchema,
  LocalFileRefSchema,
  ResolvedProcessorFileSchema,
  FilePathDescriptorSchema as RuntimeFilePathDescriptorSchema,
  RuntimeFileRefSchema,
  S3FileRefSchema,
  WORKFLOW_FILE_REF_JSON_SCHEMA,
  isResolvedProcessorFile,
  isRuntimeFileRef,
  normalizeLegacyFileIdInput,
  type DbFileRef,
  type InlineFileRef,
  type LegacyFileIdInput,
  type LocalFileRef,
  type ResolvedProcessorFile,
  type RuntimeFileRef,
  type S3FileRef,
} from './files/runtime-file-ref';
export {
  FileIdIngressRefSchema,
  FileIngressRefSchema,
  FileReferenceSentinelSchema,
  InlineFileIngressPayloadSchema,
  InlineFileIngressRefSchema,
  ScopedFileRefSchema,
  collectFileReferenceSentinels,
  fileReferenceKind,
  isFileIdIngressRef,
  isFileIngressRef,
  isFileReferenceSentinel,
  isInlineFileIngressRef,
  isScopedFileRef,
  mapFileReferenceSentinels,
  validateScopedArtifactPath,
  walkFileReferenceSentinels,
  type FileIdIngressRef,
  type FileIngressRef,
  type FileReferenceKind,
  type FileReferenceMatch,
  type FileReferenceSentinel,
  type InlineFileIngressPayload,
  type InlineFileIngressRef,
  type ResolvedScopedFile,
  type ScopedArtifactPath,
  type ScopedArtifactPathValidation,
  type ScopedFileOwnerContext,
  type ScopedFileRef,
  type ScopedFileResolver,
} from './files/scoped-file-ref';
export {
  API_FILE_UPLOAD_PURPOSES,
  API_FILE_UPLOAD_TRANSPORTS,
  ApiFileUploadPurposeSchema,
  FILE_PURPOSE_RUN_INPUT,
  FILE_UPLOAD_PROTECTED_STATUSES,
  FILE_UPLOAD_PURPOSES,
  FILE_UPLOAD_STATUSES,
  FILE_UPLOAD_TERMINAL_STATUSES,
  FILE_UPLOAD_TRANSPORTS,
  FileUploadPurposeSchema,
  FileUploadStatusSchema,
  FileUploadTransportSchema,
  REVIEW_UPLOAD_PURPOSE_PREFIX,
  apiFileValue,
  canShareReusableStorageKey,
  canonicalReusableFileKey,
  isEphemeralPoolFilePurpose,
  isFileUploadProtectedStatus,
  isFileUploadTerminalStatus,
  isHttpChunkedTransport,
  isPresignedMultipartTransport,
  isReusablePoolObjectKey,
  isReusablePoolStorageKey,
  isReviewUploadPurpose,
  isRunInputFilePurpose,
  pendingFileUploadChunkKey,
  pendingFileUploadChunkPrefix,
  pendingFileUploadKey,
  reviewUploadPurpose,
  storedFilePurpose,
  type ApiFileUploadTransport,
  type FileUploadProtectedStatus,
  type FileUploadPurpose,
  type FileUploadStatus,
  type FileUploadTerminalStatus,
  type FileUploadTransport,
} from './files/upload-session';

// Processor types (definitions, execution, configs)
export {
  // Processor configs
  ClassifyConfigSchema,
  ClassifyInputSchema,
  ClassifyLabelSchema,
  ClassifyOutputSchema,
  ClassifyPagesConfigSchema,
  ClassifyPagesInputSchema,
  ClassifyPagesLabelSchema,
  ClassifyPagesOutputSchema,
  DocumentParserConfigSchema,
  DocumentParserInputSchema,
  DocumentParserOutputSchema,
  EXCEL_SHEET_NAME_MAX_LENGTH,
  // Execution types (mode: prod/eval/playground)
  EXECUTION_TYPES,
  ExecutionTypeSchema,
  ExecutionTypeValue,
  // Processor definitions
  ExtractConfigSchema,
  ExtractInputSchema,
  ExtractOutputSchema,
  FilePathDescriptorSchema,
  JSON_TO_XLSX_DEFAULT_LIMITS,
  JsonToXlsxColumnSchema,
  JsonToXlsxConfigSchema,
  JsonToXlsxInputSchema,
  JsonToXlsxLimitsSchema,
  JsonToXlsxOutputSchema,
  JsonToXlsxResolvedRowsSchema,
  JsonToXlsxSheetNameSchema,
  JsonToXlsxSheetSchema,
  MergeConfigSchema,
  MergeInputSchema,
  MergeOutputSchema,
  // PDF Embedder processor
  PdfEmbedderConfigSchema,
  PdfEmbedderInputSchema,
  PdfEmbedderOutputSchema,
  ProcessorDefinitionSchema,
  ProcessorExecutionContextSchema,
  ProcessorPortSchema,
  SEGMENT_UNKNOWN_TYPE,
  // Step execution statuses
  STEP_EXECUTION_STATUSES,
  SegmentConfigSchema,
  SegmentInputSchema,
  SegmentOutputSchema,
  SpanKind,
  SplitConfigSchema,
  SplitInputSchema,
  SplitOutputSchema,
  StepExecutionStatusSchema,
  StepExecutionStatusValue,
  // Trigger types (how workflow is invoked)
  // Template processor
  TemplateConfigSchema,
  TemplateInputSchema,
  TemplateOutputSchema,
  TraceStatus,
  TriggerTypeSchema,
  TriggerTypeValue,
  // Workflow execution statuses
  WORKFLOW_EXECUTION_STATUSES,
  WorkflowExecutionStatusSchema,
  WorkflowExecutionStatusValue,
  XLSX_TO_JSON_DEFAULT_LIMITS,
  XLSX_TO_JSON_DIAGNOSTIC_CAP,
  XlsxToJsonColumnSchema,
  XlsxToJsonConfigSchema,
  XlsxToJsonInputSchema,
  XlsxToJsonLimitsSchema,
  XlsxToJsonOutputSchema,
  dottedPathToJsonPointer,
  encodeGroundingPathSegment,
  excelSheetNameIssue,
  extractSourceTextFromResolvedConfig,
  isAgentEvaluationRun,
  isFilePathDescriptor,
  isWorkflowEvaluationRun,
  noopTracingContext,
  normalizeExtractInputToText,
  parseGroundingPathSegments,
  refineJsonToXlsxLayout,
  resolveJsonToXlsxLimits,
  resolveXlsxToJsonLimits,
  stripGroundingMetadata,
  validateJsonToXlsxWorkload,
  validateXlsxToJsonWorkload,
  valueAtDottedPath,
  xlsxToJsonRangeIssue,
  type ClassifyConfig,
  type ClassifyInput,
  type ClassifyLabel,
  type ClassifyOutput,
  type ClassifyPagesConfig,
  type ClassifyPagesInput,
  type ClassifyPagesLabel,
  type ClassifyPagesOutput,
  type DocumentParserConfig,
  type DocumentParserInput,
  type DocumentParserOutput,
  type ExecutionType,
  type ExtractConfig,
  type ExtractInput,
  type ExtractOutput,
  type ExtractSidecarBundle,
  type FieldGrounding,
  type FieldGroundingCitation,
  type FilePathDescriptor,
  type GroundingConfidence,
  type GroundingResult,
  type JsonToXlsxColumn,
  type JsonToXlsxConfig,
  type JsonToXlsxInput,
  type JsonToXlsxLimits,
  type JsonToXlsxLimitsConfig,
  type JsonToXlsxOutput,
  type JsonToXlsxResolvedLimits,
  type JsonToXlsxSheetWorkload,
  type MergeConfig,
  type MergeInput,
  type MergeOutput,
  type PdfEmbedderConfig,
  type PdfEmbedderInput,
  type PdfEmbedderOutput,
  type ProcessorDefinition,
  type ProcessorExecutionContext,
  type ProcessorLogger,
  type ProcessorPort,
  type SegmentConfig,
  type SegmentInput,
  type SegmentOutput,
  type SpanAttributes,
  type SpanOptions,
  type SpanType,
  type SplitConfig,
  type SplitInput,
  type SplitOutput,
  type StepExecutionStatus,
  type TemplateConfig,
  type TemplateInput,
  type TemplateOutput,
  type TracingContext,
  type TriggerType,
  type WorkflowExecutionStatus,
  type XlsxToJsonColumn,
  type XlsxToJsonConfig,
  type XlsxToJsonDiagnostic,
  type XlsxToJsonInput,
  type XlsxToJsonLimits,
  type XlsxToJsonLimitsConfig,
  type XlsxToJsonOutput,
  type XlsxToJsonResolvedLimits,
  type XlsxToJsonSheetMeta,
  type XlsxToJsonSheetWorkload,
} from './processor';

// Parser types (document parsing)
export {
  ASIC_MIME_TYPE_BY_EXTENSION,
  // Schemas
  BoundingRegionSchema,
  CoordinateUnitSchema,
  DocumentMetadataSchema,
  ExtractedTableSchema,
  KREUZBERG_OUTPUT_FORMATS,
  LAYOUT_OUTPUT_PARSE_MODE_ERROR,
  LayoutElementSchema,
  LayoutElementTypeSchema,
  NativeTextQualityCountsSchema,
  NativeTextQualityProfileSchema,
  NativeTextQualityReasonSchema,
  NativeTextQualitySchema,
  NativeTextQualityStatusSchema,
  OFFICE_MIME_TYPES,
  PAGINATED_OFFICE_MIME_EXTENSIONS,
  PARSE_OUTPUT_FORMATS,
  PARSE_OUTPUT_FORMAT_DESCRIPTION,
  PageProvenanceSchema,
  PageProvenanceSourceSchema,
  PageResultSchema,
  ParseModeSchema,
  ParseOptionsSchema,
  ParseOutputFormatSchema,
  ParseResultSchema,
  ParseUsageSchema,
  ParserCategory,
  ParserInputSchema,
  ParserTypeSchema,
  PointSchema,
  PositionedTextSchema,
  ProcessingStrategySchema,
  TableCellSchema,
  ZIP_ARCHIVE_MIME_TYPES,
  ZIP_CANONICAL_MIME_TYPE,
  assessNativeTextQuality,
  extensionForMimeType,
  getAllSupportedMimeTypes,
  getParserCategory,
  getSupportedFormatsLabel,
  isAsicContainerFilename,
  isAsicContainerMimeType,
  isAsicMetadataPath,
  isKreuzbergOutputFormat,
  isNativeLayoutCompatible,
  isPaginatedOfficeMimeType,
  isZipArchive,
  isZipArchiveFilename,
  isZipArchiveMimeType,
  mimeTypeForArchiveEntry,
  mimeTypeForExtension,
  pageNeedsOcrFallback,
  refineLayoutOutputFormat,
  refineNativeParseModeConflicts,
  requiresSpecializedParser,
  resolveEffectiveMimeType,
  // Types
  type BoundingRegion,
  type CoordinateUnit,
  type DocumentMetadata,
  type ExtractedTable,
  type KreuzbergOutputFormat,
  type LayoutElement,
  type LayoutElementType,
  type NativeTextQuality,
  type NativeTextQualityCounts,
  type NativeTextQualityProfile,
  type NativeTextQualityReason,
  type NativeTextQualityStatus,
  type PageProvenance,
  type PageProvenanceSource,
  type PageResult,
  type ParseMode,
  type ParseOptions,
  type ParseOutputFormat,
  type ParseResult,
  type ParseUsage,
  type ParserInput,
  type ParserType,
  type Point,
  type PositionedText,
  type ProcessingStrategy,
  type TableCell,
} from './parser';

// Client types (AI & OCR interfaces)
export { ModelReasoningConfigSchema, REASONING_EFFORTS, ReasoningEffortSchema } from './client';
export type {
  AIClient,
  AIResponse,
  CompleteOptions,
  ExtractOptions,
  ExtractResponse,
  ImageInput,
  ModelReasoningConfig,
  OCRClient,
  OCRClientCapabilities,
  OCRClientConfig,
  OCRFigure,
  OCRKeyValue,
  OCRLine,
  OCROptions,
  OCRPageResult,
  OCRParagraph,
  OCRResult,
  OCRTable,
  OCRTableCell,
  OCRWord,
  ParagraphRole,
  ReasoningEffort,
  TokenUsage,
  VisionOptions,
} from './client';

// Access grant levels (shared by db schema, resolver and API contracts)
export { ACCESS_GRANT_LEVELS, type AccessGrantLevel } from './access-levels';
export * from './module-requirements';
export * from './modules';

// OTEL Semantic Conventions (browser-safe)
export {
  Eigenpal,
  GenAI,
  OTLP_PROTOCOLS,
  OpenInference,
  OpenInferenceSpanKinds,
  SPAN_PAYLOADS_ATTRIBUTE,
  SPAN_PAYLOAD_INLINE_LIMIT_BYTES,
  SPAN_PAYLOAD_PREVIEW_CHARS,
  SpanKindMap,
  SpanTypes,
  addEigenpalContext,
  leanSpanAttributes,
  mapLLMAttributes,
  mapOCRAttributes,
  spanPayloadKey,
  spanPayloadName,
  spanPayloadRefs,
  type EigenpalSpanType,
  type LeanSpanAttributes,
  type OtlpProtocol,
  type SpanKindString,
  type SpanPayloadRef,
  type SpanTypeValue,
} from './otel';

// Durable `executions` row statuses (workflow + agent shared queue)
export {
  DURABLE_EXECUTION_TYPES,
  EXECUTION_AGENT_CANCEL_REQUESTABLE_STATUSES,
  EXECUTION_AGENT_QUEUED_STATUSES,
  EXECUTION_AGENT_REAP_SCAN_STATUSES,
  EXECUTION_CONCURRENCY_ACTIVE_STATUSES,
  EXECUTION_EVAL_RUNNING_STATUSES,
  EXECUTION_FAILED_OR_CANCELLED_STATUSES,
  EXECUTION_FAILURE_CATEGORIES,
  EXECUTION_NON_TERMINAL_STATUSES,
  EXECUTION_PHASES,
  EXECUTION_PHASE_LABELS,
  EXECUTION_PHASE_ORDER,
  EXECUTION_PHASE_STATUSES,
  EXECUTION_SHARED_CANCEL_REQUESTABLE_STATUSES,
  EXECUTION_STATUSES,
  NON_SUCCESS_TERMINAL_EXECUTION_STATUSES,
  RUNS_TRIGGERED_BY_SYSTEM,
  RUN_STATES,
  RUN_TRIGGER_TYPES,
  TERMINAL_EXECUTION_STATUSES,
  WORKER_CRASH_LOOP,
  compareTriggeredByActors,
  executionPhaseDurationMs,
  executionPhaseLabel,
  executionWallClockMs,
  isNonSuccessTerminalExecutionStatus,
  isTerminalExecutionStatus,
  publicExecutionFailure,
  publicRunTriggerType,
  runStateOf,
  type DurableExecutionType,
  type ExecutionConcurrencyActiveStatus,
  type ExecutionFailureCategory,
  type ExecutionNonTerminalStatus,
  type ExecutionObservability,
  type ExecutionPhase,
  type ExecutionPhaseSpan,
  type ExecutionPhaseStatus,
  type ExecutionStatus,
  type InternalExecutionFailure,
  type PublicExecutionFailure,
  type RunState,
  type RunTriggerKind,
  type TerminalExecutionStatus,
} from './execution-row';

// Expand sections for GET /api/v1/runs/{id} — shared by API route, CLI, and docs.
export {
  LEGACY_RUN_EXPAND_MIGRATION,
  RUN_DETAIL_EXPAND_PRESET,
  RUN_EXPAND_SECTIONS,
  isRunExpandSection,
  parseRunExpand,
  runExpandErrorMessage,
  runIncludeErrorMessage,
  type RunExpandSection,
} from './run-expand';

// Single source of truth for the LLM temperature on every model call.
export {
  DETERMINISTIC_SEED,
  DETERMINISTIC_TEMPERATURE,
  isTemperatureRejectionMessage,
} from './llm-determinism';

// Validation: shared AJV instance + input/output/workspace-schema helpers.
// One module used by /run endpoints, the worker, the inference session, and
// the CLI pre-flight so all four call sites reach the same verdict.
export * from './validation';

// Workflow types (YAML-based sequential execution)
export * from './workflow';

export * from './file-source';

// Eval primitives (shared by app + worker)
export * from './eval';

// Git-backed source repository grammar and manifests
export * from './git-source';

// Automation runtime trigger projection
export { parseCron } from './automation/cron';
export { lastCronTime, nextCronTime } from './automation/cron-times';
export * from './automation/trigger-schema';
export * from './automation/triggers';

// API path display helpers (`:id` in docs/UI vs `{id}` in OpenAPI)
export * from './api/display-path';

export * from './runs/live-output';
export { isRunInSampleRank, runSampleRank, stringToUnitInterval } from './runs/sample-rank';

// Environment variables (`{{ env.NAME }}`): schemas, reference scanner, secret masking
export * from './env-vars';

// Organization-managed outbound email servers
export * from './email-servers';

// Tools: batch document anonymizer (API, page and CLI contracts)
export * from './tools/anonymizer';

// Tools: playground (API, page and worker contracts)
export * from './tools/playground';

// Client certificates (mutual TLS identities)
export * from './client-certificate';

// Organization-managed outbound webhook contracts
export * from './egress-policy';
export * from './package-registry-settings';
export * from './webhook-delivery-settings';
export * from './webhooks';
export * from './webhooks-v0';

// Typed-TS function compile pipeline (transform.script + custom-script eval)
export * from './typed-script';

// Canonical typed S3/R2 path grammar and recursive builder
export {
  BLOB_MIGRATIONS_LEDGER_PREFIX,
  S3_PATH_GRAMMAR,
  anonymizerAnalysisS3Path,
  anonymizerBatchS3Prefix,
  anonymizerDocumentS3Prefix,
  anonymizerOriginalS3Path,
  anonymizerRenderedS3Path,
  anonymizerRevisionFromS3Path,
  anonymizerRevisionS3Prefix,
  assertS3PathSegment,
  buildParseCacheS3Suffix,
  buildParseV2CacheS3Suffix,
  buildS3Path,
  buildS3PathSuffix,
  datasetExampleFilePath,
  datasetExampleFileS3Path,
  datasetExampleFolderS3Path,
  ephemeralDownloadObjectKey,
  ephemeralDownloadPrefix,
  extractSidecarS3Suffixes,
  fileIdFromArtifactName,
  filenameFromArtifactName,
  lfsIncomingS3Path,
  lfsObjectS3Path,
  matchS3Path,
  newStepArtifactId,
  playgroundExtractionS3Path,
  playgroundOriginalS3Path,
  playgroundParsedS3Path,
  playgroundRenderedS3Path,
  playgroundRunS3Prefix,
  projectBuildS3Path,
  projectMigrationBundleS3Path,
  projectOneShapeS3Path,
  projectResourceFileS3Path,
  projectResourcesS3Path,
  projectSourceS3Path,
  renderedPdfS3Suffix,
  rootS3Path,
  s3FileArtifactName,
  s3PathFilename,
  stepExecutionIdOfArtifact,
  stripTenantPrefix,
  tenantS3Prefix,
  workflowArtifactS3Path,
  type RootS3PathBuilder,
  type RootS3PathParams,
  type S3PathBuilder,
  type S3PathGrammar,
  type S3PathNodeAfter,
  type S3PathParams,
  type S3PathTemplate,
  type S3PathTemplateNode,
  type S3PathTemplateParams,
  type TenantS3PathBuilder,
} from './storage/s3-paths';

export { ExecutionTagSchema, ExecutionTagsSchema, MAX_EXECUTION_TAGS } from './execution-tags';

// API key scopes
export {
  API_KEY_ACCESS_LEVELS,
  API_KEY_SCOPE,
  apiKeyHasFullAccess,
  apiKeyHasScope,
  canUseObservabilityKeys,
  describeApiKeyScopes,
  isApiKeyAccessLevel,
  scopesForApiKeyAccessLevel,
  type ApiKeyAccessLevel,
  type ApiKeyScopeId,
} from './api-key-scopes';

export { modelSupportsVision } from './client/model-capabilities';

export * from './parser/spreadsheet-evidence';

export {
  agentSourcePropertyExpression,
  appendAgentSourceMethods,
  enableAgentSourceFilesystem,
  readAgentSourceTriggerFlags,
  removeAgentSourceProperty,
  setAgentSourceExpression,
  updateAgentSourceProperty,
  updateAgentSourceTriggers,
} from './git-source/agent-source-edit';

export {
  RunErrorSchema,
  publicRunError,
  rejectionCodes,
  runErrorJsonSchema,
  runErrorMessage,
  type RunError,
} from './run-error';
export { stepErrorText, stepWaitOf, type StepWait } from './runs/step-wait';

export * from './workflow/build-digest';
export * from './workflow/code-artifacts';
export * from './workflow/code-bundles';
export * from './workflow/fail-reason';
export * from './workflow/failure-contract';
export * from './workflow/schema-order';
export * from './workflow/sdk-definition';
export * from './workflow/sdk-usage';
export * from './workflow/sdk-workflow-build';

export * from './dataset/eval-cases';
export * from './dataset/folder';
export * from './dataset/pool';
export * from './dataset/schema-issues';
export * from './dataset/working-copy';
export {
  eigenpalGitProjectId,
  isEigenpalGitRepositoryUrl,
  repositoryLink,
} from './git-source/repository-link';
export { RUN_CODE_MISSING, RUN_CODE_MISSING_MESSAGE } from './run-code-missing';
export { STANDARD_RUN_FAILURE_EXAMPLES } from './run-failure-examples';

export { SECRET_RULES, datasetTextLooksSecret, type SecretRule } from './secret-rules';
