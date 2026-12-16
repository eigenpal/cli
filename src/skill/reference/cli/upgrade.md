# eigenpal upgrade

Move a project written for SDK 1.0 to SDK 1.1.

Run it before you install the new SDK: it raises @eigenpal/automations in package.json to 1.1 (then run npm install) and rewrites the source that changed: the timeout and retry of createWorkflow become stepTimeout and stepRetry (timeout and retry now limit the whole run), an agent title becomes its description or goes, and a bare JSON Schema object in inputSchema or outputSchema is wrapped in jsonSchema(...). It reads TypeScript, never runs it. What it cannot rewrite safely is left as written and named with file and line. A project whose SDK is already 1.1 or later is left as it is (its timeout and retry are the new ones); --from 1.0 says its source is still written for 1.0. A second run changes nothing. A server build of a project on SDK 1.0 is refused until you run it; what is live keeps running.

```text
eigenpal upgrade
```

## Examples

```bash
eigenpal upgrade --dry-run
eigenpal upgrade
eigenpal upgrade --dry-run --json
eigenpal upgrade --from 1.0
```

## Flags

| Flag           | Meaning                                                          |
| -------------- | ---------------------------------------------------------------- |
| `--from <1.0>` | Rewrite the source though the SDK in package.json is already 1.1 |
| `--dry-run`    | Show the plan, change nothing, exit 0                            |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ applied (false with --dry-run), skipped (why nothing was done: the SDK is already 1.1 or later, or null), changes[] (one line each: file, line and what changed), left[] (what to rewrite by hand, with file and line), files[] (the files written, or that would be), changed, next[], agentsToCheck[] (agents whose Studio settings 1.1 no longer reads: note them in Studio first and put them in agent.ts) }
```

## Exit codes

| Code | Meaning                                     |
| ---- | ------------------------------------------- |
| 0    | upgraded, or nothing to do (also --dry-run) |
| 5    | not in a project: cd into one               |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal check`, `eigenpal release <patch|minor|major|X.Y.Z>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
