# Release and promote

A release numbers what is live in an environment. Every workflow and agent of the project gets the number.
The environments of a project and what is live in each are in `eigenpal status`.

## Ship a change

1. Edit on a branch, `eigenpal check`, commit, `git push -u origin <branch>`. Never push to the tracked branch:
   a push there goes live at once, without a release. EigenPal Git refuses it only when your organization's
   release rules do not let you deploy; on GitHub and GitLab only the repository's own branch rules can (`eigenpal docs read guides/releases`, "Protect the tracked branch"). A push rejected because the
   branch exists on the server with other commits means the name is taken: switch to a new name, never pull the
   other branch into yours.
2. `eigenpal release patch --dry-run` shows the plan: the version, the commits it takes and the request it opens.
   The size is required: `patch` for a fix, `minor` for a new capability, `major` for a breaking change, or an
   exact `X.Y.Z`.
3. `eigenpal release patch --yes` (only when the user asked) opens the request into the tracked branch, builds the
   branch head (compile, type check, the `eigenpal check` rules), merges it once that build passed and the branch
   rules let you, waits until the build is live and tags it. A head that does not build is never merged: the release
   stops with `build_failed` and the first error (file and line), the request stays open and what is live does not
   change. The check `EigenPal / <project>` (its evals) is shown (`check` in the plan and the result), never waited
   for; a pending or failed check does not hold the release. So the build goes live before any eval scores it. On GitHub
   and GitLab the release's evals then score the live build (`eigenpal releases get <version>` shows them); on EigenPal
   Git none start by themselves. For scores before it is live,
   run `eigenpal eval <automation>@<branch>` on the pushed branch first.
4. Go on with the next change. The release lands your branch with a merge commit where the repository allows one,
   so the branch is in main's history and the next change can go on from it (the next release merges main into it
   first; to take main's commits now, run `git pull --no-rebase origin main`). Where the repository allows only
   squash merges, the release says so (`note`): the branch's own commits are not in main's history, so start the
   next change from the tracked branch: `git switch main && git pull && git switch -c <user>/<next>`.

```bash
eigenpal release patch --dry-run
eigenpal release minor --notes "Limit raised to 1,500" --yes
eigenpal releases list                           # LIVE says where each release is live
eigenpal releases get 1.8.0                      # commit, build, notes, changed automations, eval scores
```

## When release stops

- `approval_required` (exit 6): the branch rules leave merging to a person. Do not merge it yourself. Once a person
  merged it (that merge is the approval, whatever the check says), the same `eigenpal release patch` on the same
  branch numbers it.
- `build_failed` (exit 1): the branch head did not build, so nothing was merged and the request stays open; run
  `eigenpal check`, fix it on the same branch, push, release again. Rarely the commit merged on the tracked branch
  fails instead (the message names the tracked branch): fix it on a new branch.
- The tracked branch moved: `release` merges it into your branch itself, then lands it (`waited` says so;
  `git pull --no-rebase` before your next change: plain `git pull` stops on "divergent branches" when you
  committed meanwhile). Only a real conflict stops: `conflict` (exit 6) with the files; run its
  `next`: `git pull --no-rebase origin <tracked>`, resolve, commit, `git push`, the same `eigenpal release` again.
- Two counts, two names: `status` says how far your branch is `behindLive` (commits live in this environment that
  your branch lacks, counted in this project's folder); the release plan says how far it is `behindTracked`
  (commits on the tracked branch your branch lacks, any folder). `release` merges those itself.

## Promote and roll back

```bash
eigenpal promote 1.8.0 --to <environment> --dry-run
eigenpal promote 1.8.0 --to <environment> --yes
eigenpal rollback --env <environment> --dry-run
```

- `promote` runs from the first environment, with no sign-in to the target: it opens the request there and ends
  (exit 0, `note` gives its check). The plan names the jump (`jump`: the version live there now, the new one and
  the releases in between) and the older open request it closes (`closes`). Merging that request is the approval,
  a person's step: your part ends there. `--wait` follows it until live (exit 3 if nobody merged in time).
- `rollback` makes the previous live build live again in one environment.
- `@live` means what is live, not the newest release.
