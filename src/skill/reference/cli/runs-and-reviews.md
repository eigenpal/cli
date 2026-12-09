# Runs and reviews

Every run, draft or live, is in the run history of its project.

## Reading runs

```bash
eigenpal runs list --automation invoice-extraction --status failed --limit 10
eigenpal runs get <run>                          # status, output, error, step summary, files
eigenpal runs get <run> --step extract           # one step's input, output, error and timings
eigenpal runs get <run> --full                   # every step's output
eigenpal runs get <run> --wait                   # follow it to its end
eigenpal runs logs <run> --follow
eigenpal runs logs <run> --out trace.jsonl       # the raw trace
eigenpal runs download <run> --out ./review/
eigenpal runs rerun <run>@1.4.0
eigenpal runs compare <run> <other-run> --ignore-dates
eigenpal runs cancel <run> --yes
```

- Run status is one of `queued`, `running`, `waiting`, `succeeded`, `failed`, `cancelled`. Ids carry their kind:
  runs `exec_...`, experiments `exp_...`, review tasks `hrt_...`, dataset reviews `dsr_...`.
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
