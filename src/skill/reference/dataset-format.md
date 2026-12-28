# Dataset folder format

A dataset is a folder next to its automation in the project's Git repository,
with one folder per example. The folder structure is the manifest; there is no
`manifest.json`. You add, change and remove examples by editing these files and
committing them; there is no upload command.

The folder is `dataset/` next to the automation's definition, in the project's
repository, on EigenPal Git, GitHub and GitLab alike. Files use Git LFS when the
repository's `.gitattributes` tracks them, else they are plain Git files. The
dataset is promoted with the definition, so every environment evaluates the
dataset of the commit it runs.

## Required layout

```text
finance/payment-review/
├── workflow.ts
└── dataset/                              the eval suite: every example runs
    ├── invoice-foo/
    │   ├── input.json                      REQUIRED: full run input object
    │   ├── input/
    │   │   ├── Contract_2026.pdf           referenced by input.json
    │   │   └── Appendix.pdf
    │   ├── expected.json                   OPTIONAL: expected output or { "$error": ... }
    │   ├── expected/
    │   │   └── invoice/                    file folder (one folder per expected file)
    │   │       └── Invoice.docx            referenced by expected.json
    │   └── meta.json                       OPTIONAL: { rowOrder?, annotation?, overrides?, review? }
    │
    └── unsupported-format/
        ├── input.json
        └── expected.json                   { "$error": { "code": 422 } }
```

Git LFS is optional. `eigenpal init` writes a `.gitattributes`: it stores the
example files with Git LFS when git-lfs is installed and the Git host serves
LFS (EigenPal Git, GitHub, GitLab), and turns Git LFS on for the clone
(`git lfs install --local`) if it was never set up; otherwise its LFS lines are
commented out and the files are plain Git files until you remove the `#`. If the repository's `.gitattributes` tracks the example files
with LFS, install it (`git lfs version`); `eigenpal clone` and `eigenpal link`
turn it on for the clone. No other command writes a `.gitattributes`. The schema reference at the end describes the same
example folders inside the `examples/` folder of a dataset archive.

`input.json` is the source of truth for the full automation input. File values
are explicit references:

```json
{
  "language": "en",
  "contract": [
    { "$file": "input/Contract_2026.pdf" },
    { "$file": "input/Appendix.pdf" }
  ]
}
```

`expected.json` must mirror the complete intended automation output one-to-one:
fields, nesting, array structure, value types, and expected file references.
The one exception is a free-text field that only an `llmJudge` grades (an
email, a summary): name it in that judge's `judgedOnly` and expected.json may
leave it out (`reference/evaluators.md`). `eigenpal check` warns, once per field
over all examples, about a required field expected.json leaves out otherwise.
Expected files use the same reference shape with the `expected/` prefix.
Use the correct expected values even when the workflow currently returns wrong
values. Evaluators define which parts to cross-check and how (tolerances, ignored
fields, array matching, custom comparison); do not flatten, summarize, omit fields,
or add comparison-only metadata to ground truth to suit evaluator logic.
Dataset reviews snapshot that full expected output unchanged. Review scope and
reviewer evidence belong in focus paths and field comments, not in a reduced or
augmented expected-output object.

## Rules

- Example folder names must match `[a-z0-9][a-z0-9-_]*`.
- Every example needs `input.json`, even if it is `{}`. It must be a JSON object.
- Files under `input/` must be referenced from `input.json` as
  `{ "$file": "input/<path>" }`.
- Files under `expected/` must be referenced from `expected.json` as
  `{ "$file": "expected/<path>" }`.
- Entries directly under `expected/` must be file folders (one folder per
  expected file, lowercase kebab/snake-case); bare files are rejected by
  `eigenpal check`. `input/` files may sit at the top level.
- File references cannot use `..`, absolute paths, backslashes, or null bytes.
- `expected.json` is optional. When present, it must be a JSON object.
- Failure-expected examples use `expected.json` with a single `$error` key.
  They are supported for workflow datasets only; agent datasets reject them,
  because agent runs are evaluated only when they complete:

```json
{
  "$error": {
    "code": 422,
    "reason": "WRONG_DOCUMENT_TYPE",
    "messageContains": "unsupported document type",
    "step": "rejectUnsupported"
  }
}
```

The `$error` object must contain at least one of `code`, `reason`,
`messageContains`, or `step`. It asserts that the automation should fail with a
matching error: the `statusCode`, `reason` and `message` of a `fail` step, and
that step's name. `reason` must match exactly; `messageContains` is a
case-sensitive part of the message.

