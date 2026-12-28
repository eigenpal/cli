# eigenpal runs

Runs of automations: list them, read one, follow its log, download its files, cancel, rerun and compare.

| Command                                                        | What it does                                                                                         |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `eigenpal runs list`                                           | List runs, newest first by when each was created.                                                    |
| `eigenpal runs get <run>`                                      | A run: its status, output, error and a step summary.                                                 |
| `eigenpal runs logs <run>`                                     | Print the log of a run, as text (or JSON lines with --out).                                          |
| `eigenpal runs download <run> [path...]`                       | Download the output files of a run (all of them without paths), or an input file by its input/ path. |
| `eigenpal runs evidence <run>`                                 | Download lineage, a parsed document or a rendered PDF from a run.                                    |
| `eigenpal runs cancel <run>`                                   | Cancel a queued, running or waiting run and the runs it started.                                     |
| `eigenpal runs rerun <run>[@<version\|range\|live\|original>]` | Run the same input again, on what is live or another version.                                        |
| `eigenpal runs compare <run> <other-run>`                      | Compare the outputs and steps of two runs.                                                           |

## eigenpal runs list

List runs, newest first by when each was created.

Every run you can see in the project (in a clone, or with --project; else in every project you can open), newest first by when each run was created (CREATED; a run that waited for a build or a worker starts later), over all of its history (--since and --until narrow it): live runs and your own draft runs (`eigenpal run` in a clone; other people's drafts are private to them). Runs another run started (an agent or sub-workflow a step invoked) are left out: `eigenpal runs get <run>` lists them, and --automation <name> keeps one automation's runs, those included (for a workflow other workflows run as a step, also the runs that ran it inside their own); in a clone that also finds an automation that was never released, by its draft runs.

```text
eigenpal runs list
```

### Examples

```bash
eigenpal runs list
eigenpal runs list --automation invoice-extraction --status failed
eigenpal runs list --since 2h --limit 10
eigenpal runs list --experiment evb_41 --all
```

### Flags

| Flag                       | Meaning                                               |
| -------------------------- | ----------------------------------------------------- |
| `--automation <name\|id>`  | Only this automation, by name or id                   |
| `--status <status>`        | Only runs in this status                              |
| `--kind <kind>`            | Only runs of this kind of automation                  |
| `--since <duration\|date>` | Started after: 2h, 7d or an ISO date                  |
| `--until <date>`           | Started before this ISO date                          |
| `--tag <tag>`              | Only runs with this tag (repeatable: any of the tags) |
| `--experiment <id>`        | Only runs of this experiment                          |
| `--example <name>`         | Only runs of this dataset example                     |
| `--limit <n>`              | How many items (default 30, at most 100)              |
| `--cursor <token>`         | Continue a list where the last page ended             |
| `--all`                    | Follow every page (up to 10,000 items)                |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{id,automation,project,kind (workflow, agent, parser or extractor),source (live, draft or preview),trigger (what started it: api, cli, eval, ...),parentRunId,status,createdAt (the order of the list),startedAt,durationMs (worked time, without queue and review waits),error{code,reason (the business reason code of a fail step, or null),step,message},url}, nextCursor }
```

### Exit codes

| Code | Meaning                            |
| ---- | ---------------------------------- |
| 0    | listed                             |
| 2    | bad filter value                   |
| 4    | not signed in: eigenpal auth login |

Reads only; never asks.

See also: `eigenpal runs get <run>`.

## eigenpal runs get

A run: its status, output, error and a step summary.

```text
eigenpal runs get <run>
```

### Examples

```bash
eigenpal runs get exec_8f2a
eigenpal runs get exec_8f2a --wait
eigenpal runs get exec_8f2a --step parse --step classify
eigenpal runs get exec_8f2a --full
```

### Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `run`    | Run id (run\_...) (required) |

### Flags

| Flag                   | Meaning                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------- |
| `--wait`               | Follow it to its end                                                               |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3           |
| `--step <name>`        | Only this step: its input, output, error and timings (repeat it for several steps) |
| `--full`               | Include step outputs                                                               |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, kind, project, source, version (null when what ran has no release number: see commit), commit (the project commit that ran), trigger (what started it: api, cli, eval, workflow, ...), parentRunId (the run whose step started this one; null for a top-level run), status, waitingFor, startedAt, endedAt, queuedMs, buildMs, buildQueuedMs, reviewWaitMs (how long people held the run at a review), durationMs, stepsMs, input (null when the server does not send it; a file in it is {"$file": "input/<path>"}, stored with the run: eigenpal runs download <run> input/<path> saves it), output, error{code,statusCode (the status a fail step ended the run with, what $error.code is compared with),reason (the business reason code the fail step gave; null when it gave none),details (the data it gave beside it; may hold document data),message,step,model,provider,upstream}, steps[] (in workflow order: a block before its steps, loop items by index; childRunId names the run an invoke step started; attempts, when over 1, says how often the step was tried), files[], review{id,status,step,reviewer,decidedAt,reason,url} (the waiting review, else the last one decided; null if none), tags[], rerunOf (runs rerun: the run it reran; else null), url, next[] }
```

