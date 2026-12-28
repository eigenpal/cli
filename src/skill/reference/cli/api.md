# eigenpal api

Call the REST API with your sign-in and print the response body. For everything without a command.

```text
eigenpal api <METHOD> <path>
```

## Examples

```bash
eigenpal api GET '/v1/runs?limit=1'
eigenpal api GET /v1/runs --query state=failed --paginate
eigenpal api POST /v1/runs/exec_8f2a/cancel --yes
eigenpal api PATCH /v1/projects/finance-ops --data @patch.json --yes
```

## Arguments

| Argument | Meaning                                    |
| -------- | ------------------------------------------ |
| `method` | GET, POST, PUT, PATCH or DELETE (required) |
| `path`   | Path as in the API reference (required)    |

## Flags

| Flag                      | Meaning                               |
| ------------------------- | ------------------------------------- |
| `--data <json\|@file\|->` | Request body                          |
| `--query <key=value>`     | Query parameter (repeatable)          |
| `--paginate`              | Follow every page and print one array |

## Output

Printed as it is; `--json` wraps it.

```text
{ the response body }
```

## Exit codes

| Code | Meaning                                                |
| ---- | ------------------------------------------------------ |
| 0    | the server answered 2xx                                |
| 1    | the server refused the request or failed: see error    |
| 2    | a method other than GET needs --yes without a terminal |
| 4    | not signed in or not allowed                           |
| 5    | the server answered 404                                |
| 6    | the server answered 409: the state does not allow it   |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal docs search api`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
