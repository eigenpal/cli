# eigenpal models

The text, vision and OCR models your organization can use.

| Command                | What it does                                            |
| ---------------------- | ------------------------------------------------------- |
| `eigenpal models list` | The models this server offers, with their capabilities. |

## eigenpal models list

The models this server offers, with their capabilities.

```text
eigenpal models list
```

### Examples

```bash
eigenpal models list
eigenpal models list --capability vision
eigenpal models list --capability ocr --json
```

### Flags

| Flag                               | Meaning                                   |
| ---------------------------------- | ----------------------------------------- |
| `--capability <text\|vision\|ocr>` | Only models with this capability          |
| `--limit <n>`                      | How many items (default 30, at most 100)  |
| `--cursor <token>`                 | Continue a list where the last page ended |
| `--all`                            | Follow every page (up to 10,000 items)    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{id,label,kind,provider,capabilities[],default,defaultFor[],configured,location}, nextCursor }
```

### Exit codes

| Code | Meaning                            |
| ---- | ---------------------------------- |
| 0    | listed                             |
| 4    | not signed in: eigenpal auth login |

Reads only; never asks.

See also: `eigenpal docs search models`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
