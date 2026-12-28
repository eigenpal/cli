/**
 * Dev drafts of local source: the working tree (uncommitted and untracked
 * files, `.gitignore` respected) committed without touching the developer's
 * index or branch, and pushed to a process-specific draft ref (`refs/eigenpal/drafts/...`) on
 * EigenPal Git. A run of the agent at that commit then uses exactly that source; the live
 * agent is unchanged. A workflow draft is the server's build of such a commit
 * (`uploadWorkflowDraft`), and the agents it invokes run at the same commit,
 * so a workflow dev run uses the local agents too.
 */
import { DRAFT_REF_PREFIX } from '@eigenpal/types';
import { createHash, randomUUID } from 'node:crypto';
import { CliError } from '../kernel/errors';
import { sayingWhenUnanswered } from '../kernel/output';
import { ApiClient } from './client';
import type { CliConfig } from './config';
import {
  commitOnHead,
  pushRefs,
  secretsInSnapshot,
  workingTreeSnapshotTree,
  type SnapshotOptions,
} from './deploy-git';
import { describeUrl, fetchNamingUrl } from './format-error';
import { gitMust, shownPaths } from './git';
import {
  assertReachableGitRemote,
  gitBootstrapAuthEnv,
  resolveGitAuthorIdentity,
  sourceRepositoryFromRemoteUrl,
} from './source-git';

// Independent watchers and eval preparation must never update the same ref.
const uploadSession = randomUUID();

/** A draft holds the whole working tree: tracked changes and new files alike. */
const DRAFT_SNAPSHOT: SnapshotOptions = { includeUntracked: true };

class AgentDraftError extends Error {}

/**
 * Name of the drafts of one developer: `<email local part>`, under `refs/eigenpal/drafts/` on EigenPal Git
 * (never a branch, so clones of the repository do not list it).
 */
export function draftName(email: string): string {
  const local = email.split('@')[0] ?? 'dev';
  const slug =
    local
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'dev';
  return slug;
}

/**
 * Commit the working tree as it is on disk, parented on HEAD, without changing
 * the index, HEAD or any branch. Returns the commit SHA.
 */
export function snapshotWorkingTree(
  root: string,
  identity: { name: string; email: string }
): string {
  return snapshotWorkingTreeWithTree(root, identity).commit;
}

const under = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

/**
 * {@link snapshotWorkingTree}, also returning `tree`: a key of everything
 * outside `workflowDirs` (the project's workflow folders, relative to `root`).
 * Workflows never run from an agent draft, so an unchanged key returns
 * `reuse` instead of a new commit.
 *
 * Refuses, like `deploy --allow-dirty`, when an uncommitted file that is not
 * ignored looks like a credential: a draft is pushed to the organization
 * repository and kept there.
 */
export function snapshotWorkingTreeWithTree(
  root: string,
  identity: { name: string; email: string },
  reuse?: { tree: string; commit: string },
  workflowDirs: readonly string[] = []
): { commit: string; tree: string } {
  const secrets = secretsInSnapshot(root, DRAFT_SNAPSHOT);
  if (secrets.length > 0)
    throw new AgentDraftError(
      `Not uploading a draft: ${shownPaths(secrets).join(', ')} look${secrets.length === 1 ? 's' : ''} like credentials. Add ${secrets.length === 1 ? 'it' : 'them'} to .gitignore (or move ${secrets.length === 1 ? 'it' : 'them'} out of the project) and keep credentials in EigenPal variables (\`eigenpal variables set NAME --secret\`).`
    );
  let tree: string;
  try {
    tree = workingTreeSnapshotTree(root, DRAFT_SNAPSHOT);
  } catch (error) {
    throw new AgentDraftError(`Could not snapshot the working tree: ${(error as Error).message}`);
  }
  // `ls-tree` lists paths relative to `root`, the folder it runs in.
  const agentsKey = createHash('sha256')
    .update(
      gitMust(root, ['ls-tree', '-r', '-z', tree])
        .split('\0')
        .filter((line) => {
          const path = line.slice(line.indexOf('\t') + 1);
          return line && !workflowDirs.some((dir) => under(path, dir));
        })
        .join('\0')
    )
    .digest('hex');
  if (reuse && reuse.tree === agentsKey) return reuse;
  try {
    const commit = commitOnHead(root, tree, identity, [
      'EigenPal dev draft (local source, never live)',
    ]);
    return { commit, tree: agentsKey };
  } catch (error) {
    throw new AgentDraftError(`Could not commit the draft: ${(error as Error).message}`);
  }
}

