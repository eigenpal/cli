# eigenpal release

Release this branch: it is built, merged only when the build passes (it never waits for evals), goes live and is tagged; on GitHub and GitLab its evals then score the live build.

The one way to ship a change: edit on a branch, `eigenpal check`, commit, `git push -u origin <branch>`, then `eigenpal release patch` on that branch (never push to the tracked branch yourself). On GitHub and GitLab it opens (or reuses) the request into the tracked branch, builds the branch head first (compile, type check and the `eigenpal check` rules, as `eigenpal check` runs them; a head built already is not built again) and merges it only when that build passed and the branch rules let you; a head that does not build is never merged: it stops with build_failed (exit 1), the first error with its file and line, the request left open and what is live unchanged. Then it waits until the build is live and tags the commit that landed it on the tracked branch (a merge commit where the repository allows one, so the branch shares its history and the next change can go on from it; where the repository allows only squash merges, a squash commit, and the next change starts from the tracked branch). It does not wait for evals: the build goes live before any eval scores it, and on GitHub and GitLab the evals of the release then score the live build. To see scores first, run `eigenpal eval <automation>@<branch>` before releasing. The project check EigenPal / <project> (its evals) is shown in the plan and the result (`check`: status, summary, commit, url) but never waited for, so a pending or failed check does not hold the release. Piped, stdout stays empty while it waits (stderr gets a `waiting: ...` line after 10s, then every 30s) and the final document lists what happened in `waited` (building the head, the build passed, merging, waiting until it is live). When the Git host is still preparing the request (status merging, waiting host; also while it lists the request at an older head than the branch, `request.head`), or runs a pipeline it requires before a merge (waiting pipeline), the server keeps trying. The server works on the release on its own once asked (a release operation): --no-wait, a timeout or Ctrl+C leaves it running, and the same command again follows the same release. When the branch rules leave merging to a person it stops with approval_required, the request URL and the rule or the reason the Git host gave (the plan warns of it up front): once a person merged it (that merge is the approval, whatever the check says), the server numbers it on its own, and the same command run again follows it at once. A commit that was released already answers that release (changed false) instead of numbering it twice. Then `eigenpal promote --to <environment>` from this environment ships the release on (no sign-in to the other environment; merging the promotion request there is its approval). When the tracked branch moved since the branch left it, release merges it into the branch first (as Update in Studio), says so in `waited`, then lands the new head; only a real conflict stops (conflict, exit 6, with the files and the commands to merge by hand). On the tracked branch itself it numbers what is live. The size is required, for the plan (--dry-run) too: patch for a fix, minor for a new capability, major for a breaking change, or the exact X.Y.Z; without one it exits 2 (missing_argument) and next holds the command with each size. The plan counts aheadOfTracked and behindTracked: the commits of the branch the tracked branch lacks, and the commits of the tracked branch (in any folder) the branch lacks, which release merges in itself. They differ from the behindLive of `eigenpal status`, which counts against the commit live in this environment. A dry run with uncommitted changes in the project folder still shows the plan, and plan.blockedBy says the release itself would be refused. Merged through a request, `commit` is the commit on the tracked branch (live and tagged): a squash commit that holds the files of request.head, or a merge commit that holds request.head itself; note says which. What the released build warned about is in warnings (code build_warning). When the tracked branch moved and changed the same files as the branch, the plan says so (warning release_conflicts, blockedBy conflict) before anything merges.

```text
eigenpal release <patch|minor|major|X.Y.Z>
```

## Examples

```bash
eigenpal release patch --dry-run
eigenpal release patch --yes
eigenpal release minor --notes "Limit raised to 7,500" --yes
eigenpal release 2.0.0 --notes @CHANGES.md --yes
eigenpal release patch --ref 9f8e7d6 --yes
```

## Arguments

| Argument  | Meaning                                                                               |
| --------- | ------------------------------------------------------------------------------------- |
| `version` | Required: patch (a fix), minor (a new capability), major (a breaking change) or X.Y.Z |

## Flags

| Flag                       | Meaning                                                                  |
| -------------------------- | ------------------------------------------------------------------------ |
| `--notes <text\|@file\|->` | Release notes: the text, @file to read a file, or - for stdin            |
| `--ref <commit>`           | Number a commit that is or was live here, instead of this branch         |
| `--dry-run`                | Show the plan, change nothing, exit 0                                    |
| `--no-wait`                | Return as soon as it is started (--no-wait)                              |
| `--timeout <duration>`     | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3 |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ version, project, commit, status, changed, request, check{name,status,summary,commit,url} (shown, never waited for), note (merged through a request: commit is the squash or merge commit, live and tagged), url, waited{durationMs,steps[]{atMs,message}}, next[] }
```

## Exit codes

| Code | Meaning                                                                                                                                                                                                                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | released (or the plan, with --dry-run; with --no-wait: merging or building)                                                                                                                                                                                                                                         |
| 1    | the build failed (the head before the merge: nothing merged, the request left open): eigenpal check                                                                                                                                                                                                                 |
| 2    | needs --yes without a terminal: read the plan, add --yes                                                                                                                                                                                                                                                            |
| 3    | still verifying, merging or building when the timeout ran out (commit names the commit it waits for): run the command in next                                                                                                                                                                                       |
| 4    | not allowed: ask an organization admin                                                                                                                                                                                                                                                                              |
| 6    | what is live changed after the plan was shown (nothing was released), uncommitted or unpushed work, a merge conflict with the tracked branch, a person must approve and merge the request, or the head or the landed commit was not built and live within 45 minutes (not_live, naming the commit): follow the hint |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal promote`, `eigenpal releases list`, `eigenpal status`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
