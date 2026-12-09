# eigenpal starters

The `eigenpal starters` commands.

| Command                  | What it does                                                      |
| ------------------------ | ----------------------------------------------------------------- |
| `eigenpal starters list` | The starter projects `eigenpal init --starter <name>` can create. |

## eigenpal starters list

The starter projects `eigenpal init --starter <name>` can create.

```text
eigenpal starters list
```

### Examples

```bash
eigenpal starters list
eigenpal starters list --json
eigenpal init invoices --starter pdf-extraction
```

### Flags

| Flag               | Meaning                                   |
| ------------------ | ----------------------------------------- |
| `--limit <n>`      | How many items (default 30, at most 100)  |
| `--cursor <token>` | Continue a list where the last page ended |
| `--all`            | Follow every page (up to 10,000 items)    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{name,default,description}, nextCursor }
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | listed  |

Reads only; never asks.

See also: `eigenpal init [name]`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
