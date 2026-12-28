/** The code of a run that cannot start: what a build stored to run its version is gone, for example after a restore. */
export const RUN_CODE_MISSING = 'code_bundle_missing';
/** Releasing the same commit reuses its build, so only a new commit stores the code again. */
export const RUN_CODE_MISSING_MESSAGE =
  "The built code of this version is no longer in storage. Push a change to the project's code to build it again, then start a new run.";
