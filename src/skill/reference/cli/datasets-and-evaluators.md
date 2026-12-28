# Datasets and evaluators

A dataset example is a folder in the project; an evaluator is code in the automation. `eigenpal eval <automation>`
runs every example on your local source and grades each output with the evaluators. Without an evaluator nothing
is checked.

## The folder

```text
finance/payment-review/
├── workflow.ts                              (the evaluator: .defineEvaluator, below)
└── dataset/
    └── over-limit-eur/
        ├── input.json
        ├── expected.json
        ├── meta.json
        └── input/document/invoice.pdf
```

- Writing `input.json` and `expected.json` by hand is the way to add an example from a case you have (a text
  input, or a file you were given); `datasets add --from-run` is the shortcut when a run already did it.
- Add an example by creating its folder; change ground truth by editing `expected.json`; share it with
  `git commit` and `git push`. Files under `input/` and `expected/` are plain Git files, or Git LFS when the
  repository's `.gitattributes` tracks them (then `git lfs` must be installed; `clone` and `link` turn it on).
- From a run: `eigenpal datasets add --from-run <run>` writes the folder (input, output as expected, reviewer
  corrections win, files). Review it, then commit.
- `eigenpal check` validates every example: names, `$file` references, the input against the input schema (the
  expected output against the output schema is a warning). `eigenpal check --fix` writes
  `eigenpal-env.d.ts`.
- The format in full: `eigenpal docs read reference/dataset-format`.

## Match the input to the automation

`eigenpal automations get <automation>` lists the inputs. A file input takes the file under `input/`; a text input
takes the text in `input.json`. Given a PDF for a text input, put its extracted text in `input.json`
(`pdftotext doc.pdf -`) and keep the PDF out of the example folder: a file there that `input.json` does not name is
the warning `dataset_file_unreferenced`. Keep the source PDF somewhere else in the repository, or leave it out.

## Evaluators

An evaluator is two calls, both needed. In `workflow.ts` they follow `.output(...)`:

```ts
import { exactDiff, weightedScore } from '@eigenpal/automations';

  .output(({ steps }) => steps.decide)
  .defineEvaluator('fields', exactDiff({ select: (output) => output }))
  .defineEvalPass(weightedScore({ weights: { fields: 1 }, threshold: 1 }));
```

An agent has no `.output(...)`: in `agent.ts` the same two calls follow `createAgent({ ... })`, which needs an
`outputSchema` so the evaluator knows the fields:

```ts
export default createAgent({ instructions, outputSchema })
  .defineEvaluator('fields', exactDiff({ select: (output) => output }))
  .defineEvalPass(weightedScore({ weights: { fields: 1 }, threshold: 1 }));
```

On an extractor they follow `createExtractor({ ... })`, and `output` is its `data`. On a parser they follow
`createParser({ ... })`; compare its text: `select: (output) => ({ text: output.text })`.

`exactDiff` compares the output with `expected.json` field by field; its options set tolerances, ignored fields and
array matching. Other evaluators: `llmJudge({ prompt, select })`, or a callback that returns a score from 0 to 1.
Every option: `eigenpal docs read reference/evaluators`.

## What eval reports

- Each example is `passed`, `failed`, `errored` (its run ended in an error) or `ungraded`. `failed` lists the
  fields that differ. A failed or errored example exits 1, and so does a cancelled evaluation.
- `ungraded` means the example ran and nothing compared it: the automation has no evaluator. When every example is
  ungraded nothing was checked: eval exits 4 with the error `not_checked` (never a pass), its message (the first
  line) is "Nothing was checked: <automation> has no evaluator", `next[0]` is the exact edit (the two calls,
  where they go and the absolute path of the automation's file), `next[1]` the eval to rerun, and `result`
  holds the examples that ran (status `not_checked`, `checked: false`).
- No examples (or, with `@live`, none live yet; with `@<branch>`, none pushed to that branch): `not_checked`
  too ("Nothing was checked: <automation> has no examples", "no live examples" or "no examples at <branch>"),
  exit 4, and `next[0]` says where to add one. An agent's `@<branch>` eval runs the examples pushed to that
  branch, like a workflow's, also before the agent is ever released.
- `--example <name>` narrows the run. Results later: `eigenpal experiments list`,
  `eigenpal experiments get <experiment> --failed`, `eigenpal experiments compare <experiment> <other-experiment>`.

## Proving a rule change

To show that a change does what it should (a limit moved from 1,000 to 1,500, say), make the dataset say so:

1. Add two examples, one on each side of the new rule: `dataset/under-new-limit/` (1,400: approved) and
   `dataset/over-new-limit/` (1,600: needs review), each with `input.json` and the `expected.json` the rule asks for.
2. Make sure the automation has an evaluator (above).
3. `eigenpal eval <automation>`: both examples pass on your branch. Optionally run the same against what is live
   (`eigenpal eval <automation>@live`): the example the old rule decides differently fails there. `@live` runs
   only the examples that are live already: commit and release new ones first.
4. Commit the examples with the change, so the next change is checked against them too.

## Ground truth

`expected.json` matches the complete intended output one-to-one: the same fields, nesting, arrays, value types and
expected files. The one exception is a free-text field that only an `llmJudge` grades: name it in that judge's
`judgedOnly` and expected.json may leave it out. Keep the correct values even when the workflow returns something
wrong today. Never replace ground truth with the current output to make an evaluator pass, and never add evaluator-only summaries, flattened
projections or reviewer notes to it. Evaluators own the comparison.

## Asking a person to check ground truth

```bash
eigenpal datasets reviews create invoice-extraction --example eur-invoice \
  --title "EUR invoice totals" \
  --focus total --focus-reason "OCR misread the total" \
  --note "eur-invoice:total=The run returns 1250.00; expected 1205.00. Check the source line."
eigenpal datasets reviews get <review> --wait
eigenpal datasets reviews comment <review> eur-invoice --field total --text "Line 4 of the PDF"
eigenpal datasets reviews close <review> --yes
```

- A review snapshots the whole dataset shape; never prune `expected.json` to narrow it. `--focus` flags only the
  uncertain leaf fields (`items.3.amount`); a parent path flags every field below it. Focus applies to every
  selected example: make separate requests when examples need different fields checked.
- `--note` attaches evidence to an example or one field. A note does not flag a field. Put the actual value in a
  note, never in place of the expected value.
- The reviewer decides in Studio. `datasets reviews get` shows each decision and the commit that holds the
  corrections; `git pull` brings them in. Reconcile by hand; never approve on the reviewer's behalf.
