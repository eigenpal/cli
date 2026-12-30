/**
 * The EigenPal project compiler: one implementation for `eigenpal check`,
 * `dev` and `deploy` in the CLI and for the server build.
 *
 * Locally, workflow modules are evaluated in a child process under Node's
 * permission model (file access limited to a scratch folder). Under Bun that
 * needs `node` (22+) on PATH; without it the evaluator runs under Bun with an
 * empty environment but no file sandbox. The server build passes its own
 * `evaluate` (`CompileOptions.evaluate`) that runs the bundle in the code
 * sandbox, so no repository code runs on the worker host.
 */
export {
  AGENT_SOURCE_MAX_BYTES,
  AGENT_SOURCE_MAX_FILES,
  AgentSourceLimitError,
  captureAgentSource,
  captureAgentSourceFiles,
} from './agent-source';
export {
  PROJECT_CONFIG,
  assertNoNestedProjects,
  assertTsconfigsInsideProject,
  findProjectRoot,
  nestedProjectCache,
  projectBoundaryPlugin,
  type NestedProjectCache,
  type NestedProjectOptions,
} from './boundary';
export {
  PROJECT_BUILD_FORMAT,
  bundleEntry,
  bundleProject,
  bundleQueues,
  hasWorkflows,
  importedProjectFiles,
  invokeTargets,
  skillFolderFiles,
  unloadableSchemas,
  unresolvedInvokes,
  withSkillFolders,
  type ProjectBundle,
  type ProjectBundleOptions,
} from './build';
export {
  checkProject,
  checkWorkflowSource,
  errorFindings,
  formatFindings,
  type CheckedFile,
  type Finding,
  type ProjectCheck,
} from './check';
export { unknownReviewQueue } from './check/rules';
export {
  agentReferencePlugin,
  bundleSource,
  compileWorkflowFolder,
  compilerEnv,
  declarationLine,
  displayPath,
  evaluateDefaultExport,
  formatBuildMessages,
  importBundle,
  installPackages,
  permissionFlag,
  projectFilePlugin,
  projectSdkDir,
  type BundleEvaluator,
  type BundleOptions,
  type BundlePlugin,
  type CompileOptions,
  type CompiledFolder,
  type SourceBundle,
} from './compile';
export { compileAgentsLocally, type LocalAgent } from './compile-agents';
export {
  automationFiles,
  discoverProject,
  listProjectFiles,
  listProjectFilesAsync,
  projectReader,
} from './discover';
export {
  BuildInterruptedError,
  WorkflowSourceError,
  isBuildInterruption,
  type BuildDiagnostic,
} from './errors';
export { isInside, leavesFolder } from './paths';
export {
  buildProject,
  compileQueues,
  findWorkflowFolders,
  projectFileEntries,
  projectFilePathProblem,
  projectFileProblems,
  readProjectText,
  withAgentName,
  workflowSkillProblems,
  type PlatformCompiledAgent,
  type ProjectBuildOptions,
  type ProjectBuildResult,
} from './project-build';
export { BUILD_REF_PREFIX, createPublicationCommit } from './publication';
export {
  PackageRegistryUnavailableError,
  applicableRegistry,
  describeRegistry,
  hasRegistrySettings,
  registryInstallEnv,
  type AppliedRegistry,
  type OrganizationRegistry,
} from './registry';
export {
  MAX_STEP_TYPES_BYTES,
  parseStepTypes,
  stepTypesProgram,
  type ProjectTypes,
  type StepTypes,
  type WorkflowTypes,
} from './step-types';
export {
  NEEDS_TYPESCRIPT,
  TYPESCRIPT_FILE,
  fallbackTsconfig,
  locksTypescript,
  parseTscOutput,
  tscArgs,
  typecheck,
  type TscRun,
  type TypeDiagnostic,
} from './typecheck';
export { ENV_TYPES_FILE, projectEnvTypes, writeProjectEnvTypes } from './types';
export {
  addressesOf,
  readAgentValues,
  writeAgentSettings,
  type AgentAddress,
  type AgentField,
  type AgentSettingsEdit,
  type AgentValues,
} from './upgrade-agent-settings';
export {
  upgradeInstructionsAndFiles,
  upgradeProjectInstructionsAndFiles,
  type InstructionsFilesUpgrade,
} from './upgrade-instructions-files';
export {
  SDK_1_1,
  upgradeOneShape,
  upgradePackageJson,
  upgradeProjectOneShape,
  type OneShapeUpgrade,
  type ProjectOneShapeUpgrade,
} from './upgrade-one-shape';
export { gitFiles, upgradeProject, type ProjectUpgrade } from './upgrade-project';
export { COMPILER_VERSION } from './version';
