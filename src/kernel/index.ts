/**
 * The CLI 1.0 kernel. Lanes import from here only. Guide: ./KERNEL.md.
 */
export { renderCompletion } from './completion';
export { confirm, type Plan } from './confirm';
export {
  environmentUrl,
  resolveContext,
  type ResolvedContext,
  type ResolvedProject,
} from './context';
export * from './define';
export { renderDocsPages, type DocsPage } from './docs';
export {
  CliError,
  ERROR_CATALOG,
  ambiguousProject,
  fromApiError,
  notImplemented,
  toCliError,
  type ErrorCode,
  type Issue,
} from './errors';
export { helpDocument, renderCommandHelp, renderRootHelp } from './help';
export {
  carriedGlobals,
  commandLine,
  hintProbes,
  looksLikeEnvironment,
  variablesSetCommand,
} from './hints';
export {
  clearWaitingLine,
  emit,
  emitChange,
  emitContent,
  emitLine,
  emitList,
  emitRecord,
  emitStarted,
  isJson,
  newPipedClock,
  pipedNowLine,
  progress,
  progressEvent,
  renderBlock,
  renderTable,
  scopedNext,
  setExitCode,
  setInterruptNote,
  setNdjsonProgress,
  takeInterruptNote,
  waitingLine,
  warning,
  warningFirst,
  withNulls,
  withPipedWait,
  withWarnings,
  type Column,
  type Page,
  type PipedClock,
  type Warning,
} from './output';
export {
  cursorSource,
  decodeCursor,
  encodeCursor,
  listOptions,
  localSource,
  offsetSource,
  paginate,
  type PageSource,
} from './paginate';
export { terminal } from './terminal';
export type * from './types';
export {
  DEFAULT_TIMEOUT_MS,
  parseDuration,
  parseInputFlag,
  readJsonValue,
  readValue,
} from './values';
export { rideOutOutage, timeoutOf, waitFor, type WaitResult } from './wait';
