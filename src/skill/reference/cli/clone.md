# eigenpal clone

Clone a project with plain git, set up sign-in and Git LFS, and link it.

`eigenpal clone <project>` clones the repository where git puts it, ./<repository name> (git's default), and prints the project folder first (`path`; next[0] is `cd <path>`): that folder itself when the project is at the repository root, else its folder in it (./<repository>/<folder>). Works for EigenPal Git, GitHub and GitLab projects; an EigenPal Git repository is named by id, so its folder is named after the project. In a repository that holds several projects only the root files and this project's folder are checked out (git sparse checkout); `otherProjects` names the others, not checked out. A folder that is already a clone of the repository is used as it is (exit 0, `changed: false`); one that does not check this project out refuses with the `git sparse-checkout add` that does. The folder may already hold coding agent files (.claude, .codex, .cursor, AGENTS.md, as `eigenpal skill install` writes them): they stay, untracked; where the repository has the same file, your version is kept and git shows it as a change (warning `kept_agent_files`). clone installs the dependencies of package.json with the lockfile's package manager, without install scripts (`npm ci --ignore-scripts`, as EigenPal builds a push; check, test and run do not need them, and locked-down machines block the programs they start): `--scripts` runs them and falls back to an install without them when that fails, `--no-install` skips the install. A failed install is a warning (`install_failed`) with the command to run: the clone itself stands. On EigenPal Git, later git pull and git push sign in through the CLI; GitHub and GitLab use your own Git credentials. git never waits on a prompt, and gives up after 60s without progress (EIGENPAL_GIT_STALL_SECONDS); a failed clone leaves no folder behind.

```text
eigenpal clone <project>
```

## Examples

```bash
eigenpal clone finance-ops
eigenpal clone prj_7Kq2mWx9
eigenpal clone https://github.com/acme/automations
eigenpal clone finance-ops --profile finance-dev
eigenpal clone finance-ops --no-install
```

## Arguments

| Argument  | Meaning                                                                                       |
| --------- | --------------------------------------------------------------------------------------------- |
| `project` | Project slug or id, or the URL of the GitHub or GitLab repository it is built from (required) |

## Flags

| Flag           | Meaning                                                          |
| -------------- | ---------------------------------------------------------------- |
| `--no-install` | Do not install the dependencies of package.json                  |
| `--scripts`    | Run the install scripts of the dependencies (skipped by default) |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ path, project, root, otherProjects[], repository, branch, gitLfs, dependencies{installed,command,skippedScripts[]}, skills[]{tool,path,state}, url, next[] }
```

## Exit codes

| Code | Meaning                                                                                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | cloned, or already cloned in that folder                                                                                                      |
| 1    | git clone failed or stalled (certificate, network): read the message and hint                                                                 |
| 4    | not signed in, or git has no credentials for the repository: follow the hint                                                                  |
| 5    | no such project: eigenpal projects list                                                                                                       |
| 6    | the folder holds other files or a clone that does not check this project out, the project is archived, or git-lfs is missing: follow the hint |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal link`, `eigenpal status`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
