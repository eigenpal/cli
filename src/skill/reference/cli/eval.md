# eigenpal eval

Run the dataset as an experiment; report what failed. Nothing live changes.

Runs every dataset example over the local source (or, with @live or @<version>, what is live or a release; with @<branch> or @<commit>, the preview of a pushed branch, on its own examples) and reports passed and failed examples by field and evaluator. An example is only checked when the automation has an evaluator (.defineEvaluator and .defineEvalPass after .output(...) in a workflow.ts, after createAgent({ ... }) in an agent.ts, after createParser({ ... }) or createExtractor({ ... }) in a parser.ts or extractor.ts); without one, eval runs the examples, compares nothing, and fails with exit 4, error code not_checked: the message (first line) is "Nothing was checked: <automation> has no evaluator", next[0] the exact edit (the two calls, where they go and the absolute path of its file), next[1] the eval to rerun, and `result` the result with the examples that ran (status not_checked, checked false). No examples (or with @live none live yet, with @<branch> none pushed to that branch) is not_checked too ("has no examples", "has no live examples", "has no examples at <branch>"). An @<branch> eval of an agent runs the examples pushed to that branch, also before the agent was ever released. Where it finds no local source of the automation (outside a project folder, in a folder without it, or when --project names a project the folder is not linked to), it evaluates what is live and says so before it starts (stderr, and `evaluates_live` in `warnings`). `summary` is the one line to read first. When the wait runs out (exit 3), next follows the experiment by its id. Piped, a `waiting:` line names the experiment as soon as it starts; stopping the command (Ctrl+C, a timeout) leaves the experiment running and says how to follow it (`eigenpal experiments get <experiment> --wait`) or stop it (`eigenpal experiments cancel <experiment> --yes`).

```text
eigenpal eval <automation>[@<version|range|live|branch|commit>]
```

## Examples

```bash
eigenpal eval invoice-extraction
eigenpal eval payment-review --example over-limit-eur
eigenpal eval invoice-extraction@feature/new-vendor
eigenpal eval invoice-extraction@live --no-wait
eigenpal eval invoice-extraction@1.4.0 --progress ndjson > result.json
```

## Arguments

| Argument     | Meaning                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `automation` | Name, path or id. Optionally @<version>: @live (what is live, not the local source), @1.2.3, @^1, @<commit> (7 or more characters) or @<branch> (the preview of a pushed branch) (required) |

## Flags

| Flag                        | Meaning                                                                                                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--example <name>`          | Only these examples (default: every example)                                                                                                                                                                                         |
| `--concurrency <n>`         | Examples at once (default 5)                                                                                                                                                                                                         |
| `--baseline <experiment>`   | Compare with this experiment (default: the newest succeeded experiment of what was live)                                                                                                                                             |
| `--progress <text\|ndjson>` | How progress goes to stderr while the eval runs (default text). ndjson: one JSON object per line ({"event":"started"\|"progress"\|"waiting"\|"note", "at", ...}), for an agent that follows a long eval; stdout stays the one result |
| `--no-wait`                 | Return as soon as it is started (--no-wait)                                                                                                                                                                                          |
| `--timeout <duration>`      | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3                                                                                                                                                             |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, status, checked, summary, ungraded, passed, failed, total, note, suspicions[] (a field wrong the same way in many examples, as in experiments get: check the expected values first), examples[], source (live, draft or preview), preview{branch,pullRequest,commit} (what a preview eval ran; null otherwise), baseline, url, next[] }
```

## Exit codes

| Code | Meaning                                                                                                                                                                |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | the examples were checked and none failed                                                                                                                              |
| 1    | examples failed: eigenpal experiments get <experiment> --failed                                                                                                        |
| 3    | still running: eigenpal experiments get <experiment> --wait                                                                                                            |
| 4    | nothing was checked (not_checked): no evaluator (next[0] is the edit that adds it), no examples (next[0] says where to add one); or not signed in: eigenpal auth login |
| 5    | no such automation: eigenpal automations list; or @<branch> has no preview because its commit is already live (not_found): next[0] runs <automation>@live              |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal experiments list`, `eigenpal check`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
