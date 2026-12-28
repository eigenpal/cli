# Global flags

Valid on every command, written after it.

## Output

JSON mode is on with `--json` or when stdout is not a terminal. Then stdout holds exactly one JSON document and stderr stays empty unless it is a terminal, so merging the two streams is safe, except with a command that waits for a run or an experiment (`eval`, `run`, `release`): it writes a `waiting:` or `warning:` line there that you need before it ends. Any command also writes a `waiting:` line there when a server has not answered a request after 10 seconds, or a file is still on its way to it, and again every 30 seconds: it names the server, and Ctrl+C stops the command. `-q` keeps both kinds of `waiting:` line away. Warnings are in the document as `warnings: [{ code, message }]` (always present, `[]` when none); progress lines only show on a terminal.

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

## Versions

`eigenpal --version` prints the CLI version and, when signed in, the version and address of the server (`server unreachable` when it does not answer within about 2 seconds). JSON: `{ version, server: { version, url, reachable }, cliVersionWarning }`. The CLI should match the server: when it is on another major or minor version, or behind it, every JSON document carries `cliVersionWarning` with the command that installs the matching CLI (`npm i -g @eigenpal/cli@<server version>`), and a person sees the same line on stderr at most once a day per server.

## Environment variables

A flag wins over its variable.

| Variable              | Meaning                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `EIGENPAL_API_KEY`    | An API key to use instead of a saved sign-in (CI)                                                                 |
| `EIGENPAL_BASE_URL`   | The server of EIGENPAL_API_KEY (default the hosted service), as --base-url                                        |
| `EIGENPAL_PROFILE`    | The saved sign-in to use, as --profile                                                                            |
| `EIGENPAL_PROJECT`    | The project to act on, as --project                                                                               |
| `EIGENPAL_ENV`        | The environment to act on, as --env (not with --profile or --base-url)                                            |
| `EIGENPAL_OUTPUT`     | `human` or `json`: the output when stdout is not a terminal                                                       |
| `EIGENPAL_CONFIG_DIR` | The folder of the saved sign-ins (credentials.json); default $XDG_CONFIG_HOME/eigenpal, else ~/.config/eigenpal   |
| `NODE_EXTRA_CA_CERTS` | Read by Node.js: a PEM file with the certificate of your organization's own authority, for a server that uses one |
| `NODE_USE_ENV_PROXY`  | Read by Node.js (22.21 or later): `1` sends requests through the proxy in HTTPS_PROXY, which it ignores otherwise |
