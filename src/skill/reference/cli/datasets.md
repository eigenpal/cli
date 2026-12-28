# eigenpal datasets

Dataset examples are folders in the project you edit and commit. These commands turn a run into an example and ask a person to check examples.

**Where datasets live.** In the `dataset/` folder next to the automation's definition, in the project's repository, on EigenPal Git, GitHub and GitLab alike. Files use Git LFS when the repository's `.gitattributes` tracks them, else they are plain Git files. The dataset is promoted with the definition, so every environment evaluates the dataset of the commit it runs.

The `dataset/` folder is the automation's eval suite: every example runs with `eigenpal eval` (`--example <name>` runs some) and on a pull request. The pull request check reads the examples where they are and imports nothing; with no example it is neutral (not checked).

| Command                                                | What it does                                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `eigenpal datasets add`                                | Write a dataset example in this folder from a run. You commit it.                                                                                      |
| `eigenpal datasets reviews create <automation>`        | Ask a person to check the ground truth of dataset examples in Studio. The request covers the whole dataset shape; --focus marks only uncertain fields. |
| `eigenpal datasets reviews list`                       | List dataset review requests, newest first.                                                                                                            |
| `eigenpal datasets reviews get <review>`               | A dataset review: progress, decisions, notes and the corrections commit.                                                                               |
| `eigenpal datasets reviews comment <review> <example>` | Add a comment to an example of a dataset review, or to one field. A comment never changes an expected value.                                           |
| `eigenpal datasets reviews close <review>`             | Close a dataset review request; open decisions stay as they are.                                                                                       |

## eigenpal datasets add

Write a dataset example in this folder from a run. You commit it.

The example holds the run's input, its output as expected (a reviewer's corrections win) and its files. The corrections are those of the run's review, or of its approved verification. When two corrections differ, nothing is written: name the right one with --verification. Nothing is written either when you cannot read an approved verification: the person who submitted it can. When a person changed values in a review step of the run, meta.json holds those values as the step's review fixture, so the eval completes the review the same way.

```text
eigenpal datasets add
```

### Examples

```bash
eigenpal datasets add --from-run exec_8f2a
eigenpal datasets add --from-run exec_8f2a --name over-limit-eur
eigenpal datasets add --from-run exec_8f2a --project finance-ops
eigenpal datasets add --from-run exec_8f2a --verification hrt_3c1d
```

### Flags

| Flag                    | Meaning                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- |
| `--from-run <run>`      | The run to turn into an example                                                 |
| `--name <example>`      | Example name (default: derived from the run)                                    |
| `--verification <task>` | Take the corrections of this approved verification; `none` ignores Verification |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ automation, example, path, files[], next[] }
```

### Exit codes

| Code | Meaning                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------- |
| 0    | written; review and commit it                                                                            |
| 4    | an approved verification of the run is not yours to read                                                 |
| 5    | no such run or verification, or not in a project folder                                                  |
| 6    | an example with that name exists: pass --name; or the corrections of the run differ: pass --verification |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal check`, `eigenpal eval <automation>`.

## eigenpal datasets reviews create

Ask a person to check the ground truth of dataset examples in Studio. The request covers the whole dataset shape; --focus marks only uncertain fields.

```text
eigenpal datasets reviews create <automation>
```

### Examples

```bash
eigenpal datasets reviews create invoice-extraction
eigenpal datasets reviews create invoice-extraction --example eur-invoice --example usd-invoice
eigenpal datasets reviews create invoice-extraction --focus total --focus-reason "OCR misread"
eigenpal datasets reviews create invoice-extraction --note "eur-invoice:total=The run said 1250.00"
```

### Arguments

| Argument     | Meaning                                           |
| ------------ | ------------------------------------------------- |
| `automation` | The automation whose dataset to review (required) |

### Flags

