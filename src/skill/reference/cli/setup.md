# eigenpal setup

Make the repository run `eigenpal check` before every push and on every pull or merge request.

Adds a pre-push hook, a CI job (GitHub Actions, GitLab CI) and a lint script when the project has none. The hook goes next to what the repository already uses (husky, lefthook, pre-commit, core.hooksPath or .git/hooks) and never replaces a step of theirs; a second run changes nothing. `eigenpal check` type-checks the project and runs its lint script. CI installs from NPM_REGISTRY when that CI variable is set (--registry sets its default).

```text
eigenpal setup
```

## Examples

```bash
eigenpal setup
eigenpal setup --dry-run
eigenpal setup --ci gitlab --registry https://nexus.example.com/repository/npm/
eigenpal setup --ci none --no-lint
```

## Flags

| Flag                                | Meaning                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------- |
| `--no-hooks`                        | Leave the Git hooks alone                                                 |
| `--ci <github\|gitlab\|both\|none>` | The CI to write (default: the origin's host, both when it is neither)     |
| `--no-lint`                         | Add no lint script or lint config                                         |
| `--registry <url>`                  | The npm registry CI installs from by default (a private one, for example) |
| `--dry-run`                         | Show the plan, change nothing, exit 0                                     |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ root (the repository root), projectDir (the project folder in it, . at the root), hookManager (husky, lefthook, pre-commit, hooks-path, git; null with --no-hooks), ci[], applied (false with --dry-run), changes[]{file,action,message} (action: create, update or unchanged), manual[] (what setup left to you: a hook it may not edit, with the line to add), changed, next[] }
```

## Exit codes

| Code | Meaning                                                             |
| ---- | ------------------------------------------------------------------- |
| 0    | set up, or already set up (also --dry-run)                          |
| 2    | bad flag value: eigenpal setup --help                               |
| 5    | not in a project: cd into one                                       |
| 6    | the project is not in a Git repository: git init, then run it again |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal check`, `eigenpal init [name]`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
