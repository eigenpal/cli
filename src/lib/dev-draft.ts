/**
 * Dev drafts: local source uploaded so it can run once, without becoming the
 * live version.
 *
 * Workflows: detached, owner-only preview versions with no live HEAD or triggers, built by the server from a
 * commit of the working tree. Draft versions are `0.0.<ms>`, so they never collide and are recognizable in
 * version lists.
 */
import { isDevDraftVersion, workflowVersionLabel, type PullRequestPreview } from '@eigenpal/types';
import type { ApiClient } from './client';

/** A version for the terminal; a draft to the second, so two saves in one minute read differently. */
export function draftLabel(version: string): string {
  if (!isDevDraftVersion(version)) return workflowVersionLabel(version);
  const at = new Date(Number(version.slice('0.0.'.length)));
  return `draft of ${at.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** `0.0.<ms>`: valid bare semver, unique per upload, marks a dev draft. */
export function draftVersion(now: number = Date.now()): string {
  return `0.0.${now}`;
}

export { isDevDraftVersion as isDraftVersion } from '@eigenpal/types';

type WorkflowDraft = {
  workflowId: string;
  version: string;
  /** Run target pinned to the draft. */
  target: string;
  /** The workflow did not exist and was created by this upload. */
  created: boolean;
  /** The source was unchanged, so the newest existing draft was returned. */
  reused: boolean;
  /** How long the server's build of the source waited for a worker and a code sandbox (0 when not said). */
  buildWaitMs: number;
};

/** The source of a draft: a commit of the working tree on the developer's dev branch (`uploadAgentDraft`). */
type DraftSource = { commit: string; branch: string };

/**
 * Create a draft version of a workflow from a commit. The server builds the commit (the bundle and the
 * manifests, as for a push), takes the workflow `name` from that build and stores a `0.0.<ms>` draft pinned
 * to it; agents the workflow invokes by slug run at the same commit.
 */
export async function uploadWorkflowDraft(
  client: Pick<ApiClient, 'get' | 'post'>,
  name: string,
  source: DraftSource,
  now: number = Date.now(),
  options: {
    /** Upload as the preview of this pull or merge request (one per request and name). */
    preview?: PullRequestPreview;
  } = {}
): Promise<WorkflowDraft> {
  const version = draftVersion(now);
  // `reuse=1`: when the build is unchanged, the server answers with the
  // preview's newest draft instead of writing (and counting) a new one.
  const draft = (await client.post('/api/workflow-drafts?reuse=1', {
    name,
    version,
    source: { commit: source.commit, branch: source.branch },
    ...(options.preview ? { preview: options.preview } : {}),
  })) as {
    id?: string;
    version?: string;
    created?: boolean;
    reused?: boolean;
    buildWaitMs?: number;
  };
  const accepted =
    draft.version === version || (draft.reused === true && isDevDraftVersion(draft.version));
  if (!draft.id || !accepted || !draft.version)
    throw new Error('Workflow draft sync did not return a stable workflow ID and matching version');
  return {
    workflowId: draft.id,
    version: draft.version,
    target: `workflows.${draft.id}@${draft.version}`,
    created: draft.created === true,
    reused: draft.reused === true,
    buildWaitMs:
      typeof draft.buildWaitMs === 'number' && draft.buildWaitMs > 0 ? draft.buildWaitMs : 0,
  };
}
