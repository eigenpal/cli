import { warning } from '../kernel/output';

/** Say what `build` warned about (`warnings` of a build in the project's status; an older server sends none). */
export function sayBuildWarnings(
  build: { commitSha?: string; warnings?: string[] } | null | undefined
): void {
  for (const text of build?.warnings ?? [])
    warning('build_warning', `Build of ${(build?.commitSha ?? '').slice(0, 7)}: ${text}`);
}
