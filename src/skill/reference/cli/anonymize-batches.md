# eigenpal anonymize-batches

The `eigenpal anonymize-batches` commands.

| Command                                               | What it does                                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `eigenpal anonymize-batches list`                     | Your anonymizer batches, newest first, with their status and expiry.                     |
| `eigenpal anonymize-batches get <batch>`              | A batch and its documents: status, values found and what the reviewer changed (quality). |
| `eigenpal anonymize-batches add <batch> <path...>`    | Add files or folders to one of your batches.                                             |
| `eigenpal anonymize-batches download <batch>`         | Download the anonymized copies of a batch: reviewed ones by default.                     |
| `eigenpal anonymize-batches rerun <batch> <document>` | Anonymize one document again. Discards the reviewer's changes on it.                     |
| `eigenpal anonymize-batches delete <batch>`           | Delete a batch and every file in it now, before it expires.                              |

## eigenpal anonymize-batches list

Your anonymizer batches, newest first, with their status and expiry.

```text
eigenpal anonymize-batches list
```

### Examples

```bash
eigenpal anonymize-batches list
eigenpal anonymize-batches list --json
eigenpal anonymize-batches list --owner all
```

### Flags

| Flag                | Meaning                                                                             |
| ------------------- | ----------------------------------------------------------------------------------- |
| `--limit <n>`       | How many items (default 30, at most 100)                                            |
| `--cursor <token>`  | Continue a list where the last page ended                                           |
| `--all`             | Follow every page (up to 10,000 items)                                              |
| `--owner <me\|all>` | Whose batches: yours, or everyone's (administrators; names and content stay hidden) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{id,name,ownerId,documentCount,counts,quality,expiresAt,url}, nextCursor }
```

### Exit codes

| Code | Meaning                            |
| ---- | ---------------------------------- |
| 0    | listed                             |
| 4    | --owner all needs an administrator |
| 5    | anonymizing is not available here  |

Reads only; never asks.

See also: `eigenpal anonymize-batches get <batch>`.

## eigenpal anonymize-batches get

A batch and its documents: status, values found and what the reviewer changed (quality).

```text
eigenpal anonymize-batches get <batch>
```

### Examples

```bash
eigenpal anonymize-batches get anb_123
eigenpal anonymize-batches get anb_123 --json
eigenpal anonymize-batches get anb_123 --wait --timeout 1h
```

### Arguments

| Argument | Meaning                        |
| -------- | ------------------------------ |
| `batch`  | Batch id (anb\_...) (required) |

### Flags

| Flag                   | Meaning                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `--wait`               | Follow it to its end                                                     |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, status, documentCount, counts, quality{proposed,kept,reverted,boxes}, expiresAt, documents[]{id,position,filename,relativePath,status,valuesFound,quality,error}, url }
```

### Exit codes

| Code | Meaning                                                      |
| ---- | ------------------------------------------------------------ |
| 0    | shown (with --wait: nothing is left to anonymize)            |
| 1    | with --wait: some documents failed, see documents[].error    |
| 3    | the wait ran out: run it again                               |
| 5    | no such batch of yours, or anonymizing is not available here |

Reads only; never asks.

See also: `eigenpal anonymize-batches download <batch>`.

## eigenpal anonymize-batches add

Add files or folders to one of your batches.

```text
eigenpal anonymize-batches add <batch> <path...>
```

### Examples

```bash
eigenpal anonymize-batches add anb_123 ./more-contracts
eigenpal anonymize-batches add anb_123 offer.pdf
eigenpal anonymize-batches add anb_123 ./scans --json
```

### Arguments

| Argument | Meaning                                                                           |
| -------- | --------------------------------------------------------------------------------- |
| `batch`  | Batch id (anb\_...) (required)                                                    |
| `path`   | Files or folders to anonymize (folders are read with their subfolders) (required) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, added[]{id,position,path}, skipped[], rejected[], url, changed }
```

### Exit codes

| Code | Meaning                                                      |
| ---- | ------------------------------------------------------------ |
| 0    | added                                                        |
| 1    | some files were refused: see rejected                        |
| 2    | nothing to anonymize in the paths given                      |
| 5    | no such batch of yours, or anonymizing is not available here |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal anonymize-batches get <batch> --wait`.

## eigenpal anonymize-batches download

Download the anonymized copies of a batch: reviewed ones by default.

```text
eigenpal anonymize-batches download <batch>
```

### Examples

```bash
eigenpal anonymize-batches download anb_123 --out ./anonymized
eigenpal anonymize-batches download anb_123 --out batch.zip
eigenpal anonymize-batches download anb_123 --document and_456 --out -
eigenpal anonymize-batches download anb_123 --include-unreviewed
```

### Arguments

| Argument | Meaning                        |
| -------- | ------------------------------ |
| `batch`  | Batch id (anb\_...) (required) |

### Flags

| Flag                    | Meaning                                                                    |
| ----------------------- | -------------------------------------------------------------------------- |
| `--document <document>` | Only this document (and\_...)                                              |
| `--out <path>`          | A folder (default ./anonymized-<batch name>), a .zip file, or - for stdout |
| `--include-unreviewed`  | Also download copies no person has reviewed yet                            |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, files[]{documentId,path,bytes,savedTo}, skippedUnreviewed }
```

### Exit codes

| Code | Meaning                                            |
| ---- | -------------------------------------------------- |
| 0    | downloaded (or nothing reviewed yet: see warnings) |
| 5    | no such batch or document of yours                 |
| 6    | the document is not reviewed or not ready yet      |

Reads only; never asks.

See also: `eigenpal anonymize-batches get <batch>`.

## eigenpal anonymize-batches rerun

Anonymize one document again. Discards the reviewer's changes on it.

```text
eigenpal anonymize-batches rerun <batch> <document>
```

### Examples

```bash
eigenpal anonymize-batches rerun anb_123 and_456 --yes
eigenpal anonymize-batches rerun anb_123 and_456 --dry-run
eigenpal anonymize-batches rerun anb_123 and_456 --yes --json
```

### Arguments

| Argument   | Meaning                           |
| ---------- | --------------------------------- |
| `batch`    | Batch id (anb\_...) (required)    |
| `document` | Document id (and\_...) (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, batchId, position, status, url, changed }
```

### Exit codes

| Code | Meaning                            |
| ---- | ---------------------------------- |
| 0    | queued again                       |
| 2    | needs --yes without a terminal     |
| 5    | no such batch or document of yours |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal anonymize-batches get <batch> --wait`.

## eigenpal anonymize-batches delete

Delete a batch and every file in it now, before it expires.

```text
eigenpal anonymize-batches delete <batch>
```

### Examples

```bash
eigenpal anonymize-batches delete anb_123 --yes
eigenpal anonymize-batches delete anb_123 --dry-run
eigenpal anonymize-batches delete anb_123 --yes --json
```

### Arguments

| Argument | Meaning                        |
| -------- | ------------------------------ |
| `batch`  | Batch id (anb\_...) (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, deleted, changed }
```

### Exit codes

| Code | Meaning                                       |
| ---- | --------------------------------------------- |
| 0    | deleted                                       |
| 2    | needs --yes without a terminal                |
| 4    | another person's batch needs an administrator |
| 5    | no such batch                                 |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal anonymize-batches list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