export type AgentDraft = {
  commit: string;
  branch: string;
  /** Key of the source agents can see (see {@link snapshotWorkingTreeWithTree}). */
  tree: string;
  reused: boolean;
};

/**
 * Snapshot the working tree and push it to this process's dev branch on
 * EigenPal Git. With `previous`, an unchanged tree reuses that draft without
 * pushing.
 */
export async function uploadAgentDraft(
  root: string,
  config: CliConfig,
  previous?: AgentDraft,
  /** The project's workflow folders: editing only them keeps `previous`. */
  workflowDirs: readonly string[] = [],
  /**
   * A second ref for workflow drafts (`eigenpal dev` keeps both): pushing a workflow draft must not move the
   * ref of an agent draft that is still in use.
   */
  channel?: 'workflows'
): Promise<AgentDraft> {
  // Drafts belong to the authenticated instance, never the bank's origin remote.
  const repository = (await new ApiClient(config).get('/v1/source/repository')) as {
    remoteUrl?: string;
    gitRepositoryPath?: string;
  };
  if (!repository.remoteUrl)
    throw new AgentDraftError('The instance has no source repository configured.');
  const remoteUrl = repository.remoteUrl;
  assertReachableGitRemote(remoteUrl, config.baseUrl);
  // The API key goes only to EigenPal Git. A Helm install runs none and answers with the project's own
  // repository, whose Git host must never see the key.
  const eigenpalGit = sourceRepositoryFromRemoteUrl(remoteUrl);
  if (!eigenpalGit)
    throw new CliError(
      'conflict',
      'This EigenPal installation has no EigenPal Git, where local source is uploaded as a draft (Helm installs do not include it). Push a branch instead: EigenPal builds a preview of it.',
      {
        hint: 'Run the preview with `eigenpal run <automation>@<branch>`, or what is live with `eigenpal run <automation>@live`.',
        next: ['git push', 'eigenpal status'],
      }
    );
  if (!previous) {
    const initUrl = new URL(remoteUrl);
    initUrl.pathname = initUrl.pathname.replace(
      /\/projects\/[^/]+$/,
      `/init/orgs/${eigenpalGit.gitRepositoryPath}`
    );
    const initialized = await sayingWhenUnanswered(initUrl, null, () =>
      fetchNamingUrl(initUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}` },
      })
    );
    await initialized.body?.cancel();
    if (!initialized.ok)
      throw new AgentDraftError(
        `Could not initialize the draft repository at ${describeUrl(initUrl)} (HTTP ${initialized.status}).`
      );
  }
  const identity = await resolveGitAuthorIdentity(config);
  const snapshot = snapshotWorkingTreeWithTree(root, identity, previous, workflowDirs);
  const branch = `${DRAFT_REF_PREFIX}${draftName(identity.email)}-${createHash('sha256').update(`${root}:${uploadSession}`).digest('hex').slice(0, 12)}${channel ? `-${channel}` : ''}`;
  if (previous && snapshot.commit === previous.commit) return { ...previous, reused: true };
  const { commit, tree } = snapshot;
  // Only this process writes its branch, so the push overwrites it without a lease.
  const push = pushRefs(root, remoteUrl, gitBootstrapAuthEnv(config, {}, remoteUrl), [
    { source: commit, ref: branch },
  ]);
  if (!push.ok) throw new AgentDraftError(`Could not upload the draft: ${push.message}`);
  return { commit, branch, tree, reused: false };
}
