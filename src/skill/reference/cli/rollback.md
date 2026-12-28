# eigenpal rollback

Make the previous live build (or a release) live again here.

It acts in one environment (--env picks it). Git does not change; runs in progress finish on the build they started on. The release it leaves is withdrawn unless --keep-release. The build goes live at once, so --no-wait changes nothing.

```text
eigenpal rollback [version]
```

## Examples

```bash
eigenpal rollback --dry-run
eigenpal rollback --env prod --yes
eigenpal rollback 1.7.0 --env staging --yes
eigenpal rollback --keep-release --yes
```

## Arguments

| Argument  | Meaning                                                |
| --------- | ------------------------------------------------------ |
| `version` | Release to go back to (default: the previous live one) |

## Flags

| Flag                   | Meaning                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `--keep-release`       | Do not withdraw the release it leaves                                    |
| `--plan <id>`          | Only do the plan with this id, as --dry-run printed it                   |
| `--dry-run`            | Show the plan, change nothing, exit 0                                    |
| `--no-wait`            | Return as soon as it is started (--no-wait)                              |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3 |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ project, environment, from{release,commit,buildId}, to{release,commit,buildId}, status, changed, withdrawn[], restored[], goesLiveNext{commit,buildId}, url, next[] }
```

## Exit codes

| Code | Meaning                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------- |
| 0    | rolled back, or that release is live already (or the plan, with --dry-run)                               |
| 2    | needs --yes without a terminal, or an environment given as the version: use --env                        |
| 4    | not allowed by the release rules: ask an organization admin                                              |
| 5    | no such release: eigenpal releases list                                                                  |
| 6    | nothing earlier to go back to, or what is live changed after the plan was shown: nothing was rolled back |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal releases list`, `eigenpal status`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
