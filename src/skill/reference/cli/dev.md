# eigenpal dev

Sync the local source as a draft while you edit; nothing live changes.

Without a terminal it prints one JSON line per event (ready, synced, broken, fixed, added, removed, dataset_failed, dataset_synced, error, stopped). An automation whose dataset/ folder did not reach its draft is listed as dataset_not_synced, with the reason, instead of ready.

```text
eigenpal dev
```

## Examples

```bash
eigenpal dev
eigenpal dev --no-open
eigenpal dev --name review-session
```

## Flags

| Flag            | Meaning                                                 |
| --------------- | ------------------------------------------------------- |
| `--name <name>` | Session name shown in Studio (default: host name)       |
| `--open`        | Open Studio, or --no-open (default: only in a terminal) |

## Output

Printed as it is; `--json` wraps it.

```text
{ event, session, url, automations[]{kind,name,state,error} }
```

## Exit codes

| Code | Meaning                            |
| ---- | ---------------------------------- |
| 0    | stopped                            |
| 4    | not signed in: eigenpal auth login |
| 5    | not in a project: cd into one      |
| 130  | interrupted                        |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal run <automation>`, `eigenpal status`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
