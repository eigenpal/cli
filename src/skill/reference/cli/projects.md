# eigenpal projects

The projects you can open.

| Command                           | What it does                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| `eigenpal projects create [name]` | Create a project from a GitHub or GitLab repository (in a clone, link the clone too). |
| `eigenpal projects list`          | The projects you can open.                                                            |

## eigenpal projects create

Create a project from a GitHub or GitLab repository (in a clone, link the clone too).

The way from a GitHub or GitLab repository to a project: clone it, run `eigenpal init` in the clone (it writes the project files), commit, then `eigenpal projects create`. In a clone the repository comes from the origin and the folder from where eigenpal.config.ts sits; outside one, name them with --repo and --dir. EigenPal builds a project from its production branch (--branch, default the repository's default branch), so that branch must hold eigenpal.config.ts: when it does not yet and your commit follows it (a new repository, or main checked out), the command pushes your commit there first and says so; --no-push only says what to push. A production branch that takes changes only through pull requests (a protected main, a ruleset) refuses that push: the command then pushes your commit to a branch (the one checked out, else eigenpal/add-<name>: check out a branch of your own first to choose the name), and EigenPal opens a pull request from it into the production branch and merges it through the organization's GitHub App or GitLab connection when the branch rules allow; a rule that needs an approval answers approval_required with the request, and once a person merged it, running this again creates the project. EigenPal merges that pull request with a merge commit where the repository allows one. After the create the clone's branch is brought in line with the production branch (history: fast-forwarded, or merged without a file change where the host squashed it) and pushed, so your first release from it merges cleanly; when that is not possible the output warns (history_diverged) and next holds the commands. --dry-run says when the branch is protected. EigenPal reaches the repository through the organization's GitHub App or GitLab connection (Settings > Git providers); importing a repository is for owners and admins. After the create the clone is linked (`eigenpal link`) and the first build of the production branch starts. The production branch is the live one: that first build goes live without a release, with every workflow and agent the commit holds, and has no release number (`eigenpal releases list` stays empty until your first `eigenpal release`, 1.0.0), so commit only what should be live (the starter is an example you may delete). So it first shows what goes live and asks (--yes answers, --dry-run only shows it): the workflows and agents of the commit that goes live (commit), never the working tree; uncommitted or untracked files are left out and named (leftOut, warning uncommitted_left_out), and committed files the .gitignore keeps out, such as node_modules, are named so you can remove them first (ignored, warning ignored_files_committed). Its dataset examples run once as the eval baseline (a workflow that reads project variables not set yet runs them at the first build after they are set; until then every pull request case must pass). After that, ship changes from a branch with `eigenpal release`.

```text
eigenpal projects create [name]
```

### Examples

```bash
eigenpal projects create --dry-run
eigenpal projects create invoices --yes
eigenpal projects create invoices --repo acme/automations --dir invoices --yes
```

### Arguments

| Argument | Meaning                                                                               |
| -------- | ------------------------------------------------------------------------------------- |
| `name`   | Project name (default: the name in the project's package.json, else the repository's) |

### Flags

| Flag                  | Meaning                                                                            |
| --------------------- | ---------------------------------------------------------------------------------- |
| `--repo <owner/name>` | The repository (default: the origin of this clone); a URL works too                |
| `--dir <folder>`      | The folder in the repository that holds eigenpal.config.ts (default: this project) |
| `--branch <branch>`   | The production branch (default: the repository's default branch)                   |
| `--no-push`           | Never push: only say what the production branch is missing                         |
| `--dry-run`           | Show the plan, change nothing, exit 0                                              |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ project, id, repository, rootDirectory, trackedBranch, pushed, fromBranch, request, live, linked, history{state,branch,pushed,message,next[]}, note, url, changed, next[] }
```

### Exit codes

| Code | Meaning                                                                                                                                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | created (and the clone linked), or --dry-run showed what goes live                                                                                                                       |
| 1    | the push to the production branch failed (git_failed): run the push in next to see why                                                                                                   |
| 2    | no repository to create it from, a bad name (name it with --repo), or it needs --yes                                                                                                     |
| 4    | not signed in, or your role cannot import a repository (owners and admins can)                                                                                                           |
| 5    | no Git connection of the organization reaches the repository: see the message                                                                                                            |
| 6    | the name or folder is taken, the production branch lacks the project and the command may not push it, or its rules need a person to merge the pull request (approval_required): see next |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal init [name]`, `eigenpal link`, `eigenpal status`.

## eigenpal projects list

The projects you can open.

```text
eigenpal projects list
```

### Examples

```bash
eigenpal projects list
eigenpal projects list --env prod
eigenpal projects list --all
```

### Flags

| Flag               | Meaning                                   |
| ------------------ | ----------------------------------------- |
| `--limit <n>`      | How many items (default 30, at most 100)  |
| `--cursor <token>` | Continue a list where the last page ended |
| `--all`            | Follow every page (up to 10,000 items)    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{slug,id,provider,repository,trackedBranch,access,archived,url}, nextCursor }
```

### Exit codes

| Code | Meaning                            |
| ---- | ---------------------------------- |
| 0    | listed                             |
| 4    | not signed in: eigenpal auth login |

Reads only; never asks.

See also: `eigenpal clone <project>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
