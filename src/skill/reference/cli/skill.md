# eigenpal skill

Install the EigenPal skill for coding agents (Claude Code, Cursor, Codex and others).

| Command                              | What it does                                                          |
| ------------------------------------ | --------------------------------------------------------------------- |
| `eigenpal skill install [tool...]`   | Install the EigenPal agent skill for the coding tools in this folder. |
| `eigenpal skill uninstall [tool...]` | Remove the agent skill from the named tools, or from all with --all.  |
| `eigenpal skill list`                | The tools in this folder that have the skill, and its version.        |

## eigenpal skill install

Install the EigenPal agent skill for the coding tools in this folder.

```text
eigenpal skill install [tool...]
```

### Examples

```bash
eigenpal skill install
eigenpal skill install claude cursor
eigenpal skill install codex --force
```

### Arguments

| Argument | Meaning                                  |
| -------- | ---------------------------------------- |
| `tool`   | Tool ids (default: the tools found here) |

### Flags

| Flag      | Meaning                    |
| --------- | -------------------------- |
| `--force` | Overwrite files you edited |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ installed[]{tool,path,written}, skipped[]{tool,path,reason}, version, changed }
```

### Exit codes

| Code | Meaning                              |
| ---- | ------------------------------------ |
| 0    | installed                            |
| 2    | unknown tool id: eigenpal skill list |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal skill list`.

## eigenpal skill uninstall

Remove the agent skill from the named tools, or from all with --all.

```text
eigenpal skill uninstall [tool...]
```

### Examples

```bash
eigenpal skill uninstall claude
eigenpal skill uninstall claude cursor
eigenpal skill uninstall --all
```

### Arguments

| Argument | Meaning  |
| -------- | -------- |
| `tool`   | Tool ids |

### Flags

| Flag    | Meaning                |
| ------- | ---------------------- |
| `--all` | Every tool that has it |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ removed[]{tool,path,files}, changed }
```

### Exit codes

| Code | Meaning                               |
| ---- | ------------------------------------- |
| 0    | removed                               |
| 2    | no tool named: pass tool ids or --all |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal skill list`.

## eigenpal skill list

The tools in this folder that have the skill, and its version.

```text
eigenpal skill list
```

### Examples

```bash
eigenpal skill list
eigenpal skill list --json
eigenpal skill list --no-json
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
{ items[]{tool,label,path,version,installedAt,edited}, nextCursor }
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | listed  |

Reads only; never asks.

See also: `eigenpal skill install`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
