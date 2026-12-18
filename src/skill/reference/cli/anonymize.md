# eigenpal anonymize

Replace personal data in documents with realistic fake values, as a new batch to review in Studio.

Uploads PDF, DOCX, PPTX, XLSX and text files (up to 25 MB each) into a new private batch. Other files are skipped and listed. A person reviews each copy in Studio before it is downloaded; the batch is deleted automatically after the retention period.

```text
eigenpal anonymize <path...>
```

## Examples

```bash
eigenpal anonymize ./contracts --name "Loan contracts December" --wait
eigenpal anonymize offer.pdf terms.docx
eigenpal anonymize ./contracts --wait --out ./anonymized --include-unreviewed
eigenpal anonymize ./contracts --json
```

## Arguments

| Argument | Meaning                                                                           |
| -------- | --------------------------------------------------------------------------------- |
| `path`   | Files or folders to anonymize (folders are read with their subfolders) (required) |

## Flags

| Flag                   | Meaning                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `--name <name>`        | Name of the batch                                                        |
| `--keep-names`         | Name downloaded copies after the original files                          |
| `--wait`               | Follow it to its end                                                     |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3 |
| `--out <path>`         | Download the copies: a folder, a .zip file, or - for the zip on stdout   |
| `--include-unreviewed` | Also download copies no person has reviewed yet                          |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, status, documentCount, counts, quality{proposed,kept,reverted,boxes}, expiresAt, documents[]{id,position,filename,status,quality,error}, uploaded, skipped[], rejected[], files[], url }
```

## Exit codes

| Code | Meaning                                                           |
| ---- | ----------------------------------------------------------------- |
| 0    | uploaded (and anonymized with --wait): review the batch at url    |
| 1    | some documents failed or were refused: see documents and rejected |
| 2    | nothing to anonymize in the paths given                           |
| 3    | the wait ran out: eigenpal anonymize-batches get <batch> --wait   |
| 4    | not allowed to anonymize documents                                |
| 5    | anonymizing is not available here, or a path does not exist       |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal anonymize-batches get <batch>`, `eigenpal anonymize-batches download <batch>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
