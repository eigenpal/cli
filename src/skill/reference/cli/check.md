# eigenpal check

Check the project the way the server build will. Changes nothing unless --fix.

Typecheck, lint, the workflow graph, dataset folders and everything the server build would refuse. Exit 1 on an error; warnings do not fail. With automation names it reports those automations and the checks of the whole project (typecheck, lint, dependencies), which every automation needs; `automations` and `scope` say what was checked.

```text
eigenpal check [automation...]
```

## Examples

```bash
eigenpal check
eigenpal check payment-review
eigenpal check --fix
eigenpal check --connected --tests
```

## Arguments

| Argument     | Meaning                               |
| ------------ | ------------------------------------- |
| `automation` | Only these automations (default: all) |

## Flags

| Flag          | Meaning                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------- |
| `--connected` | Also check modules, variables, models, environments and invoked automations on the server |
| `--tests`     | Also run the project's test script                                                        |
| `--fix`       | Apply the mechanical fixes and report what changed                                        |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ ok, automations[], queues[] (the project's verification queues, always checked), scope, errorCount, warningCount, diagnostics[]{severity,code,file,line,column,automation,message,hint,fixable,next[]}, fixed[]{file,message}, notChecked[] (every automation, when the dependencies are not installed; else empty), tests{status,summary} (with --tests: passed, failed or skipped, and the test runner's own count; null without --tests), next[] (after --fix wrote files: git add them) }
```

## Exit codes

| Code | Meaning                                                                         |
| ---- | ------------------------------------------------------------------------------- |
| 0    | no errors (warnings do not fail)                                                |
| 1    | errors found: fix the diagnostics, run again                                    |
| 4    | not signed in (only with --connected): eigenpal auth login                      |
| 5    | not in a project, or no such automation: cd into one, eigenpal automations list |

Reads only; never asks.

See also: `eigenpal run <automation>`, `eigenpal eval <automation>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
