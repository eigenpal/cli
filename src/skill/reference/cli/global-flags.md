# Global flags

Valid on every command, written after it.

## Output

JSON mode is on with `--json` or when stdout is not a terminal. Then stdout holds exactly one JSON document and stderr stays empty unless it is a terminal, so merging the two streams is safe. Warnings are in the document as `warnings: [{ code, message }]` (always present, `[]` when none); progress lines only show on a terminal.

## Flags

| Flag                | Meaning                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| `--json, --no-json` | One JSON document on stdout, warnings inside it (automatic when piped); --no-json for human output |
| `-y, --yes`         | Answer yes to the confirmation                                                                     |
| `-q, --quiet`       | No progress on stderr; results and errors still print                                              |
| `--project <slug>`  | The project to act on                                                                              |
| `--env <name>`      | The environment to act on (dev, staging, prod); also EIGENPAL_ENV                                  |
| `--profile <name>`  | The saved sign-in to use                                                                           |
| `--base-url <url>`  | The server, for one command                                                                        |

## Environment variables

A flag wins over its variable.

| Variable              | Meaning                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `EIGENPAL_API_KEY`    | An API key to use instead of a saved sign-in (CI)                                                               |
| `EIGENPAL_BASE_URL`   | The server of EIGENPAL_API_KEY (default the hosted service), as --base-url                                      |
| `EIGENPAL_PROFILE`    | The saved sign-in to use, as --profile                                                                          |
| `EIGENPAL_PROJECT`    | The project to act on, as --project                                                                             |
| `EIGENPAL_ENV`        | The environment to act on, as --env (not with --profile or --base-url)                                          |
| `EIGENPAL_OUTPUT`     | `human` or `json`: the output when stdout is not a terminal                                                     |
| `EIGENPAL_CONFIG_DIR` | The folder of the saved sign-ins (credentials.json); default $XDG_CONFIG_HOME/eigenpal, else ~/.config/eigenpal |