| Flag                               | Meaning                                        |
| ---------------------------------- | ---------------------------------------------- |
| `--example <name>`                 | Only these examples (default: every example)   |
| `--title <text>`                   | Title of the request                           |
| `--instructions <text\|@file\|->`  | What the reviewer should look at               |
| `--focus <path>`                   | A leaf field to review (repeatable)            |
| `--focus-reason <text\|@file\|->`  | Why the focused fields are uncertain           |
| `--ignore <path>`                  | A field to leave out (repeatable)              |
| `--note <example>[:<path>]=<text>` | A note on an example or one field (repeatable) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, examples[], focus[], notes[], status, commit, url }
```

### Exit codes

| Code | Meaning                       |
| ---- | ----------------------------- |
| 0    | created                       |
| 2    | bad --note or --focus         |
| 5    | no such automation or example |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal datasets reviews get <review>`.

## eigenpal datasets reviews list

List dataset review requests, newest first.

```text
eigenpal datasets reviews list
```

### Examples

```bash
eigenpal datasets reviews list
eigenpal datasets reviews list --automation invoice-extraction
eigenpal datasets reviews list --status open
```

### Flags

| Flag                      | Meaning                                   |
| ------------------------- | ----------------------------------------- |
| `--automation <name\|id>` | Only this automation, by name or id       |
| `--status <open\|closed>` | Only open or closed requests              |
| `--limit <n>`             | How many items (default 30, at most 100)  |
| `--cursor <token>`        | Continue a list where the last page ended |
| `--all`                   | Follow every page (up to 10,000 items)    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{id,title,automation,automationId,status,progress,examples[],createdAt,url}, nextCursor }
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | listed  |

Reads only; never asks.

See also: `eigenpal datasets reviews get <review>`.

## eigenpal datasets reviews get

A dataset review: progress, decisions, notes and the corrections commit.

```text
eigenpal datasets reviews get <review>
```

### Examples

```bash
eigenpal datasets reviews get dsr_12
eigenpal datasets reviews get dsr_12 --wait --timeout 2h
eigenpal datasets reviews get dsr_12 --json
```

### Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `review` | Dataset review id (required) |

### Flags

| Flag                   | Meaning                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `--wait`               | Follow it to its end                                                     |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, title, automation, automationId, status, progress, instructions, focus[]{path,reason}, ignored[], examples[], notes[], commit, branch, createdAt, closedAt, url }
```

### Exit codes

| Code | Meaning                                          |
| ---- | ------------------------------------------------ |
| 0    | shown                                            |
| 3    | with --wait: still open when the timeout ran out |
| 5    | no such review                                   |

Reads only; never asks.

See also: `eigenpal datasets reviews comment <review> <example>`.

## eigenpal datasets reviews comment

Add a comment to an example of a dataset review, or to one field. A comment never changes an expected value.

```text
eigenpal datasets reviews comment <review> <example>
```

### Examples

```bash
eigenpal datasets reviews comment dsr_12 eur-invoice --text "Is the total net or gross?"
eigenpal datasets reviews comment dsr_12 eur-invoice --field total --text "The run said 1250.00"
eigenpal datasets reviews comment dsr_12 eur-invoice --text @note.md
```

### Arguments

| Argument  | Meaning                      |
| --------- | ---------------------------- |
| `review`  | Dataset review id (required) |
| `example` | Example name (required)      |

### Flags

| Flag                      | Meaning                        |
| ------------------------- | ------------------------------ |
| `--field <path>`          | The field the comment is about |
| `--text <text\|@file\|->` | The comment                    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ review, example, field, comment{id,text,createdAt}, url }
```

### Exit codes

| Code | Meaning                   |
| ---- | ------------------------- |
| 0    | added                     |
| 5    | no such review or example |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal datasets reviews get <review>`.

## eigenpal datasets reviews close

Close a dataset review request; open decisions stay as they are.

```text
eigenpal datasets reviews close <review>
```

### Examples

```bash
eigenpal datasets reviews close dsr_12 --dry-run
eigenpal datasets reviews close dsr_12 --yes
eigenpal datasets reviews close dsr_12 --yes --json
```

### Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `review` | Dataset review id (required) |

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
| 0    | closed                         |
| 2    | needs --yes without a terminal |
| 5    | no such review                 |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal datasets reviews list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
