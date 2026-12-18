# eigenpal verification

Send records to a verification queue and pull what a person decided. Deciding, assigning a task and giving access to a queue need a signed-in person in Studio: every record links to its page.

| Command                                                   | What it does                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `eigenpal verification queues list`                       | The verification queues you can use, and the Studio page that manages each.                 |
| `eigenpal verification submit <queue> <record\|@file\|->` | Send a record to a queue for a person to check.                                             |
| `eigenpal verification submit-run <queue> <run>`          | Send the output of a finished run to a queue for a person to check. The run stays as it is. |
| `eigenpal verification get <task>`                        | The decision on a record you submitted: its status, and the corrected data once decided.    |
| `eigenpal verification download <task> <file>`            | Download a document of a record you submitted.                                              |
| `eigenpal verification evidence <task> <source\|result>`  | Download the lineage of a record: where each value came from and who changed it.            |

## eigenpal verification queues list

The verification queues you can use, and the Studio page that manages each.

A queue is a queue.ts in the project. Who may submit, review or manage it, and who a task is assigned to, is set by a signed-in queue manager on its url, never with an API key.

```text
eigenpal verification queues list
```

### Examples

```bash
eigenpal verification queues list
eigenpal verification queues list --project finance-ops
eigenpal verification queues list --archived --json
```

### Flags

| Flag               | Meaning                                   |
| ------------------ | ----------------------------------------- |
| `--archived`       | Also queues no longer in the live project |
| `--limit <n>`      | How many items (default 30, at most 100)  |
| `--cursor <token>` | Continue a list where the last page ended |
| `--all`            | Follow every page (up to 10,000 items)    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{id,name,projectId,description,canSubmit,archivedAt,url}, nextCursor }
```

### Exit codes

| Code | Meaning                      |
| ---- | ---------------------------- |
| 0    | listed                       |
| 4    | not signed in or not allowed |

Reads only; never asks.

See also: `eigenpal verification submit <queue> <record>`.

## eigenpal verification submit

Send a record to a queue for a person to check.

The record is JSON: {"data": {...}}, with optional fields (evidence by JSON pointer), documents, lineage and files. Run handles cannot supply evidence across instances. Attach each original with --file <document id>=<path> matching documents[].id. On the original instance, use verification submit-run to include run evidence. With --idempotency-key, local files may total at most 2 MiB. For larger submissions, upload once via POST /v1/files or /v1/files/uploads and reuse "files": [{"id":"invoice","fileId":"file_7"}].

```text
eigenpal verification submit <queue> <record|@file|->
```

### Examples

```bash
eigenpal verification submit invoice-checks @record.json
eigenpal verification submit invoice-checks @record.json --file invoice=./invoice.pdf
eigenpal verification submit invoice-checks '{"data":{"total":12}}' --external-id INV-7
eigenpal verification submit invoice-checks - --idempotency-key inv-7
```

### Arguments

| Argument   | Meaning                                             |
| ---------- | --------------------------------------------------- |
| `queue-id` | Queue name, or its id (vq\_...) (required)          |
| `data`     | The record: JSON, @<path> or - for stdin (required) |

### Flags

| Flag                      | Meaning                                                                  |
| ------------------------- | ------------------------------------------------------------------------ |
| `--file <id>=<path>`      | Attach a document by its id in documents and field sources               |
| `--external-id <id>`      | Your own id of the record, returned with the decision                    |
| `--idempotency-key <key>` | The same key and request again return the same task (default: a new key) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, queue, queueId, status, externalId, idempotencyKey, changed, url }
```

### Exit codes

