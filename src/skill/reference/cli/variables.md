# eigenpal variables

Variables and secrets of a project or the organization. Values are set from stdin or a file and never printed.

| Command                                           | What it does                                                                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `eigenpal variables list`                         | The organization's variables and each project's own. Secret values are never shown.                                            |
| `eigenpal variables set <NAME> [value\|@file\|-]` | Create or replace a variable. A secret value comes from @file or - (stdin), never from the command line, and is never printed. |
| `eigenpal variables delete <NAME>`                | Delete a variable.                                                                                                             |

## eigenpal variables list

The organization's variables and each project's own. Secret values are never shown.

Outside a project it lists every project you can open; --project narrows it to one. A project's own value wins over the organization's for its automations: inEffect says whether a value is read, overriddenIn names the projects that have their own.

```text
eigenpal variables list
```

### Examples

```bash
eigenpal variables list
eigenpal variables list --project finance-ops
eigenpal variables list --env prod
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
{ items[]{id,name,scope,project,secret,availableToDrafts,type,value,description,inEffect,overriddenIn,updatedAt,url}, nextCursor }
```

### Exit codes

| Code | Meaning                      |
| ---- | ---------------------------- |
| 0    | listed                       |
| 4    | not signed in or not allowed |

Reads only; never asks.

See also: `eigenpal variables set <NAME>`.

## eigenpal variables set

Create or replace a variable. A secret value comes from @file or - (stdin), never from the command line, and is never printed.

Pass --secret or --no-secret when creating a variable: without either it is created plain, as before, with a secret_choice_missing warning; a replace keeps what it is. With --scope project (the default) it writes this project's variable; a project variable wins over an organization variable of the same name for that project's automations. Run records mask a secret's exact value and its JSON-escaped form, not a value a step transforms or deliberately sends elsewhere.

```text
eigenpal variables set <NAME> [value|@file|-]
```

### Examples

```bash
eigenpal variables set SANCTIONS_API_URL https://api.example.test --no-secret
eigenpal variables set SANCTIONS_API_KEY @key.txt --secret
eigenpal variables set SANDBOX_API_KEY @sandbox-key.txt --secret --drafts
eigenpal variables set SANDBOX_API_KEY --drafts --scope organization
eigenpal variables set LIMIT_EUR 7500 --type number --no-secret --scope organization --description "Approval limit"
```

### Arguments

| Argument | Meaning                                                                                                         |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| `name`   | Variable name (UPPER_SNAKE_CASE) (required)                                                                     |
| `value`  | The value, @file to read a file, or - for stdin (a secret: only @file or -; without one a terminal asks for it) |

### Flags

| Flag                              | Meaning                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--secret`                        | A secret: encrypted, never shown, the value from @file or - (stdin), never the command line. Pass it, or --no-secret (a plain value anyone who can see workflows reads), when creating a variable; without either it is plain, with a warning. A replace keeps what it is; --secret on a plain variable encrypts it in place, --no-secret makes a secret plain |
| `--drafts`                        | Let drafts (eigenpal run, eigenpal dev) and branch or pull request previews read this secret. Without it a secret reaches only released runs. A replace keeps the setting; --no-drafts takes it back. Without a value it changes only this setting of an existing secret                                                                                       |
| `--description <text\|@file\|->`  | What it is for                                                                                                                                                                                                                                                                                                                                                 |
| `--type <type>`                   | What its value is, checked when it is saved: string (text), number or boolean (true or false). Default string for a new variable; a replace keeps its type                                                                                                                                                                                                     |
| `--scope <organization\|project>` | The whole organization, or only this project (default project)                                                                                                                                                                                                                                                                                                 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, name, scope, project, secret, availableToDrafts, type, value (null for a secret), description, created, overrides, overriddenBy, changed, updatedAt, url }
```

### Exit codes

| Code | Meaning                                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | set (changed false when it was already so)                                                                                                 |
| 1    | the server refused it: a name with other characters than A-Z, 0-9 and \_, or a value that is not of its --type                             |
| 2    | a secret value given as an argument, or no value                                                                                           |
| 4    | not allowed: organization variables need an organization-wide key of an owner or admin, project variables the right to release the project |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal variables list`.

## eigenpal variables delete

Delete a variable.

```text
eigenpal variables delete <NAME>
```

### Examples

```bash
eigenpal variables delete SANCTIONS_API_URL --yes
eigenpal variables delete SANCTIONS_API_URL --dry-run
eigenpal variables delete LIMIT_EUR --scope organization --yes
```

### Arguments

| Argument | Meaning                                     |
| -------- | ------------------------------------------- |
| `name`   | Variable name (UPPER_SNAKE_CASE) (required) |

### Flags

| Flag                              | Meaning                                                        |
| --------------------------------- | -------------------------------------------------------------- |
| `--scope <organization\|project>` | The whole organization, or only this project (default project) |
| `--dry-run`                       | Show the plan, change nothing, exit 0                          |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ name, scope, project, deleted, changed }
```

### Exit codes

| Code | Meaning                                                                                |
| ---- | -------------------------------------------------------------------------------------- |
| 0    | deleted                                                                                |
| 2    | needs --yes without a terminal                                                         |
| 4    | not allowed: organization variables need an organization-wide key of an owner or admin |
| 5    | no such variable                                                                       |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal variables list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
