# eigenpal experiments

Experiments started by `eigenpal eval`: list them, read the results by example, compare two and cancel one.

| Command                                                        | What it does                                                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `eigenpal experiments list`                                    | List experiments (runs of a dataset), newest first.                                                                   |
| `eigenpal experiments get <experiment>`                        | An experiment: passed and failed examples by field and evaluator.                                                     |
| `eigenpal experiments compare <experiment> <other-experiment>` | Compare an experiment (after) with a baseline (before): evaluator scores per example, and with --outputs the outputs. |
| `eigenpal experiments cancel <experiment>`                     | Cancel a running experiment.                                                                                          |

## eigenpal experiments list

List experiments (runs of a dataset), newest first.

A pull request check whose request was merged before its evals finished stops them, and the release scores the same content on the live versions. Those stopped experiments are left out; --all lists them too.

```text
eigenpal experiments list
```

### Examples

```bash
eigenpal experiments list
eigenpal experiments list --automation invoice-extraction
eigenpal experiments list --limit 5
eigenpal experiments list --all
```

### Flags

| Flag                      | Meaning                                   |
| ------------------------- | ----------------------------------------- |
| `--automation <name\|id>` | Only this automation, by name or id       |
| `--limit <n>`             | How many items (default 30, at most 100)  |
| `--cursor <token>`        | Continue a list where the last page ended |
| `--all`                   | Follow every page (up to 10,000 items)    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{id,automation,status,passed,failed,cancelled (stopped before they finished, not scored),total,source (live|draft|preview),startedAt,url}, nextCursor }
```

### Exit codes

| Code | Meaning                            |
| ---- | ---------------------------------- |
| 0    | listed                             |
| 4    | not signed in: eigenpal auth login |

Reads only; never asks.

See also: `eigenpal experiments get <experiment>`, `eigenpal eval <automation>`.

## eigenpal experiments get

An experiment: passed and failed examples by field and evaluator.

```text
eigenpal experiments get <experiment>
```

### Examples

```bash
eigenpal experiments get evb_41
eigenpal experiments get evb_41 --wait
eigenpal experiments get evb_41 --failed
eigenpal experiments get evb_41 --format csv --out results.csv
```

### Arguments

| Argument     | Meaning                             |
| ------------ | ----------------------------------- |
| `experiment` | Experiment id (evb\_...) (required) |

### Flags

| Flag                   | Meaning                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `--wait`               | Follow it to its end                                                     |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3 |
| `--failed`             | Only failed examples                                                     |
| `--format <json\|csv>` | Format of --out                                                          |
| `--out <path>`         | Write the results to this file, or - for stdout                          |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, status, checked, summary, ungraded, passed, failed, cancelled (stopped before they finished: not scored, not failed), total, note, evaluators[]{name,score} (mean over every example, also with --failed), shown (failed with --failed: examples lists only those), examples[]{name,outcome,score,failedBy,fields,evaluators[]{name,passed (false when an exact comparison found a difference; null when only the pass rule decides),score,label,rationale,reasons[] (the review routing check: what was routed wrong),differences[]{path,expected,actual},allowedExtraItems[]{path,extra} (extra array items accepted by the default items: at_least)},runId,runUrl} (by name), url }
```

### Exit codes

| Code | Meaning                                             |
| ---- | --------------------------------------------------- |
| 0    | shown                                               |
| 1    | with --wait: examples failed                        |
| 3    | with --wait: still running when the timeout ran out |
| 5    | no such experiment: eigenpal experiments list       |

Reads only; never asks.

See also: `eigenpal experiments compare <experiment> <other-experiment>`.

## eigenpal experiments compare

Compare an experiment (after) with a baseline (before): evaluator scores per example, and with --outputs the outputs.

The first experiment is the one checked, its values are `after`; the second is the baseline it is compared with, its values are `before` (as in `eigenpal runs compare`). An example is worse when its outcome dropped (passed, failed, errored) or an evaluator's score fell by more than --threshold, better when it rose; `eigenpal eval` judges its baseline the same way. Examples are matched by their dataset name, errored ones included: an example that passed before and errored now is worse. The JSON has the same keys with or without --outputs; `differences` of an example is null without it. Two experiments with no example in common compare nothing: exit 4, error code not_checked, the record in `result`.

```text
eigenpal experiments compare <experiment> <other-experiment>
```

### Examples

```bash
eigenpal experiments compare evb_41 evb_40
eigenpal experiments compare evb_41 evb_40 --outputs
eigenpal experiments compare evb_41 evb_40 --threshold 0.05 --exit-code
```

### Arguments

| Argument           | Meaning                                                                    |
| ------------------ | -------------------------------------------------------------------------- |
| `experiment`       | The experiment to check, usually the newer one (after) (required)          |
| `other-experiment` | The baseline to compare it with, usually the older one (before) (required) |

### Flags

| Flag              | Meaning                                                    |
| ----------------- | ---------------------------------------------------------- |
| `--outputs`       | Also compare the output of each example                    |
| `--threshold <n>` | A score change of at most n counts as the same (default 0) |
| `--exit-code`     | Exit 1 when an example got worse                           |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ after (the first experiment), before (the second, the baseline), compared (examples both ran), same, evaluators[]{name,before,after,delta}, examples[]{example,status (worse|better|changed|same),evaluators[]{name,before,after,delta},differences[]{path,before,after} (null without --outputs),outcome{before,after,error} (only when it changed)}, worse[], better[], onlyIn{after,before} }
```

### Exit codes

| Code | Meaning                                |
| ---- | -------------------------------------- |
| 0    | compared                               |
| 1    | with --exit-code: an example got worse |
| 4    | nothing compared: no example in common |
| 5    | no such experiment                     |

Reads only; never asks.

See also: `eigenpal experiments get <experiment>`.

## eigenpal experiments cancel

Cancel a running experiment.

```text
eigenpal experiments cancel <experiment>
```

### Examples

```bash
eigenpal experiments cancel evb_41 --yes
eigenpal experiments cancel evb_41 --dry-run
eigenpal experiments cancel evb_41 --yes --json
```

### Arguments

| Argument     | Meaning                             |
| ------------ | ----------------------------------- |
| `experiment` | Experiment id (evb\_...) (required) |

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

| Code | Meaning                        |
| ---- | ------------------------------ |
| 0    | cancelled                      |
| 2    | needs --yes without a terminal |
| 5    | no such experiment             |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal experiments list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
