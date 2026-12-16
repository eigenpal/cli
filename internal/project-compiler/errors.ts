/** Where a build problem is, when the compiler knows: an absolute path and a 1-based line. */
export interface BuildDiagnostic {
  message: string;
  file?: string;
  line?: number;
  /** 1-based. */
  column?: number;
}

/** A project that cannot be built, with a message meant for its developer. */
export class WorkflowSourceError extends Error {
  override readonly name = 'WorkflowSourceError';
  constructor(
    message: string,
    /** The compiler's messages with their locations, when the bundler reported them. */
    readonly diagnostics: BuildDiagnostic[] = []
  ) {
    super(message);
  }
}

/**
 * The build could not finish for a reason outside the project (the sandbox
 * went away, the build was stopped). `buildProject` lets it through instead
 * of reporting it as a problem in the project, so the caller can retry.
 */
export class BuildInterruptedError extends Error {}

/** True for errors `buildProject` must not turn into project diagnostics. */
export function isBuildInterruption(error: unknown): boolean {
  return (
    error instanceof BuildInterruptedError ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
  );
}
