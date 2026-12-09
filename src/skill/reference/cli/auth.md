# eigenpal auth

Sign in to an EigenPal server and switch between saved sign-ins.

| Command                                    | What it does                                                                                             |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `eigenpal auth login`                      | Sign in with an API key and save it as a profile. Opens Studio to create a key, or reads one from stdin. |
| `eigenpal auth logout [profile]`           | Remove a saved sign-in (default: the active one).                                                        |
| `eigenpal auth list`                       | The sign-ins: EIGENPAL_API_KEY when it is set, and the saved ones, with the one in use marked.           |
| `eigenpal auth use <profile>`              | Make a saved sign-in the active one.                                                                     |
| `eigenpal auth git-credential [operation]` | Git credential helper for EigenPal Git remotes (git runs it for you).                                    |

## eigenpal auth login

Sign in with an API key and save it as a profile. Opens Studio to create a key, or reads one from stdin.

The global --profile names the profile to save (default: named after the organization).

```text
eigenpal auth login
```

### Examples

```bash
eigenpal auth login
eigenpal auth login --base-url https://dev.example.com
eigenpal auth login --with-token --base-url https://dev.example.com < key.txt
eigenpal auth login --with-token --profile finance-dev < key.txt
```

### Flags

| Flag           | Meaning                                 |
| -------------- | --------------------------------------- |
| `--with-token` | Read an API key from stdin (no browser) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ profile, server, user, organization, keyProject, active, changed, next }
```

### Exit codes

| Code | Meaning                                         |
| ---- | ----------------------------------------------- |
| 0    | signed in                                       |
| 2    | no terminal and no --with-token                 |
| 4    | the key was refused: create a new one in Studio |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal status`, `eigenpal auth list`.

## eigenpal auth logout

Remove a saved sign-in (default: the active one).

```text
eigenpal auth logout [profile]
```

### Examples

```bash
eigenpal auth logout
eigenpal auth logout finance-dev
eigenpal auth logout finance-dev --json
```

### Arguments

| Argument  | Meaning      |
| --------- | ------------ |
| `profile` | Profile name |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ profile, removed, active, changed }
```

### Exit codes

| Code | Meaning                             |
| ---- | ----------------------------------- |
| 0    | removed                             |
| 5    | no such profile: eigenpal auth list |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal auth list`.

## eigenpal auth list

The sign-ins: EIGENPAL_API_KEY when it is set, and the saved ones, with the one in use marked.

```text
eigenpal auth list
```

### Examples

```bash
eigenpal auth list
eigenpal auth list --json
eigenpal auth list --no-json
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
{ items[]{profile,source,server,organization,keyProject,active}, nextCursor }
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | listed  |

Reads only; never asks.

See also: `eigenpal auth use <profile>`.

## eigenpal auth use

Make a saved sign-in the active one.

```text
eigenpal auth use <profile>
```

### Examples

```bash
eigenpal auth use finance-dev
eigenpal auth use finance-prod
eigenpal auth use finance-dev --json
```

### Arguments

| Argument  | Meaning                 |
| --------- | ----------------------- |
| `profile` | Profile name (required) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ profile, server, organization, changed }
```

### Exit codes

| Code | Meaning                             |
| ---- | ----------------------------------- |
| 0    | switched                            |
| 5    | no such profile: eigenpal auth list |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal auth list`, `eigenpal status`.

## eigenpal auth git-credential

Git credential helper for EigenPal Git remotes (git runs it for you).

`eigenpal clone`, `eigenpal link` and `eigenpal init` set it as the credential helper of the EigenPal Git remote in the repository, so plain `git pull` and `git push` sign in with your EigenPal API key. Git calls it with `get` and the request (protocol, host, path) on stdin; it answers `username` and `password` only for that remote, from the profile the clone is pinned to, or `EIGENPAL_API_KEY`. `store` and `erase` do nothing: the key stays in your EigenPal profile. Set `EIGENPAL_CLI_HELPER_COMMAND` to make clone and link write another command.

```text
eigenpal auth git-credential [operation]
```

### Examples

```bash
git config --get-all credential.https://git.eigenpal.com/projects/prj_1.git.helper
git config credential.https://git.eigenpal.com/projects/prj_1.git.helper "!eigenpal auth git-credential"
printf "protocol=https\nhost=git.eigenpal.com\npath=projects/prj_1.git\n\n" | eigenpal auth git-credential get
```

### Arguments

| Argument    | Meaning                                |
| ----------- | -------------------------------------- |
| `operation` | get, store or erase (only get answers) |

### Output

Printed as it is; `--json` wraps it.

```text
{ the credential in the git credential format (username, password), or nothing }
```

### Exit codes

| Code | Meaning                                                                                   |
| ---- | ----------------------------------------------------------------------------------------- |
| 0    | answered; empty when it has no credential for that remote (git then asks the next helper) |

Reads only; never asks.

See also: `eigenpal clone`, `eigenpal link`, `eigenpal auth login`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
