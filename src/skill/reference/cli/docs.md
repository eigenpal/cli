# eigenpal docs

The EigenPal documentation that ships with this CLI version, offline.

| Command                           | What it does                                   |
| --------------------------------- | ---------------------------------------------- |
| `eigenpal docs list [prefix]`     | The documentation topics bundled with the CLI. |
| `eigenpal docs search <query...>` | Search the bundled documentation.              |
| `eigenpal docs read <topic>`      | Print a documentation page as Markdown.        |

## eigenpal docs list

The documentation topics bundled with the CLI.

```text
eigenpal docs list [prefix]
```

### Examples

```bash
eigenpal docs list
eigenpal docs list cli
eigenpal docs list steps
```

### Arguments

| Argument | Meaning                                          |
| -------- | ------------------------------------------------ |
| `prefix` | Only topics under this prefix (cli, sdks, steps) |

### Flags

| Flag               | Meaning                                   |
| ------------------ | ----------------------------------------- |
| `--limit <n>`      | How many items (default 30, at most 100)  |
| `--cursor <token>` | Continue a list where the last page ended |
| `--all`            | Follow every page (up to 10,000 items)    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{topic,title,description,source}, nextCursor }
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | listed  |

Reads only; never asks.

See also: `eigenpal docs read <topic>`.

## eigenpal docs search

Search the bundled documentation.

```text
eigenpal docs search <query...>
```

### Examples

```bash
eigenpal docs search transform script
eigenpal docs search dataset review --limit 5
eigenpal docs search release
```

### Arguments

| Argument | Meaning                        |
| -------- | ------------------------------ |
| `query`  | Words to search for (required) |

### Flags

| Flag          | Meaning                       |
| ------------- | ----------------------------- |
| `--limit <n>` | How many results (default 10) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ items[]{topic,title,excerpt}, nextCursor, next[] (when nothing matched) }
```

### Exit codes

| Code | Meaning  |
| ---- | -------- |
| 0    | searched |

Reads only; never asks.

See also: `eigenpal docs read <topic>`.

## eigenpal docs read

Print a documentation page as Markdown.

```text
eigenpal docs read <topic>
```

### Examples

```bash
eigenpal docs read cli/run
eigenpal docs read sdks/automations
eigenpal docs read cli/errors
```

### Arguments

| Argument | Meaning                                    |
| -------- | ------------------------------------------ |
| `topic`  | Topic, as `docs list` prints it (required) |

### Output

Printed as it is; `--json` wraps it.

```text
{ topic, title, markdown }
```

### Exit codes

| Code | Meaning                           |
| ---- | --------------------------------- |
| 0    | printed                           |
| 5    | no such topic: eigenpal docs list |

Reads only; never asks.

See also: `eigenpal docs search <query>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
