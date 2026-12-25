# eigenpal email-servers

Email servers the organization sends mail through.

| Command                                  | What it does                                                        |
| ---------------------------------------- | ------------------------------------------------------------------- |
| `eigenpal email-servers list`            | The email servers automations can read from and send through.       |
| `eigenpal email-servers get <server>`    | An email server and its settings, without secrets.                  |
| `eigenpal email-servers set <name>`      | Create or replace an email server from one JSON document.           |
| `eigenpal email-servers test <server>`   | Send a test message through an email server to check that it works. |
| `eigenpal email-servers delete <server>` | Delete an email server.                                             |

## eigenpal email-servers list

The email servers automations can read from and send through.

```text
eigenpal email-servers list
```

### Examples

```bash
eigenpal email-servers list
eigenpal email-servers list --json
eigenpal email-servers list --env prod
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
{ items[]{id,name,kind,host,from,status,updatedAt,url}, nextCursor }
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | listed  |

Reads only; never asks.

See also: `eigenpal email-servers get <server>`.

## eigenpal email-servers get

An email server and its settings, without secrets.

```text
eigenpal email-servers get <server>
```

### Examples

```bash
eigenpal email-servers get inbox
eigenpal email-servers get inbox --json
eigenpal email-servers get ems_1a2
```

### Arguments

| Argument | Meaning                            |
| -------- | ---------------------------------- |
| `server` | Email server name or id (required) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, kind, status, fromEmail, host, port, security, username, passwordSet, updatedAt, url }
```

### Exit codes

| Code | Meaning              |
| ---- | -------------------- |
| 0    | shown                |
| 5    | no such email server |

Reads only; never asks.

See also: `eigenpal email-servers test <server>`.

## eigenpal email-servers set

Create or replace an email server from one JSON document.

```text
eigenpal email-servers set <name>
```

### Examples

```bash
eigenpal email-servers set inbox --config @inbox.json
eigenpal email-servers set inbox --config - < inbox.json
eigenpal email-servers set outbox --config @smtp.json
```

### Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `name`   | Email server name (required) |

### Flags

| Flag                  | Meaning                                    |
| --------------------- | ------------------------------------------ |
| `--config <@file\|->` | The settings as JSON, from a file or stdin |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, scope, kind, status, host, created, url, changed }
```

### Exit codes

| Code | Meaning                                     |
| ---- | ------------------------------------------- |
| 0    | set                                         |
| 1    | the server refused the settings: see issues |
| 2    | not valid JSON                              |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal email-servers test <server>`.

## eigenpal email-servers test

Send a test message through an email server to check that it works.

```text
eigenpal email-servers test <server>
```

### Examples

```bash
eigenpal email-servers test outbox --to ops@example.com
eigenpal email-servers test ems_1a2 --to ops@example.com
eigenpal email-servers test outbox --to ops@example.com --json
```

### Arguments

| Argument | Meaning                            |
| -------- | ---------------------------------- |
| `server` | Email server name or id (required) |

### Flags

| Flag             | Meaning                               |
| ---------------- | ------------------------------------- |
| `--to <address>` | Send the test message to this address |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, ok, to, checks[]{name,ok,message} }
```

### Exit codes

| Code | Meaning                    |
| ---- | -------------------------- |
| 0    | it works                   |
| 1    | a check failed: see checks |
| 5    | no such email server       |

Reads only; never asks.

See also: `eigenpal email-servers set <name>`.

## eigenpal email-servers delete

Delete an email server.

```text
eigenpal email-servers delete <server>
```

### Examples

```bash
eigenpal email-servers delete inbox --yes
eigenpal email-servers delete inbox --dry-run
eigenpal email-servers delete ems_1a2 --yes
```

### Arguments

| Argument | Meaning                            |
| -------- | ---------------------------------- |
| `server` | Email server name or id (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, scope, deleted, changed }
```

### Exit codes

| Code | Meaning                        |
| ---- | ------------------------------ |
| 0    | deleted                        |
| 2    | needs --yes without a terminal |
| 5    | no such email server           |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal email-servers list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
