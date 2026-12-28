# Debugging a failing automation

Four commands cover most cases:

```bash
eigenpal runs get <run>                  # status, output, error, step summary, files
eigenpal runs get <run> --step <name>    # one step's input, output, error and timings
eigenpal runs logs <run>                 # the log, step by step
eigenpal runs compare <run> <other-run>  # outputs and steps of two runs side by side
```

Output is JSON when stdout is not a terminal; add `--no-json` for a person.

## 1. Find or reproduce the failure

A failure that already happened:

```bash
eigenpal runs list --automation invoice-extraction --status failed --limit 5
eigenpal runs get <run>
```

Reproduce it on the local source (a draft; nothing live changes):

```bash
eigenpal run invoice-extraction --example eur-invoice
eigenpal run invoice-extraction ./samples/inv-001.pdf
eigenpal run invoice-extraction@live --example eur-invoice    # what is live
```

`run` waits for the end. A failed run exits 1 and prints the run with its
`error`; `next` names the command that shows more. When the wait runs out it
exits 3: follow the run with `eigenpal runs get <run> --wait`, never start it
again.

Before running anything, `eigenpal check` finds most mistakes locally: type
errors, selectors that call the network, unknown step types, invalid dataset
examples. Every diagnostic has a file, a line and a hint.

## 2. Read the run

`eigenpal runs get <run>` returns:

- `id`, `automation`, `kind`, `source` (`draft` or `live`), `version`
- `status`: `queued`, `running`, `waiting`, `succeeded`, `failed` or `cancelled`
- `startedAt`, `endedAt`, `durationMs`
- `output`: the final value (partial when it failed)
- `error`: `{ code, message, step }` when it failed
- `steps[]`: `{ name, status, durationMs }` per step; `--full` adds each step's output
- `files[]`: output files (`eigenpal runs download <run>` fetches them)
- `review`: the task when a person must act (`eigenpal reviews get <task>`)
- `url`: the run in Studio

```bash
eigenpal runs get <run> | jq '.steps[] | select(.status == "failed")'
eigenpal runs get <run> --step extract | jq '.steps[0].output'
eigenpal runs get <run> --full | jq '.steps[] | {name, status}'
eigenpal runs logs <run> --out trace.jsonl                     # the raw trace as JSON lines
```

## 3. Common failure modes

### `validation_failed` on a step input

A step received an input that does not match its schema. Usually the step
before it returned another shape than expected. Read that step's output with
`--step`, then fix the selector or the schema. The settings of every step type:
`eigenpal docs read reference/step-types`.

### A selector that does too much

Selectors (`input:`, `when:`, `items:`, `.output()`) only compute. Network
calls, time and randomness belong in a `code` step. `eigenpal check` names the
line.

### `code` step limits

A `code` step runs in a sandbox with a time and memory limit. Most timeouts are
loops that never end; split heavy work into steps.

### Flaky `llmJudge` scores

LLM-judge scores vary. Pick one current model (`eigenpal models list`), keep its
reasoning effort fixed, judge one thing per evaluator and compare several
experiments. Set temperature only when the model supports it.

### Missing variables

`eigenpal check --connected` lists the variables a step needs that the server
does not have. Set a secret with `eigenpal variables set NAME @value.txt --secret`.

A draft or preview run (`eigenpal run`, `eigenpal dev`, `name@branch`) that is
refused or fails with `env_var_live_only` reads a secret only released runs may
read. Ask whoever may release the project to allow it for drafts, for a test
credential only: "Available to drafts" on the Variables page, or
`eigenpal variables set NAME --drafts --scope <organization|project>` with the
scope the error names (no value: the stored one stays). Otherwise release and
run the released version. When the message says a run above it has been
deleted, do not open the secret to drafts: start a new run.

## 4. Compare two runs

```bash
eigenpal runs compare <run> <other-run>
eigenpal runs compare <run> <other-run> --step extract --ignore-dates
eigenpal runs compare <run> <other-run> --exit-code     # exit 1 when they differ
```

Spreadsheet outputs are compared by their cell content (headers, typed rows,
sheet order), not their bytes.

## 5. Cancel a run

```bash
eigenpal runs cancel <run> --dry-run
eigenpal runs cancel <run> --yes
```

The run stops within a few seconds. A step that is still running is told to
stop; if it has not stopped after 10 seconds, the run is cancelled anyway.
Cancelling a run that already ended answers `changed: false`.

## 6. Experiments

```bash
eigenpal eval invoice-extraction                      # waits, reports failed examples by field
eigenpal experiments get <experiment> --failed
eigenpal experiments get <experiment> --format csv --out results.csv
eigenpal experiments compare <experiment> <other-experiment>
eigenpal experiments compare <experiment> <other-experiment> --exit-code
eigenpal experiments compare <experiment> <other-experiment> --outputs
```

`compare` shows the score per example and evaluator, before and after, and
lists what got worse. `fields` names each field that `exactDiff` finds wrong now
and right before (`broke`) or the other way round (`fixed`), with its examples; an
example can break a field without a lower score. `--threshold <n>` does not count a
score change of at most n as worse or better (without it only a model judge's change of
at most 0.05 is ignored, because a judge moves a little on every run), and `--exit-code` exits 1 when an example got worse.
`--outputs` compares the outputs instead of the scores.

## 7. Connection or sign-in

`eigenpal status` tells the two apart. `server.reachable: false` is a
connection problem: the URL is wrong (`--base-url`, `EIGENPAL_BASE_URL`), the
server is down, or the network blocks it. `not_signed_in` or `key_rejected`
(exit 4) is a sign-in problem: `eigenpal auth login`, or set
`EIGENPAL_API_KEY`. `eigenpal auth list` shows the saved sign-ins.

## 8. Fake a flaky step in evals

When a step calls an unreliable system, give the example's `meta.json` the step
output to use instead:

```json
{
  "overrides": {
    "steps": {
      "<stepName>": { "status": "ok" }
    }
  }
}
```

During `eigenpal eval` the step returns that value without running. Commit the
change; `eval` reads the local folder, uncommitted changes included.