| Code | Meaning                                                                        |
| ---- | ------------------------------------------------------------------------------ |
| 0    | submitted                                                                      |
| 2    | invalid record, unreadable file or local files over 2 MiB with an explicit key |
| 4    | not signed in, or not a submitter of the queue                                 |
| 5    | no such queue: eigenpal verification queues list                               |
| 6    | the idempotency key was used for another request                               |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal verification get <task>`.

## eigenpal verification submit-run

Send the output of a finished run to a queue for a person to check. The run stays as it is.

```text
eigenpal verification submit-run <queue> <run>
```

### Examples

```bash
eigenpal verification submit-run invoice-checks exec_12
eigenpal verification submit-run invoice-checks exec_12 --external-id INV-7
eigenpal verification submit-run invoice-checks exec_12 --project finance-ops --json
```

### Arguments

| Argument   | Meaning                                    |
| ---------- | ------------------------------------------ |
| `queue-id` | Queue name, or its id (vq\_...) (required) |
| `run-id`   | Run id (exec\_...) (required)              |

### Flags

| Flag                      | Meaning                                                                  |
| ------------------------- | ------------------------------------------------------------------------ |
| `--external-id <id>`      | Your own id of the record, returned with the decision                    |
| `--idempotency-key <key>` | The same key and request again return the same task (default: a new key) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, queue, queueId, status, externalId, idempotencyKey, changed, url }
```

### Exit codes

| Code | Meaning                                                                      |
| ---- | ---------------------------------------------------------------------------- |
| 0    | submitted                                                                    |
| 4    | not signed in, or not a submitter of the queue                               |
| 5    | no such queue or run                                                         |
| 6    | the run is not finished, or the idempotency key was used for another request |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal verification get <task>`.

## eigenpal verification get

The decision on a record you submitted: its status, and the corrected data once decided.

result is null until a person approves or rejects. Then result.data is the complete corrected record, result.patch what changed and result.fields the evidence.

```text
eigenpal verification get <task>
```

### Examples

```bash
eigenpal verification get hrt_12
eigenpal verification get hrt_12 --wait --timeout 2h
eigenpal verification get hrt_12 --json
```

### Arguments

| Argument | Meaning                                    |
| -------- | ------------------------------------------ |
| `task`   | Verification task id (hrt\_...) (required) |

### Flags

| Flag                   | Meaning                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `--wait`               | Follow it to its end                                                     |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, queueId, status (preparing, pending, approved, rejected or cancelled), externalId, version, result{decision,data,patch,fields,documents,lineage,rows,reviewerId,reason,decidedAt}, url }
```

### Exit codes

| Code | Meaning                                           |
| ---- | ------------------------------------------------- |
| 0    | shown, whatever was decided: read status          |
| 3    | with --wait: not decided when the timeout ran out |
| 5    | no such task, or another account submitted it     |

Reads only; never asks.

See also: `eigenpal verification evidence <task> <source|result>`.

## eigenpal verification download

Download a document of a record you submitted.

```text
eigenpal verification download <task> <file>
```

### Examples

```bash
eigenpal verification download hrt_12 file_7
eigenpal verification download hrt_12 file_7 --out ./checked/
eigenpal verification download hrt_12 file_7 --out -
```

### Arguments

| Argument | Meaning                                           |
| -------- | ------------------------------------------------- |
| `task`   | Verification task id (hrt\_...) (required)        |
| `file`   | fileId of an entry of result.documents (required) |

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

See also: `eigenpal verification get <task>`.

## eigenpal verification evidence

Download the lineage of a record: where each value came from and who changed it.

The bytes are exactly those the sha256 of the lineage reference covers.

```text
eigenpal verification evidence <task> <source|result>
```

### Examples

```bash
eigenpal verification evidence hrt_12 result
eigenpal verification evidence hrt_12 source --out ./evidence/
eigenpal verification evidence hrt_12 result --out -
```

### Arguments

| Argument | Meaning                                                         |
| -------- | --------------------------------------------------------------- |
| `task`   | Verification task id (hrt\_...) (required)                      |
| `kind`   | source (as submitted) or result (with the decisions) (required) |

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

| Code | Meaning                                      |
| ---- | -------------------------------------------- |
| 0    | downloaded                                   |
| 5    | no such task, or it has no such evidence yet |

Reads only; never asks.

See also: `eigenpal verification get <task>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
