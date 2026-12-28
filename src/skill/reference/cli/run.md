# eigenpal run

Run an automation and wait for the result. In a project folder the local source runs as a draft; nothing live changes.

It waits until the run ends: seconds for code steps, often a minute or more with AI steps on documents. Without a terminal stdout is the one JSON document at the end, and a wait over 10s writes one `waiting: ...` line to stderr (then every 30s), so it is not a stall. --no-wait returns the run at once; `eigenpal runs get <run> --wait` follows it. A run that stops for a person (a review step) ends the wait too, with exit 0 and status `waiting`, not `succeeded`: it is not finished. A script checks `status`, not only the exit code; piped, a `waiting:` line on stderr says so. The inputs and a ready command: `eigenpal automations get <automation>`. A pushed branch other than the production branch builds a preview; run it before merging with @<branch> or @<commit> of its newest build (`eigenpal status` lists the previews).

```text
eigenpal run [<project>/]<automation>[@<version|range|live|branch|commit>] [file]
```

## Examples

```bash
eigenpal run invoice-extraction ./samples/inv-001.pdf
eigenpal run payment-review --input amount=7200 --input approved=true --input beneficiary="Example supplier"
eigenpal run payment-review --input @case.json
eigenpal run payment-review --example over-limit-eur
eigenpal run invoice-extraction@feature/new-vendor ./samples/inv-001.pdf
```

## Arguments

| Argument     | Meaning                                                                                                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `automation` | Name, path or id; <project>/<automation> for another project. Optionally @<version>: @live (what is live, not the local source), @1.2.3, @^1, @<commit> (7 or more characters) or @<branch> (the preview of a pushed branch) (required) |
| `file`       | The document to run on (for an automation with one file input), or a JSON file whose keys are the automation's inputs (the whole input, as --input @<file>; a dataset example's input.json works)                                       |

## Flags

| Flag                                   | Meaning                                                                                                                                                                                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--input <name=value\|json\|@file\|->` | One input as name=value (repeatable), or the whole input as JSON, @file or -. A file input takes a path (repeat it for a list of files); for any other input @path reads the value from that file, so text that starts with @ goes in JSON: --input '{"name": "@text"}' |
| `--example <name>`                     | Use the input of dataset/<name>/ (no grading: that is eval)                                                                                                                                                                                                             |
| `--tag <tag>`                          | Tag the run (repeatable)                                                                                                                                                                                                                                                |
| `--jsonl`                              | Stream events as JSON lines, the run itself last                                                                                                                                                                                                                        |
| `--no-wait`                            | Return as soon as it is started (--no-wait)                                                                                                                                                                                                                             |
| `--timeout <duration>`                 | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3                                                                                                                                                                                                |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, kind, project, source, version (null when what ran has no release number: see commit), commit (the project commit that ran), trigger (what started it: api, cli, eval, workflow, ...), parentRunId (the run whose step started this one; null for a top-level run), status, waitingFor, startedAt, endedAt, queuedMs, buildMs, buildQueuedMs, reviewWaitMs (how long people held the run at a review), durationMs, stepsMs, input (null when the server does not send it; a file in it is {"$file": "input/<path>"}, stored with the run: eigenpal runs download <run> input/<path> saves it), output, error{code,statusCode (the status a fail step ended the run with, what $error.code is compared with),reason (the business reason code the fail step gave; null when it gave none),details (the data it gave beside it; may hold document data),message,step,model,provider,upstream}, steps[] (in workflow order: a block before its steps, loop items by index; childRunId names the run an invoke step started; attempts, when over 1, says how often the step was tried), files[], review{id,status,step,reviewer,decidedAt,reason,url} (the waiting review, else the last one decided; null if none), tags[], rerunOf (runs rerun: the run it reran; else null), url, next[] }
```

## Exit codes

| Code | Meaning                                                                                                                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | succeeded, or stopped for a person (a review step): status waiting, waitingFor names the review, or says that this key cannot open it, and the run carries on once it is done (next opens the review when it can be opened, then follows the run) |
| 1    | the run failed; every step's output: eigenpal runs get <run> --full                                                                                                                                                                               |
| 2    | bad input: eigenpal automations get <automation>                                                                                                                                                                                                  |
| 3    | still running: eigenpal runs get <run> --wait                                                                                                                                                                                                     |
| 4    | not signed in: eigenpal auth login                                                                                                                                                                                                                |
| 5    | no such automation: eigenpal automations list; or @<branch> has no preview because its commit is already live (not_found): next[0] runs <automation>@live                                                                                         |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal automations get <automation>`, `eigenpal runs get <run>`, `eigenpal eval <automation>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
