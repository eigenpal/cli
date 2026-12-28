# eigenpal link

Link an existing clone to its project. The project is found from the Git origin when omitted.

```text
eigenpal link [project]
```

## Examples

```bash
eigenpal link
eigenpal link finance-ops
eigenpal link finance-ops --force --yes
```

## Arguments

| Argument  | Meaning                                           |
| --------- | ------------------------------------------------- |
| `project` | Project slug (default: found from the Git origin) |

## Flags

| Flag      | Meaning                  |
| --------- | ------------------------ |
| `--force` | Replace an existing link |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ project, path, repository, gitLfs, changed, url }
```

## Exit codes

| Code | Meaning                                                                        |
| ---- | ------------------------------------------------------------------------------ |
| 0    | linked                                                                         |
| 1    | the folder is not in a Git repository: eigenpal clone <project>                |
| 2    | --force needs --yes without a terminal                                         |
| 4    | not signed in: eigenpal auth login                                             |
| 5    | not in a project folder, or no project for this origin: eigenpal projects list |
| 6    | already linked to another project (add --force), or git-lfs is missing         |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal status`, `eigenpal clone <project>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