A fail step inside an inline sub-workflow is reported by its path: the step
`rejectNotContract` of the sub-workflow a step `reading` invokes is
`reading/rejectNotContract`. `step` accepts that path or the step's own name.
When a failure does not match, `eigenpal experiments get <experiment>` prints
what was expected and what the run failed with, and `eigenpal runs get <run>
--json` shows the run's `error.statusCode`, `error.reason`, `error.message` and
`error.step`.
An example that failed the wrong way counts as failed (scored), not as errored.

## How a row materializes

For an example with:

- `input.json`: `{"language":"en","contract":[{"$file":"input/Contract_2026.pdf"},{"$file":"input/Appendix.pdf"}]}`
- `input/Contract_2026.pdf`
- `input/Appendix.pdf`
- `expected.json`: `{"invoiceNumber":"INV-001","generatedInvoice":{"$file":"expected/invoice/Invoice.docx"}}`
- `expected/invoice/Invoice.docx`

An evaluation gives an agent the input only, not `expected.json` or the `meta.json`
of the example (notes, step overrides, review fixtures), since they can give the
answer away: what the agent needs belongs in `input.json`.

The run keeps the same input shape. When the example runs, each `$file`
reference is resolved into the S3 file descriptor the worker consumes.

```json
{
  "language": "en",
  "contract": [
    { "kind": "s3", "ref": ".../input/Contract_2026.pdf", "filename": "Contract_2026.pdf" },
    { "kind": "s3", "ref": ".../input/Appendix.pdf", "filename": "Appendix.pdf" }
  ]
}
```

`eigenpal eval` uploads only the files the server does not have yet; the original filename is preserved.

## Human review fixtures (`meta.json`)

When a workflow includes a `review` step, attach optional `review`
fixtures to `dataset/<name>/meta.json`. Evaluation runs simulate review and
never pause; fixtures assert selection routing and optional simulated edits.

```json
{
  "review": {
    "version": 1,
    "steps": {
      "approve": {
        "fields": {
          "/total": {
            "expectedRoute": "review",
            "expectedReason": "low_confidence",
            "expectedValue": 42
          }
        },
        "simulate": {
          "outcome": "approved",
          "edits": { "/total": 42 }
        }
      }
    }
  }
}
```

Keys under `steps` are the id of the `review` step (`approve` for
`.step({ id: 'approve', type: 'review', ... })`). `expectedRoute` is `review`
or `skip`. `expectedReason` matches selection reason codes such as
`low_confidence`, `always`, or `threshold_met`. `simulate.outcome` is currently
`approved`; `simulate.edits` applies reviewer corrections during the simulated
path. Omit `simulate` to assert routing only.

An example with a `review` fixture gets one more evaluator that you do not
define: `human-review-routing`, added by EigenPal. It checks each review step
the fixture names: every field went to a person (`review`) or through (`skip`)
as `expectedRoute` says, with the `expectedReason`, and no field whose value
was wrong went through without review. Its label is `review-safe` when all of
that holds. Otherwise it names what went wrong: `review-unsafe` when a wrong
value went through without a person, `review-misrouted` when a field was routed
otherwise than expected, `review-not-seen` when a review step or field the
fixture names never showed up. Its weight is 0, so it never changes the
example's score, but any label other than `review-safe` fails the example.
Its details give `routingAssertionAccuracy`, `falseAutoApprovalRate`,
`unsafeAutoApprovalCount`, `missingSteps`, `missingFields` and `failures`
(each `{ stepPath, path, assertion, expected, actual, actualReason }`). Studio
lists it on the Evaluators tab, and `eigenpal experiments get` shows it with the
evaluators you defined, with one sentence per finding in `reasons`. A field
that a review step does not name (`actualReason: unmatched`) is seen with the
record but needs no confirmation of its own: name it in the step's `selection`
(`include` or `fields`) when the fixture expects `expectedRoute: review`.

