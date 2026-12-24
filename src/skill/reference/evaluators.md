# Evaluators

Evaluators grade the output of a run against a dataset example. They are code:
chain them after `.output(...)` on a workflow, or after `createAgent({ ... })`,
`createParser({ ... })` or `createExtractor({ ... })`, which have no `.output(...)`,
then close the chain with one pass decision. Edit them in the repository and release; the API and
Studio only read them. `eigenpal check` validates them and
`eigenpal eval <automation>` runs them over the dataset examples.

```ts
import { exactDiff, llmJudge, weightedScore } from '@eigenpal/automations';

  .output(({ steps }) => ({
    invoiceNumber: steps.extract.invoiceNumber,
    total: steps.extract.total,
    summary: steps.summarize.text,
  }))
  .defineEvaluator(
    'fields',
    exactDiff({
      select: (output) => ({ invoiceNumber: output.invoiceNumber, total: output.total }),
      options: { rules: { total: { numericTolerance: 0.01 } } },
    })
  )
  .defineEvaluator(
    'summary',
    llmJudge({
      prompt: 'Score how well the summary names every obligation. Penalise missing ones.',
      select: ({ actual, expected }) => ({ actual: actual?.summary, expected: expected?.summary }),
    })
  )
  .defineEvaluator('positive', ({ actual }) => (actual && actual.total > 0 ? 1 : 0))
  .defineEvalPass(weightedScore({ weights: { fields: 3, summary: 1, positive: 1 }, threshold: 0.9 }));
```

## Rules of the chain

- `.defineEvaluator(name, evaluator)` registers one named score, up to 32 per automation.
- `.defineEvalPass(...)` closes the chain. It takes `weightedScore({ weights, threshold })`
  or a callback `(scores) => boolean`. A run passes when this decision says so.
  `scores` maps each evaluator's name to the score it gave the run, a number from 0 to 1:
  `.defineEvalPass(({ fields, summary }) => fields === 1 && summary >= 0.7)`.