### Exit codes

| Code | Meaning                                                  |
| ---- | -------------------------------------------------------- |
| 0    | shown (with --wait: it succeeded, or waits for a person) |
| 1    | with --wait: the run failed                              |
| 3    | with --wait: still running when the timeout ran out      |
| 5    | no such run: eigenpal runs list                          |

Reads only; never asks.

See also: `eigenpal runs logs <run>`, `eigenpal runs download <run>`, `eigenpal runs evidence <run>`.

## eigenpal runs logs

Print the log of a run, as text (or JSON lines with --out).

```text
eigenpal runs logs <run>
```

### Examples

```bash
eigenpal runs logs exec_8f2a
eigenpal runs logs exec_8f2a --follow
eigenpal runs logs exec_8f2a --out trace.jsonl
```

### Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `run`    | Run id (run\_...) (required) |

### Flags

| Flag           | Meaning                                       |
| -------------- | --------------------------------------------- |
| `--follow`     | Keep printing while it runs                   |
| `--out <path>` | Write the raw trace (JSON lines) to this file |

### Output

Printed as it is; `--json` wraps it.

```text
{ lines[] }
```

### Exit codes

| Code | Meaning                         |
| ---- | ------------------------------- |
| 0    | printed                         |
| 5    | no such run: eigenpal runs list |

Reads only; never asks.

See also: `eigenpal runs get <run>`.

## eigenpal runs download

Download the output files of a run (all of them without paths), or an input file by its input/ path.

Without paths it saves every output file. A file the run was started with shows in its input as {"$file": "input/<path>"}: a file stored with the run, not on your disk. Name that path to download it; it is saved under the same input/ path in the folder, so the reference names the saved file.

```text
eigenpal runs download <run> [path...]
```

### Examples

```bash
eigenpal runs download exec_8f2a
eigenpal runs download exec_8f2a offer/offer.docx --out ./out
eigenpal runs download exec_8f2a offer/offer.docx --out -
eigenpal runs download exec_8f2a input/contract/file_9c1d-contract.pdf
```

### Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `run`    | Run id (run\_...) (required) |
| `path`   | Only these files             |

### Flags

| Flag           | Meaning                                                       |
| -------------- | ------------------------------------------------------------- |
| `--out <path>` | Folder to write into (default ./runs/<run>/), or - for stdout |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, files[]{path,bytes,savedTo (absolute)} }
```

### Exit codes

| Code | Meaning                                      |
| ---- | -------------------------------------------- |
| 0    | downloaded                                   |
| 5    | no such run or file: eigenpal runs get <run> |

Reads only; never asks.

See also: `eigenpal runs get <run>`.

## eigenpal runs evidence

Download lineage, a parsed document or a rendered PDF from a run.

Copy the reference from the run output. Pass its artifactId and, for JSON, its sha256. The CLI checks the downloaded bytes before writing the file.

```text
eigenpal runs evidence <run>
```

### Examples

```bash
eigenpal runs evidence exec_8f2a --artifact-id "$ARTIFACT_ID" --sha256 "$SHA256" --out lineage.json
eigenpal runs evidence exec_8f2a --artifact-id "$PARSED_ID" --sha256 "$PARSED_SHA256" --out parsed.json
eigenpal runs evidence exec_8f2a --artifact-id "$PDF_ID" --out rendered.pdf
```

### Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `run`    | Run id (run\_...) (required) |

### Flags

| Flag                 | Meaning                                           |
| -------------------- | ------------------------------------------------- |
| `--artifact-id <id>` | The artifactId from the evidence reference        |
| `--sha256 <sha256>`  | SHA-256 from the reference (required for JSON)    |
| `--out <path>`       | Where to write: a file, a folder, or - for stdout |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, files[]{path,bytes,savedTo (absolute),sha256} }
```

