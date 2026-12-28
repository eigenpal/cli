# eigenpal releases

The numbered releases of a project: list them, read one, withdraw one and restore it.

| Command                                | What it does                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| `eigenpal releases list`               | The releases of the project, newest first, with where each is live.                 |
| `eigenpal releases get <version>`      | A release: the commit, build, notes, automations, eval scores and where it is live. |
| `eigenpal releases withdraw <version>` | Withdraw a release so it is no longer promoted; what is live stays live.            |
| `eigenpal releases restore <version>`  | Restore a withdrawn release.                                                        |

## eigenpal releases list

The releases of the project, newest first, with where each is live.

```text
eigenpal releases list
```

### Examples

```bash
eigenpal releases list
eigenpal releases list --limit 5
eigenpal releases list --all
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
{ items[]{id,version,tag,commit,createdAt,origin,by,withdrawn,liveIn[],url}, nextCursor }
```

### Exit codes

| Code | Meaning                    |
| ---- | -------------------------- |
| 0    | listed                     |
| 5    | no project: pass --project |

Reads only; never asks.

See also: `eigenpal releases get <version>`, `eigenpal release`.

## eigenpal releases get

A release: the commit, build, notes, automations, eval scores and where it is live.

evals lists the eval results recorded when the release went live: per workflow and per agent, the experiment that ran its dataset on the live version, with passed, failed, errored and the average score (`eigenpal experiments get <experimentId>` shows each example). One not listed ran no eval at that build: it has no dataset (an agent also needs an evaluator), it was unchanged since an earlier build (those results stand), or it reads project variables that were not set yet. While the experiment runs its counts grow.

```text
eigenpal releases get <version>
```

### Examples

```bash
eigenpal releases get 1.8.0
eigenpal releases get 1.8.0 --env prod
eigenpal releases get 1.8.0 --json
```

### Arguments

| Argument  | Meaning                           |
| --------- | --------------------------------- |
| `version` | Release number (1.8.0) (required) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, version, tag, commit, buildId, origin, by, createdAt, createdBy, notes, queues[], automations[], hidden[]{kind,count,removed}, evals[]{automation,kind,experimentId,state,total,completed,passed,failed,errored,avgScore,summary}, liveIn[], withdrawn, url }
```

### Exit codes

| Code | Meaning                                 |
| ---- | --------------------------------------- |
| 0    | shown                                   |
| 2    | not a release number                    |
| 5    | no such release: eigenpal releases list |

Reads only; never asks.

See also: `eigenpal promote <version>`, `eigenpal releases list`.

## eigenpal releases withdraw

Withdraw a release so it is no longer promoted; what is live stays live.

Version ranges such as ^1 skip a withdrawn release; its exact number still resolves (reruns, audits). Its tag stays in Git.

```text
eigenpal releases withdraw <version>
```

### Examples

```bash
eigenpal releases withdraw 1.8.0 --dry-run
eigenpal releases withdraw 1.8.0 --reason "Wrong limit" --yes
eigenpal releases withdraw 1.8.0 --yes
```

### Arguments

| Argument  | Meaning                           |
| --------- | --------------------------------- |
| `version` | Release number (1.8.0) (required) |

### Flags

| Flag                        | Meaning                               |
| --------------------------- | ------------------------------------- |
| `--reason <text\|@file\|->` | Why it is withdrawn                   |
| `--dry-run`                 | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ version, withdrawn, reason, changed, url }
```

### Exit codes

| Code | Meaning                                |
| ---- | -------------------------------------- |
| 0    | withdrawn (or it was already)          |
| 2    | needs --yes without a terminal         |
| 4    | not allowed: ask an organization admin |
| 5    | no such release                        |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal releases restore <version>`.

## eigenpal releases restore

Restore a withdrawn release.

```text
eigenpal releases restore <version>
```

### Examples

```bash
eigenpal releases restore 1.8.0 --dry-run
eigenpal releases restore 1.8.0 --yes
eigenpal releases restore 1.8.0 --yes --json
```

### Arguments

| Argument  | Meaning                           |
| --------- | --------------------------------- |
| `version` | Release number (1.8.0) (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ version, withdrawn, changed, url }
```

### Exit codes

| Code | Meaning                                |
| ---- | -------------------------------------- |
| 0    | restored (or it was not withdrawn)     |
| 2    | needs --yes without a terminal         |
| 4    | not allowed: ask an organization admin |
| 5    | no such release                        |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal releases list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