<!-- GENERATED:DATASET_META_REVIEW START -->
Schema for `meta.json` → `review` (from `HumanReviewEvaluationFixtureSchema` in `@eigenpal/types`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "version": {
      "type": "number",
      "const": 1
    },
    "steps": {
      "type": "object",
      "propertyNames": {
        "type": "string",
        "minLength": 1
      },
      "additionalProperties": {
        "type": "object",
        "properties": {
          "fields": {
            "default": {},
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {
              "type": "object",
              "properties": {
                "expectedRoute": {
                  "type": "string",
                  "enum": [
                    "review",
                    "skip"
                  ]
                },
                "expectedReason": {
                  "type": "string",
                  "enum": [
                    "always",
                    "explicit",
                    "low_confidence",
                    "missing_confidence",
                    "all",
                    "reviewer_edit",
                    "threshold_met",
                    "never",
                    "excluded",
                    "unmatched",
                    "missing_confidence_skip"
                  ]
                },
                "expectedValue": {
                  "type": [
                    "string",
                    "number",
                    "boolean",
                    "null"
                  ]
                }
              },
              "additionalProperties": false
            }
          },
          "simulate": {
            "type": "object",
            "properties": {
              "outcome": {
                "type": "string",
                "const": "approved"
              },
              "edits": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "type": [
                    "string",
                    "number",
                    "boolean",
                    "null"
                  ]
                }
              }
            },
            "additionalProperties": false
          }
        },
        "required": [
          "fields"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "version",
    "steps"
  ],
  "additionalProperties": false
}
```
<!-- GENERATED:DATASET_META_REVIEW END -->

## Check, run and add examples

```bash
eigenpal check                                   # every example: names, $file references, input against the input schema
eigenpal eval payment-review                     # run and grade every example, uncommitted changes included
eigenpal eval payment-review --example invoice-foo
eigenpal run payment-review --example invoice-foo   # one example's input, ungraded
eigenpal datasets add --from-run <run>           # write an example from a run; review it, then commit
git switch -c add-invoice-foo                    # a branch: release merges it
git add finance/payment-review/dataset && git commit -m "Add invoice-foo" && git push -u origin add-invoice-foo
eigenpal release patch --yes                     # merge, wait until live, tag the next version
```

`check` reports an expected output that does not match the output schema as a
warning only: correct expected values stay when the workflow is wrong.
`datasets add --from-run` writes the run's input, its output as
`expected.json` (a reviewer's corrections win) and its files. When a person
changed values in a review step of the run, it also writes `meta.json` with
those values as that step's `review` fixture (`simulate.edits`), so the eval
completes the review the same way and the example can pass.

## Dataset reviews

> **Review-first flow (agents: follow this automatically).** When building a
> new automation and you were given examples: commit the dataset, ship a V0,
> then ask for a dataset review before iterating to perfection. Evaluators,
> experiments and releases wait for reviewed ground truth.

A review asks a person to check the ground truth of selected examples in
Studio. It snapshots the examples at a commit. Reviewers approve, reject
(recommendation only: nothing is deleted), correct values and files, and leave
comments. Their corrections come back as a commit that `datasets reviews get`
names; `git pull` brings it in, and you reconcile each example by hand
(reviewers can err).

Flag only uncertain or incorrect leaf paths with `--focus` and `--focus-reason`.
A parent path such as `items` flags every descendant; prefer `items.3.amount`
when only that value needs checking. Focus is shared across the selected
examples: make separate requests for examples with different concerns. Do not
flag every field just because the whole dataset is visible.

`--note 'invoice-foo:items.3.amount=Workflow currently returns 12.50; expected 10.50. Verify the source line.'`
leaves a note on that example and field without flagging it.

```bash
eigenpal datasets reviews create payment-review \
  --title "Q1 invoice ground truth" \
  --example invoice-foo --example invoice-bar \
  --instructions "Check IBAN checksums and invoice totals." \
  --focus vendor.iban --focus-reason "OCR often mangles IBANs" \
  --ignore currency \
  --note "invoice-foo:vendor.iban=Workflow currently returns SK12; expected SK34. Verify against the document."
