import { z } from 'zod';

/**
 * Pull request previews: a CI deploy (0.x CLI) uploads the workflows a pull
 * (or merge) request changes as private previews, one per workflow per
 * request, so every push to the request refreshes the same preview.
 *
 * A preview is identified by its key, `<provider>:<host>/<project>#<number>`
 * (for example `github:github.com/acme/workflows#12`). The key is not a
 * secret: it names the request, and access to the preview goes through the
 * usual workflow access checks.
 */

export const PULL_REQUEST_PROVIDERS = ['github', 'gitlab'] as const;
export type PullRequestProvider = (typeof PULL_REQUEST_PROVIDERS)[number];

const KEY_PATTERN = /^(github|gitlab):([a-z0-9.-]+(?::\d+)?)\/([^\s#]{1,400})#([1-9]\d{0,9})$/i;

export const PullRequestPreviewKeySchema = z
  .string()
  .max(512)
  .regex(KEY_PATTERN, 'Expected <github|gitlab>:<host>/<project>#<number>.');

export const PullRequestPreviewSchema = z
  .strictObject({
    key: PullRequestPreviewKeySchema,
    /**
     * Browser link to the pull or merge request: https, on the host and
     * project the key names (Studio links to it, so it must not point
     * anywhere else).
     */
    url: z.string().max(2048).url(),
  })
  .superRefine((preview, ctx) => {
    if (!pullRequestUrlMatchesKey(preview))
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message:
          'Expected the https link of the request the key names (https://<host>/<project>/pull/<number> on GitHub, https://<host>/<project>/-/merge_requests/<number> on GitLab).',
      });
  });
export type PullRequestPreview = z.infer<typeof PullRequestPreviewSchema>;

export function pullRequestPreviewKey(input: {
  provider: PullRequestProvider;
  host: string;
  project: string;
  number: number;
}): string {
  return `${input.provider}:${input.host.toLowerCase()}/${input.project}#${input.number}`;
}

export function parsePullRequestPreviewKey(
  key: string
): { provider: PullRequestProvider; host: string; project: string; number: number } | null {
  const match = KEY_PATTERN.exec(key);
  if (!match) return null;
  return {
    provider: match[1]!.toLowerCase() as PullRequestProvider,
    host: match[2]!.toLowerCase(),
    project: match[3]!,
    number: Number(match[4]),
  };
}

/** "PR #12" on GitHub, "MR !12" on GitLab, as each host names its requests. */
export function pullRequestLabel(provider: PullRequestProvider, number: number): string {
  return provider === 'gitlab' ? `MR !${number}` : `PR #${number}`;
}

/** The label of a preview key, or null for a key that is not one. */
export function pullRequestPreviewLabel(key: string): string | null {
  const parsed = parsePullRequestPreviewKey(key);
  return parsed ? pullRequestLabel(parsed.provider, parsed.number) : null;
}

/** Whether `url` is the https link of the very request `key` names. */
export function pullRequestUrlMatchesKey(preview: { key: string; url: string }): boolean {
  const parsed = parsePullRequestPreviewKey(preview.key);
  if (!parsed) return false;
  let url: URL;
  try {
    url = new URL(preview.url);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.host.toLowerCase() !== parsed.host) return false;
  const path = url.pathname.replace(/\/+$/, '').toLowerCase();
  const request =
    parsed.provider === 'gitlab' ? `-/merge_requests/${parsed.number}` : `pull/${parsed.number}`;
  return path === `/${parsed.project.toLowerCase()}/${request}`;
}