- Evaluators score the whole automation. A loop body or a lane cannot define them.
- An example whose meta.json has a `review` fixture is also checked by
  `human-review-routing`, an evaluator EigenPal adds (labels `review-safe`,
  `review-misrouted`, `review-not-seen` and `review-unsafe`; see "Human review
  fixtures" in `reference/dataset-format.md`).
- Keep complete expected outputs in the dataset (see `reference/dataset-format.md`).
  Put selection and comparison rules in the evaluators, never in reshaped ground truth.

## Evaluator types

### `exactDiff`: deep comparison with the expected output

`select` picks what to compare. It is applied to the actual output and to the
expected output separately, so it must return the same shape for both.

`options.rules` maps a path in the selected value to comparison settings. Use `$`
for the whole selected value. A rule on a parent covers its subtree; a more
specific rule inherits it and overrides it. Rules only set how a value is
compared, never which: everything `select` returns is compared, a field without
a rule uses the defaults, and only `ignore: true` leaves one out. A rule on
`total` does not stop `currency` from being checked.

To compare only some of what `select` returns, ignore the whole value with
`$: { ignore: true }` and name the paths to compare (`{}` compares a path with
the defaults); a rule on a path overrides the ignored root:

```ts
exactDiff({
  select: (output) => output,
  options: {
    rules: {
      $: { ignore: true },
      total: { numericTolerance: 0.01 },
      'lineItems[].sku': {},
    },
  },
});
```

```ts
exactDiff({
  select: (output) => ({ lineItems: output.lineItems }),
  options: {
    rules: {
      lineItems: { order: 'unordered', items: 'exactly', matchBy: 'sku' },
      'lineItems[]': { allowExtraFields: false },
      'lineItems[].unitPrice': { numericTolerance: 0.01 },
      'lineItems[].evidence': { ignore: true },
    },
  },
});
```

| Rule setting | Meaning |
| --- | --- |
| `ignore: true` | Leave this path and everything under it out of both values. It cannot share a rule with other settings. |
| `order` | `'ordered'` (default) compares arrays by position. `'unordered'` matches distinct items in any order. |
| `items` | `'at_least'` (default) requires every expected item and allows extras. `'at_most'` allows missing items and rejects extras. `'exactly'` allows neither. Set `items: 'exactly'` on a list such as `reasons` when an extra item is a mistake. |
| `matchBy` | Identity field or fields of objects in an unordered array (`'sku'`, or `['country', 'sku']`). Requires `order: 'unordered'` on the same rule. Pairs items by exact identity, then compares each pair. |
| `allowExtraFields` | `false` rejects keys the expected object does not have. |
| `numericTolerance` | Largest absolute difference accepted for numbers at or under this path. `0` is exact. |

Set `order`, `items` and `matchBy` on the array path (`lineItems`), not on the item
path (`lineItems[]`).

Path syntax: `lineItems` targets the array; `lineItems[]` targets each element;
`lineItems[].unitPrice` targets a field inside every element.

Expected `null` and `""` are real expectations: `null` passes only when the output
is `null` or leaves the field out, and `""` only when the output is `""`. To skip a
field, use `ignore: true` or the `__any__` wildcard.

Arrays default to `items: 'at_least'`: an output list with more items than
expected (`['price_variance', 'unknown_item']` against `['price_variance']`) still
matches. The comparison does not hide it: its row lists each such array under
`allowedExtraItems` (`{ path, extra }`), and `eigenpal experiments get` prints a
line for it. Set `items: 'exactly'` on that path to fail it instead.

The score of a comparison is the share of fields that matched, partial credit for
the pass rule. Its `passed` is `true` only when no field differed: a comparison
that lists a difference reads `passed: false` even when the pass rule (a
`weightedScore` threshold or a callback) still passes the example.

A failed comparison lists each field that differed with its expected and actual
value (Studio's experiment view, `eigenpal experiments get`). Arrays are compared
in order; when the lengths differ, the report lines the items up by content, so
one added or dropped item reads as that one item. To pair the items of a list
whose order does not matter, use `order: 'unordered'` with `matchBy`.

An example that expects the run to fail (`expected.json` with `$error`) is matched
against the run's typed failure by `exactDiff`; you do not need a second evaluator.
Such an example is decided by that match alone: a model judge and a callback
evaluator do not score it (their rows read "not scored"), and a custom
`defineEvalPass` rule is not called for it, so a rule like `email >= 0.7`
needs no `email == null` guard and a callback needs no "no output" branch.

### `llmJudge`: a model scores the output

```ts
llmJudge({
  prompt: 'Score how well every covenant of the expected output appears in the actual output.',
  select: ({ actual, expected }) => ({ actual: actual?.covenants, expected: expected?.covenants }),
  // model: optional. Left out, the workspace default model judges. To pin one, use an id that
  // `eigenpal models list` shows: the models differ from server to server.
});
```

`prompt` (at least 10 characters) says what a good answer looks like. The judge
sees what `select` returns and, by default, the run's input. `select` gets
`{ actual, expected, input }`: `input` is the example's input.json, so a judge can
check quotes or totals against the source. A file in it is a
`{ "$file": "input/contract.pdf" }` reference; the judge receives it with the
file's text added (`text`), for a PDF with a text layer or a text file. A PNG,
JPEG, GIF or WebP file (a photographed receipt) is sent to the judge as an image
when the judge's model reads images (the `vision` capability in `eigenpal models
list`). One judge call is shown at most 10 images, each up to 5 MB and 15 MB
together.

When `select` does not return the input, the judge gets it anyway, in a section
of its own ("Run input"), with the text of its readable files and its images.
The judge is told that a value in the output that appears in the input or in the
prompt is not invented. Facts that are in neither (policy limits kept in code or
in project variables, a rate table) go in the prompt, so the judge does not call
a correct value made up. One judge call reads at most 120,000 characters of file
text, over the selected values and the run input together; a run input longer
than 150,000 characters is cut, and a scan in it is named as unreadable.

To show the judge only what `select` returns, pass `input: false`. Use it when
the whole input distracts the judge, for example a long contract next to a
judge that should only grade the tone of an email:

```ts
llmJudge({
  prompt: 'Score from 0 to 1 how polite and clear the email is.',
  select: ({ actual }) => ({ email: actual?.negotiation_email }),
  input: false,
  judgedOnly: ['negotiation_email'],
});
```

Every judge call uses a fixed seed, and the model runs at temperature 0 wherever
it accepts one, so the same output gets the same verdict as far as the provider
allows. Reasoning models take neither setting and can still vary; a prompt that
names what earns each score (for example "1 when every limit matches the
policy below, 0.5 when one is missing, 0 when one is wrong") varies least.

A judge cannot read a scanned PDF or an office file (or a file too large to
read), and a judge whose model does not read images cannot read an image. When
`select` gives it one, the judge is not asked: its row reads "not scored" and
names the file and why. Such a skip never fails the example. It is left out of
the score and of a `weightedScore` pass, and a callback pass rule sees it as a
full score, so `quotes >= 0.8` still holds. The experiment's summary says how
many examples each judge did not score ("summary not scored on 8 of 8
examples"), so a criterion that was never measured shows. When no other
evaluator scored the example, nothing checked it, so it fails with a pass-rule
row that says so. To have such a document judged, parse it in the workflow and
give the judge its text, or leave the file out of `select`.

When an example's meta.json simulates a review with `edits`, the judge is told
which fields the reviewer changed and to what, so a reviewer's correction in
the output is not marked as made up.

A free-text field with no exact ground truth (an email, a summary) can be left
out of expected.json when a judge grades it alone. Name it in `judgedOnly` so
`eigenpal check` does not warn about it. A field inside a list is named with
`[]`, such as `issues[].quote`; naming `issues` covers every field of each item.
A value you do give must still fit the output schema.

```ts
llmJudge({
  prompt: 'Score whether the letter quotes the contract correctly and stays polite.',
  select: ({ actual, input }) => ({ letter: actual?.vendor_message, contract: input }),
  judgedOnly: ['vendor_message'],
});
```

### Callback: your own score

```ts
.defineEvaluator('total', ({ actual, expected }) =>
  Math.abs((actual?.total ?? 0) - (expected?.total ?? 0)) <= 0.01 ? 1 : 0
)
```

The callback gets `{ actual, expected, input }` and returns a number from
0 to 1. It is synchronous and has no network. It is not called for an example
that expects the run to fail (`$error`): the failure match decides that one.

## Check and run

```bash
eigenpal check invoice-extraction          # evaluators are validated with the automation
eigenpal eval invoice-extraction           # every example, graded; exit 1 when one fails
eigenpal eval invoice-extraction --example eur-invoice
eigenpal experiments get <experiment> --failed
eigenpal experiments get <experiment> --format csv --out results.csv
```

## Stabilizing flaky judges

LLM judge scores have variance. To reduce it:

- Pin a model this server offers (`eigenpal models list`) in `model` and re-run representative
  evaluations when you change it or the provider updates it.
- Keep each prompt narrow: one dimension per judge. Use several judges instead of one.
- For high-stakes thresholds, run the experiment three times or more and average.