eigenpal datasets reviews list --automation payment-review --status open
eigenpal datasets reviews get <review> --wait     # every decision, note and the commit with the corrections
eigenpal datasets reviews comment <review> invoice-foo --field vendor.iban --text "Page 2, top right"
git pull                                          # the reviewer's corrections
eigenpal datasets reviews close <review> --yes
```

<!-- GENERATED:DATASET_REFERENCE START -->
## Schema reference

<!-- Generated from `@eigenpal/types/src/eval/dataset-archive.ts`, `expected-error.ts`, and `scoped-file-ref.ts`. Do not hand-edit between the GENERATED fences: run `bun run --cwd packages/cli generate:skill`. -->

### Archive layout (canonical)

```text
examples/<name>/input.json                REQUIRED: full run input object
examples/<name>/input/<file>              OPTIONAL: named from input.json
examples/<name>/expected.json             OPTIONAL: success output or `{ "$error": ... }`
examples/<name>/expected/<file>           OPTIONAL: named from expected.json
examples/<name>/meta.json                 OPTIONAL: see `DatasetMetaSchema` below
```

Importers reject any archive containing a top-level `manifest.json` (legacy layout). Example folder names must match:

`^[A-Za-z0-9][A-Za-z0-9-_]*$`

### `input.json` file references

| Field | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `$file` | string | yes |  | Owner-relative artifact path |


Input files live under `input/` and are referenced as `{ "$file": "input/<path>" }`. Expected files use the `expected/` prefix in `expected.json`.

### `expected.json`: success-expected output

When grading success, `expected.json` is JSON mirroring the workflow `output:` shape. File values use `{ "$file": "expected/<path>" }`.

### `expected.json`: failure-expected (`$error`)

Failure-expected examples store a single top-level `$error` object. At least one of `code`, `reason`, `messageContains`, or `step` is required:

| Field | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `code` | integer | no |  |  |
| `reason` | string | no |  |  |
| `messageContains` | string | no |  |  |
| `step` | string | no |  |  |


### `meta.json` (`DatasetMetaSchema`)

| Field | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `rowOrder` | integer | no |  | Non-negative display order hint for this example. |
| `annotation` | string | no |  | Free-form example note, limited to 2000 characters. |
| `overrides` | record<string, unknown> | no |  | Per-step output overrides as `{ "steps": { "<stepName>": <outputObject> } }`; overridden steps are skipped or partially merged during evaluation. |
| `review` | object | no |  | Optional human-review evaluation fixture: expected field routes and simulated approvals or edits for this example. |


### Import mode (`DatasetImportModeSchema`)

Allowed values: `"append"` \| `"replace"`

- `append`: add examples to the existing dataset.
- `replace`: wipe existing examples and import the archive fresh.

### Validation rules enforced at import

- Every example requires `input.json` as a JSON object (may be `{}`).
- A file that `input.json` or `expected.json` names must be in the archive.
- Files that neither names are kept, and the result lists them in `issues` (`unreferenced_file`). So is a `$file` in `expected.json` that does not point inside `expected/` (`file_ref_outside`).
- Paths in the archive cannot use `..`, absolute paths, control characters, or a `.git` folder. Backslashes in them are read as `/`.
- `$error` examples are supported for workflow datasets only; agent datasets reject them.
- Archives larger than 500 MB, with more than 10,000 files or with a file above 100 MB, are rejected at import.

### Complete machine-readable component schemas

`meta.json`:

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "rowOrder": {
      "description": "Non-negative display order hint for this example.",
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "annotation": {
      "description": "Free-form example note, limited to 2000 characters.",
      "type": "string",
      "maxLength": 2000
    },
    "overrides": {
      "description": "Per-step output overrides as `{ \"steps\": { \"<stepName>\": <outputObject> } }`; overridden steps are skipped or partially merged during evaluation.",
      "type": "object",
      "propertyNames": {
        "type": "string"
      },
      "additionalProperties": {}
    },
    "review": {
      "description": "Optional human-review evaluation fixture: expected field routes and simulated approvals or edits for this example.",
      "type": "object",
      "properties": {
        "version": {
          "type": "number",
          "const": 1
        },
        "steps": {
          "type": "object",
          "propertyNames": {
            "type": "string",
            "minLength": 1
          },
          "additionalProperties": {
            "type": "object",
            "properties": {
              "fields": {
                "default": {},
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "type": "object",
                  "properties": {
                    "expectedRoute": {
                      "type": "string",
                      "enum": [
                        "review",
                        "skip"
                      ]
                    },
                    "expectedReason": {
                      "type": "string",
                      "enum": [
                        "always",
                        "explicit",
                        "low_confidence",
                        "missing_confidence",
                        "all",
                        "reviewer_edit",
                        "threshold_met",
                        "never",
                        "excluded",
                        "unmatched",
                        "missing_confidence_skip"
                      ]
                    },
                    "expectedValue": {
                      "type": [
                        "string",
                        "number",
                        "boolean",
                        "null"
                      ]
                    }
                  },
                  "additionalProperties": false
                }
              },
              "simulate": {
                "type": "object",
                "properties": {
                  "outcome": {
                    "type": "string",
                    "const": "approved"
                  },
                  "edits": {
                    "type": "object",
                    "propertyNames": {
                      "type": "string"
                    },
                    "additionalProperties": {
                      "type": [
                        "string",
                        "number",
                        "boolean",
                        "null"
                      ]
                    }
                  }
                },
                "additionalProperties": false
              }
            },
            "required": [
              "fields"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "version",
        "steps"
      ],
      "additionalProperties": false
    }
  },
  "additionalProperties": false
}
```


Failure-expected `$error` object:

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "code": {
      "type": "integer",
      "minimum": 400,
      "maximum": 599
    },
    "reason": {
      "type": "string",
      "maxLength": 64,
      "pattern": "^[A-Z][A-Z0-9_]*$"
    },
    "messageContains": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    },
    "step": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "additionalProperties": false
}
```


Scoped `$file` reference:

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "$file": {
      "type": "string",
      "minLength": 1,
      "description": "Owner-relative artifact path"
    }
  },
  "required": [
    "$file"
  ],
  "additionalProperties": false
}
```
<!-- GENERATED:DATASET_REFERENCE END -->
