# Runs and reviews

Every run, draft or live, is in the run history of its project.

## Reading runs

```bash
eigenpal runs list --automation invoice-extraction --status failed --limit 10
# Status, output, error, step summary, files
eigenpal runs get <run>
# Input, output, error and timings of one step
eigenpal runs get <run> --step extract
# The output of every step
eigenpal runs get <run> --full
# Follow it to its end
eigenpal runs get <run> --wait
eigenpal runs logs <run> --follow
# The raw trace
eigenpal runs logs <run> --out trace.jsonl
eigenpal runs download <run> --out ./review/
eigenpal runs rerun <run>@1.4.0
eigenpal runs compare <run> <other-run> --ignore-dates
eigenpal runs cancel <run> --yes
```

- Run status is one of `queued`, `running`, `waiting`, `succeeded`, `failed`, `cancelled`. Ids carry their kind:
  runs `exec_...`, experiments `evb_...`, review tasks `hrt_...`, dataset reviews `dsr_...`.
- `runs list --automation <name>` lists the runs of that automation, your draft runs included.
- A failed AI step names its `model` and `provider`; when the provider answered with an error body, `error.upstream`
  holds it normalized: `{ provider, status, type, message }`.

## Waiting

`run`, `eval`, `release`, `rollback` and `runs rerun` wait by default; `runs get` and `experiments get` wait with
`--wait`. Without a terminal the result is the only stdout; a wait over 10s writes a `waiting: ...` line to stderr
every 30s. A draft is built first: the wait line says `waiting for a build slot, 3 ahead` or `building`. Then the
run waits for a worker (`queued`) and, when every code sandbox is busy, for a sandbox (still `running` on the
server, no step started); `waitingFor` says which: `queued: waiting for a worker`, `queued: waiting for a
sandbox`, `starting`, `running its steps`, or what a waiting run waits for: `a person` (a review), `another run it started` (an agent or a
workflow it invoked, with that run and whether it is queued or running), `a timer`, or `resuming` when the run
it waited for has just ended. When the wait runs out the result says it, exits 3 and
`next` follows it on. The time splits into `buildMs` (building the draft; `buildQueuedMs` of it waiting for a
build slot), `queuedMs` (the run waiting for a worker and for a sandbox: the same in `run` and `runs get`),
`reviewWaitMs` (people holding the run at a review), `durationMs` (running) and, of it, `stepsMs` in the steps;
buildMs, queuedMs, reviewWaitMs and durationMs add up. A long wait
means the workers or sandboxes were busy, not that the run is stuck. `--no-wait` returns at once with `next`.
`eval` that runs out names its experiment in `next` (`eigenpal experiments get <experiment> --wait`).

## Inputs

`--input <name>=<value>` once per input (`@path` reads a file, a file input takes a path), or the whole input as
`--input '{"amount": 7200}'`, `--input @case.json` or `--input -` (stdin). `eigenpal automations get <automation>`
prints the names, types, `default` and enum `values`. A bad or missing input exits 2 before anything uploads.
`eigenpal run <automation> --example <name>` runs the input of one dataset example, ungraded.

## Runs waiting for a person

A run with a review step pauses with status `waiting` until a person decides.

```bash
eigenpal reviews list --automation payment-review
eigenpal reviews get <task>
eigenpal reviews set <task> total 1205.00
eigenpal reviews download <task> invoice.pdf --out ./review/
eigenpal reviews approve <task> --yes
eigenpal reviews reject <task> --reason "Wrong supplier" --yes
```

Approve or reject only when the user asked. `reviews` is this queue of paused runs; `datasets reviews` is a person
checking dataset examples (`eigenpal docs read cli/datasets-and-evaluators`). They are different things.

A review in a queue is decided in Studio by a person with access to that queue. No API key can open it, whatever its
owner may open: `runs get` then says that the run waits for `a review that this key cannot open`, with
`review: null`, and `reviews list` leaves it out. The run is not stuck. Tell the user that a reviewer has to decide it.

## Verification queues

A project's `queue.ts` defines a queue where people check records: those a review step sends
(`queue: 'invoice-checks'`), those of an agent with `reviewQueue`, and those you submit. No run has to wait.

```bash
eigenpal verification queues list
eigenpal verification submit invoice-checks @record.json --file invoice=./invoice.pdf
# The output of a finished run
eigenpal verification submit-run invoice-checks <run>
# The corrected record is in result.data
eigenpal verification get <task> --wait --timeout 2h
eigenpal verification evidence <task> result --out ./evidence/
```

A record is `{"data": {...}}`, with optional evidence in `fields` by JSON pointer; the output of an extractor fits as
it is. Submitting again with the same `--idempotency-key` and record returns the same task. You can pull only what
your own account submitted. Deciding, assigning a task and giving people access to a queue need a person signed in to
Studio, never an API key: open the `url` of the queue or the task.
