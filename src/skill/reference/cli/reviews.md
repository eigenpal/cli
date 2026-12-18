# eigenpal reviews

Tasks that wait for a person, from paused runs and verification queues: list them, read one, edit a field, approve, reject and download its files.

| Command                                                | What it does                                                                                          |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `eigenpal reviews list`                                | Review tasks waiting for a person, oldest first, or decided ones by status, newest first.             |
| `eigenpal reviews get <task>`                          | A review task: what it asks, its fields and its files.                                                |
| `eigenpal reviews set <task> <path> <value\|@file\|->` | Set one field of a review task. Does not approve it.                                                  |
| `eigenpal reviews approve <task>`                      | Approve a review task so a run that waits on it continues. A human gate: only when you were asked to. |
| `eigenpal reviews reject <task>`                       | Reject a review task; a run that waits on it ends as failed.                                          |
| `eigenpal reviews download <task> <file>`              | Download a file of a review task.                                                                     |

## eigenpal reviews list

Review tasks waiting for a person, oldest first, or decided ones by status, newest first.

```text
eigenpal reviews list
```

### Examples

```bash
eigenpal reviews list
eigenpal reviews list --automation payment-review
eigenpal reviews list --waiting-since 1d
eigenpal reviews list --status approved
```

### Flags

| Flag                                                     | Meaning                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------- |
| `--automation <name\|id>`                                | Only this automation, by name or id                               |
| `--status <pending\|approved\|rejected\|cancelled\|all>` | Which tasks: waiting (pending, the default), decided ones, or all |
| `--waiting-since <duration>`                             | Only tasks waiting at least this long                             |
| `--limit <n>`                                            | How many items (default 30, at most 100)                          |
| `--cursor <token>`                                       | Continue a list where the last page ended                         |
| `--all`                                                  | Follow every page (up to 10,000 items)                            |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{id,status,run (null for a record no run waits on),automation,queue,queueId,externalId,assignedTo,assignedToName,subject,runSource,runStartedAt,fields,waitingSince,reviewer,decidedAt,url}, nextCursor }
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | listed  |

Reads only; never asks.

See also: `eigenpal reviews get <task>`.

## eigenpal reviews get

A review task: what it asks, its fields and its files.

```text
eigenpal reviews get <task>
```

### Examples

```bash
eigenpal reviews get hrt_12
eigenpal reviews get hrt_12 --json
eigenpal reviews get hrt_12 --project finance-ops
```

### Arguments

| Argument | Meaning                              |
| -------- | ------------------------------------ |
| `task`   | Review task id (hrt\_...) (required) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, run, automation, queue, externalId, assignedTo, assignedToName, subject, runSource, runStartedAt, fields[]{path,value,confirmed,reason,reasonText}, files[], status, reviewer, decidedAt, url }
```

### Exit codes

| Code | Meaning                             |
| ---- | ----------------------------------- |
| 0    | shown                               |
| 5    | no such task: eigenpal reviews list |

Reads only; never asks.

See also: `eigenpal reviews set <task> <path> <value>`, `eigenpal reviews approve <task>`.

## eigenpal reviews set

Set one field of a review task. Does not approve it.

```text
eigenpal reviews set <task> <path> <value|@file|->
```

### Examples

```bash
eigenpal reviews set hrt_12 amount 7200
eigenpal reviews set hrt_12 po_number '"0042"' --json-value
eigenpal reviews set hrt_12 currency EUR --draft
eigenpal reviews set hrt_12 negotiation_email @email.txt
```

### Arguments

| Argument | Meaning                                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task`   | Review task id (hrt\_...) (required)                                                                                                                        |
| `path`   | Field path (required)                                                                                                                                       |
| `value`  | New value: text, @<path> to read a file (a long email, a JSON object with --json-value), - for stdin, or @@<text> for a value that starts with @ (required) |

### Flags

| Flag           | Meaning                                    |
| -------------- | ------------------------------------------ |
| `--json-value` | The value (or the file) is a JSON literal  |
| `--draft`      | Save the edit without confirming the field |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, field{path,value,confirmed}, changed, url }
```

### Exit codes

| Code | Meaning                                                       |
| ---- | ------------------------------------------------------------- |
| 0    | set                                                           |
| 2    | not valid JSON with --json-value, or the @file cannot be read |
| 5    | no such task or field                                         |
| 6    | changed meanwhile: get it again                               |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal reviews approve <task>`.

## eigenpal reviews approve

Approve a review task so a run that waits on it continues. A human gate: only when you were asked to.

```text
eigenpal reviews approve <task>
```

### Examples

```bash
eigenpal reviews approve hrt_12 --dry-run
eigenpal reviews approve hrt_12 --yes
eigenpal reviews approve hrt_12 --yes --json
```

### Arguments

| Argument | Meaning                              |
| -------- | ------------------------------------ |
| `task`   | Review task id (hrt\_...) (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, status, run, changed, url }
```

### Exit codes

| Code | Meaning                        |
| ---- | ------------------------------ |
| 0    | approved                       |
| 2    | needs --yes without a terminal |
| 5    | no such task                   |
| 6    | already decided                |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal runs get <run>`.

## eigenpal reviews reject

Reject a review task; a run that waits on it ends as failed.

```text
eigenpal reviews reject <task>
```

### Examples

```bash
eigenpal reviews reject hrt_12 --reason "Wrong vendor" --yes
eigenpal reviews reject hrt_12 --dry-run
eigenpal reviews reject hrt_12 --yes
```

### Arguments

| Argument | Meaning                              |
| -------- | ------------------------------------ |
| `task`   | Review task id (hrt\_...) (required) |

### Flags

| Flag                        | Meaning                               |
| --------------------------- | ------------------------------------- |
| `--reason <text\|@file\|->` | Why it is rejected                    |
| `--dry-run`                 | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, status, run, reason, changed, url }
```

### Exit codes

| Code | Meaning                        |
| ---- | ------------------------------ |
| 0    | rejected                       |
| 2    | needs --yes without a terminal |
| 5    | no such task                   |
| 6    | already decided                |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal reviews list`.

## eigenpal reviews download

Download a file of a review task.

```text
eigenpal reviews download <task> <file>
```

### Examples

```bash
eigenpal reviews download hrt_12 invoice.pdf
eigenpal reviews download hrt_12 invoice.pdf --out ./review/
eigenpal reviews download hrt_12 invoice.pdf --out -
```

### Arguments

| Argument | Meaning                                  |
| -------- | ---------------------------------------- |
| `task`   | Review task id (hrt\_...) (required)     |
| `file`   | File name or path in the task (required) |

### Flags

| Flag           | Meaning                                           |
| -------------- | ------------------------------------------------- |
| `--out <path>` | Where to write: a file, a folder, or - for stdout |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, files[]{path,bytes,savedTo (absolute)} }
```

### Exit codes

| Code | Meaning              |
| ---- | -------------------- |
| 0    | downloaded           |
| 5    | no such task or file |

Reads only; never asks.

See also: `eigenpal reviews get <task>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
