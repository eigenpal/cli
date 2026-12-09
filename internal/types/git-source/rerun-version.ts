import {
  RunVersionSchema,
  SOURCE_COMMIT_SHA_PATTERN,
  SourceVersionRefSchema,
  type SourceVersionRef,
} from './grammar';
import { versionSelectorProblem } from './workflow-version-selector';

export const RERUN_ORIGINAL_VERSION = 'original' as const;

export type RerunVersionKind = 'live' | 'original' | 'explicit';

export type ParsedRerunVersion =
  | { kind: 'live' }
  | { kind: 'original' }
  | { kind: 'explicit'; value: string };

export type AgentRunSourceProvenance = {
  requestedSourceRef?: string | null;
  resolvedGitRef?: string | null;
  resolvedCommitSha?: string | null;
};

/** The `version` of a rerun: `live` (default), `original`, or the run version grammar. */
export function parseRerunVersion(
  raw: string | undefined
): { ok: true; parsed: ParsedRerunVersion } | { ok: false; message: string } {
  const value = raw?.trim() || 'live';
  if (value === 'live') return { ok: true, parsed: { kind: 'live' } };
  if (value === RERUN_ORIGINAL_VERSION) return { ok: true, parsed: { kind: 'original' } };
  if (!RunVersionSchema.safeParse(value).success)
    return { ok: false, message: `${versionSelectorProblem(value)} A rerun also takes original.` };
  return { ok: true, parsed: { kind: 'explicit', value } };
}

/** Pin agent reruns to the exact source the prior run used. */
export function resolveAgentOriginalSourceRef(
  provenance: AgentRunSourceProvenance
): SourceVersionRef {
  if (
    provenance.resolvedCommitSha &&
    SOURCE_COMMIT_SHA_PATTERN.test(provenance.resolvedCommitSha)
  ) {
    return provenance.resolvedCommitSha;
  }
  const candidate = provenance.resolvedGitRef ?? provenance.requestedSourceRef;
  if (candidate) {
    const parsed = SourceVersionRefSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return 'latest';
}
