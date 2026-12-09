# Change an automation without touching live

An automation is a folder in the project's Git repository. Nothing live changes until you release, so you can
edit, check and run as often as you like.

1. Get the source once: `eigenpal clone <project>` clones the repository where git puts it, ./<repository name> (git's default), and prints the project folder first (`path`; next[0] is `cd <path>`): that folder itself when the project is at the repository root, else its folder in it (./<repository>/<folder>).
   It installs the dependencies; `cd` to `path`. Outside a clone the record commands (`automations`,
   `runs`, `releases`, `variables`) still work with `--project <slug>`, but `check` and draft runs need the
   folder.
2. Work on a branch with a name nobody else uses: `git switch -c raise-approval-limit`. If `git push` is
   rejected because the branch already exists on the remote with other commits, pick another name; do not pull
   someone else's branch into yours. A push to the branch the project tracks (see `eigenpal status`) goes live
   in this environment without a release, so never push there yourself; a push to another branch does not.
   Only a new project's first commit reaches it directly (`eigenpal projects create` pushes it, and it goes live).
3. Edit the automation's `workflow.ts` (or an agent's `agent.ts`). `eigenpal automations get <automation>`
   shows its inputs, output and the variables it reads.
4. `eigenpal check <automation>` checks it the way the server build will.
5. `eigenpal run <automation> --input name=value` runs your local source as a draft and waits for the result;
   nothing live changes. Take the input names from `automations get`. `--example <name>` takes the input of a
   dataset example, and `eigenpal eval <automation>` grades your source on every dataset example.
6. Commit and push the branch. When it is ready, `eigenpal release patch` (or `minor`, `major`) puts it on the
   tracked branch, waits until it is live and tags it (`--dry-run` shows the plan first). `eigenpal promote` then opens the request into the next
   environment.

To run what is live instead of your source, name it `<automation>@live` in `run` or `eval` (`@1.4.0` or `@^1` for a release).
