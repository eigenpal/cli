# eigenpal init

Write a new project: files only in a GitHub or GitLab clone, else on EigenPal Git.

In a clone of a GitHub or GitLab repository it only writes the files, into the folder you are in (or --dir), next to what the repository holds, and needs no sign-in, and without --starter it writes the one-step blank starter (the first commit goes live as it is); the project is named after the folder of the clone (after the repository when the folder only repeats its name or is a generic one such as repo) unless you name it. A package.json the clone has is merged: what the project needs is added, and what it holds stays. Commit them, then `eigenpal projects create` pushes them to the production branch and creates the project. Elsewhere it creates the project on EigenPal Git, which EigenPal cloud and the single-node image have (a Helm install answers conflict: use a GitHub or GitLab clone there): without --no-remote it needs a sign-in, and nothing is written when the name is taken. It installs the EigenPal skill for the coding tools the project uses, and runs `eigenpal setup` without its lint step: a pre-push hook that runs `eigenpal check` and, in a GitHub or GitLab clone, the CI job that runs it on every pull or merge request.

```text
eigenpal init [name]
```

## Examples

```bash
eigenpal init finance-ops
eigenpal init --dir .
eigenpal init invoices --starter pdf-extraction
eigenpal init scratch --no-remote
```

## Arguments

| Argument | Meaning                                 |
| -------- | --------------------------------------- |
| `name`   | Project name (default: the folder name) |

## Flags

| Flag               | Meaning                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `--starter <name>` | The starter project (default: payment-review, or blank in a GitHub or GitLab clone); `eigenpal starters list` shows them |
| `--dir <dir>`      | Target folder (default ./<name>, or . without a name or in a GitHub or GitLab clone)                                     |
| `--no-remote`      | Only write files; do not create the project on EigenPal Git                                                              |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ project, path, repository, starter, skills[]{tool,path,state}, setup[]{file,action,message} (what `eigenpal setup` wrote: the pre-push hook, and CI in a GitHub or GitLab clone), url, changed, next[] }
```

## Exit codes

| Code | Meaning                                                                                   |
| ---- | ----------------------------------------------------------------------------------------- |
| 0    | created (or already set up)                                                               |
| 1    | the project was scaffolded but creating or pushing it failed: run the command in next     |
| 2    | bad name or starter: eigenpal starters list                                               |
| 4    | not signed in or not allowed: eigenpal auth login, or add --no-remote                     |
| 6    | the folder is not empty, the project exists, or this server has no EigenPal Git: see next |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal starters list`, `eigenpal clone <project>`, `eigenpal status`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