### Exit codes

| Code | Meaning                                          |
| ---- | ------------------------------------------------ |
| 0    | downloaded                                       |
| 5    | no such run or evidence                          |
| 6    | the evidence does not match the supplied SHA-256 |

Reads only; never asks.

See also: `eigenpal runs get <run>`, `eigenpal verification submit <queue> <record>`.

## eigenpal runs cancel

Cancel a queued, running or waiting run and the runs it started.

```text
eigenpal runs cancel <run>
```

### Examples

```bash
eigenpal runs cancel exec_8f2a --yes
eigenpal runs cancel exec_8f2a --dry-run
eigenpal runs cancel exec_8f2a --yes --json
```

### Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `run`    | Run id (run\_...) (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, status, changed, url }
```

### Exit codes

| Code | Meaning                                                                   |
| ---- | ------------------------------------------------------------------------- |
| 0    | cancelled (changed false when it had ended and nothing below it was open) |
| 2    | needs --yes without a terminal                                            |
| 5    | no such run: eigenpal runs list                                           |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal runs get <run>`.

## eigenpal runs rerun

Run the same input again, on what is live or another version.

```text
eigenpal runs rerun <run>[@<version|range|live|original>]
```

### Examples

```bash
eigenpal runs rerun exec_8f2a
eigenpal runs rerun exec_8f2a@1.8.0
eigenpal runs rerun exec_8f2a@original
eigenpal runs rerun exec_8f2a --no-wait
```

### Arguments

| Argument | Meaning                                                                                                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run`    | The run id. Optionally @<version>: @live (default, except for a run of a draft or preview: @original), @original (the version it ran on), @1.8.0, @^1 or @<commit> (required) |

### Flags

| Flag                   | Meaning                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `--no-wait`            | Return as soon as it is started (--no-wait)                              |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, kind, project, source, version (null when what ran has no release number: see commit), commit (the project commit that ran), trigger (what started it: api, cli, eval, workflow, ...), parentRunId (the run whose step started this one; null for a top-level run), status, waitingFor, startedAt, endedAt, queuedMs, buildMs, buildQueuedMs, reviewWaitMs (how long people held the run at a review), durationMs, stepsMs, input (null when the server does not send it; a file in it is {"$file": "input/<path>"}, stored with the run: eigenpal runs download <run> input/<path> saves it), output, error{code,statusCode (the status a fail step ended the run with, what $error.code is compared with),reason (the business reason code the fail step gave; null when it gave none),details (the data it gave beside it; may hold document data),message,step,model,provider,upstream}, steps[] (in workflow order: a block before its steps, loop items by index; childRunId names the run an invoke step started; attempts, when over 1, says how often the step was tried), files[], review{id,status,step,reviewer,decidedAt,reason,url} (the waiting review, else the last one decided; null if none), tags[], rerunOf (runs rerun: the run it reran; else null), url, next[] }
```

### Exit codes

| Code | Meaning                                       |
| ---- | --------------------------------------------- |
| 0    | succeeded                                     |
| 1    | the new run failed                            |
| 3    | still running: eigenpal runs get <run> --wait |
| 5    | no such run: eigenpal runs list               |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal runs compare <run> <other-run>`.

## eigenpal runs compare

Compare the outputs and steps of two runs.

```text
eigenpal runs compare <run> <other-run>
```

### Examples

```bash
eigenpal runs compare exec_8f2a exec_7c1d
eigenpal runs compare exec_8f2a exec_7c1d --step parse
eigenpal runs compare exec_8f2a exec_7c1d --ignore-dates --exit-code
```

### Arguments

| Argument    | Meaning                            |
| ----------- | ---------------------------------- |
| `run`       | Run id (run\_...) (required)       |
| `other-run` | The run to compare with (required) |

### Flags

| Flag             | Meaning                      |
| ---------------- | ---------------------------- |
| `--step <name>`  | Compare only this step       |
| `--ignore-dates` | Ignore values that are dates |
| `--exit-code`    | Exit 1 when they differ      |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ run, otherRun, step, same, differences[]{path,before (other run),after (this run)} }
```

### Exit codes

| Code | Meaning                       |
| ---- | ----------------------------- |
| 0    | compared                      |
| 1    | with --exit-code: they differ |
| 5    | no such run                   |

Reads only; never asks.

See also: `eigenpal runs get <run>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
