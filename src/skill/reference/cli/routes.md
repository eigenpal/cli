# eigenpal routes

Deprecated until 1.1.0: legacy promotion routes. Each project now says where it lives per environment in its eigenpal.config.ts (environments). Tokens are entered in Studio (Settings > Promotion), never here.

| Command                          | What it does                                                    |
| -------------------------------- | --------------------------------------------------------------- |
| `eigenpal routes list`           | Promotion routes: where projects live in each environment.      |
| `eigenpal routes get <route>`    | A route: the repository, branch and folder of each environment. |
| `eigenpal routes set <name>`     | Create or replace a route from one JSON document.               |
| `eigenpal routes delete <route>` | Delete a route added in the app.                                |

## eigenpal routes list

Promotion routes: where projects live in each environment.

```text
eigenpal routes list
```

### Examples

```bash
eigenpal routes list
eigenpal routes list --json
eigenpal routes list --env prod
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
{ items[]{name,origin,status,projects,<environment>,url}, nextCursor, environment, locked }
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | listed  |

Reads only; never asks.

See also: `eigenpal routes get <route>`.

## eigenpal routes get

A route: the repository, branch and folder of each environment.

```text
eigenpal routes get <route>
```

### Examples

```bash
eigenpal routes get risk
eigenpal routes get risk --json
eigenpal routes get risk --json | eigenpal routes set risk --env prod --config -
```

### Arguments

| Argument | Meaning               |
| -------- | --------------------- |
| `route`  | Route name (required) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ name, origin, status, environments[]{name,credential,repository,branch,folder,bot,acceptsFrom}, visible, projects, problems[], url }
```

### Exit codes

| Code | Meaning       |
| ---- | ------------- |
| 0    | shown         |
| 5    | no such route |

Reads only; never asks.

See also: `eigenpal routes set <name>`.

## eigenpal routes set

Create or replace a route from one JSON document.

```text
eigenpal routes set <name>
```

### Examples

```bash
eigenpal routes set risk --config @risk.json
eigenpal routes set risk --config @risk.json --dry-run
eigenpal routes get risk --json | eigenpal routes set risk --env prod --config -
```

### Arguments

| Argument | Meaning               |
| -------- | --------------------- |
| `name`   | Route name (required) |

### Flags

| Flag                  | Meaning                                                           |
| --------------------- | ----------------------------------------------------------------- |
| `--config <@file\|->` | The route as JSON ({"environments": [...]}), from a file or stdin |
| `--dry-run`           | Show the plan, change nothing, exit 0                             |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ name, created, changes[], checks[]{environment,visible,writesAs,branchExists,problem}, url, changed }
```

### Exit codes

| Code | Meaning                                                     |
| ---- | ----------------------------------------------------------- |
| 0    | set, or already set                                         |
| 1    | the route is not valid: see issues                          |
| 2    | not valid JSON, or replacing needs --yes without a terminal |
| 6    | location_taken, branch_taken, route_in_use or routes_locked |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal routes get <route>`.

## eigenpal routes delete

Delete a route added in the app.

```text
eigenpal routes delete <route>
```

### Examples

```bash
eigenpal routes delete risk --yes
eigenpal routes delete risk --dry-run
eigenpal routes delete risk --env prod --yes
```

### Arguments

| Argument | Meaning               |
| -------- | --------------------- |
| `route`  | Route name (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ name, deleted, changed }
```

### Exit codes

| Code | Meaning                                          |
| ---- | ------------------------------------------------ |
| 0    | deleted                                          |
| 2    | needs --yes without a terminal                   |
| 5    | no such route                                    |
| 6    | route_in_use, route_from_config or routes_locked |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal routes list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
