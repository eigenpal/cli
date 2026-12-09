# eigenpal promote

Open the request that moves the latest release into the next environment. Merging the request is the approval.

Run it where releases are made (Dev, the first environment), signed in there only: the request opens in the target repository, and nobody signs in to the target environment. It promotes one thing: the latest release of that environment, the newest release that is not withdrawn on the branch the environment tracks. An older release, a commit or a branch is not promoted, and without a release there is nothing to promote: make one first with `eigenpal release` on a branch, or with New release in Studio. Whether the release passed a pull request check is not asked: an unchecked release is promoted. A release with no build yet is built first (the plan says so); a withdrawn release is passed over until `eigenpal releases restore`. A newer promotion closes the older open request. When the target already runs the same code under an older release (one commit released twice), promoting re-labels it: the request changes no files, and once merged the target shows the new release (`relabel` names both). It ends when the request is open (exit 0; `note` says where the check of the receiving environment stands): a person approves by merging it, so your part ends there. --wait follows it until it is live in the target. The default --timeout of 30m covers a check queued behind other requests (a Prod check takes about one a minute); on a terminal each step is a line as it happens, piped the final document lists them in `waited`.

```text
eigenpal promote [version]
```

## Examples

```bash
eigenpal promote --dry-run
eigenpal promote 1.7.0 --to staging --yes
eigenpal promote --to prod --wait --yes
eigenpal promote --to staging --create-branch --yes
```

## Arguments

| Argument  | Meaning                                                                                  |
| --------- | ---------------------------------------------------------------------------------------- |
| `version` | The release you expect to promote: refused unless it is the latest (default: the latest) |

## Flags

| Flag                   | Meaning                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `--to <environment>`   | Target environment (default: the next of the chain)                                                    |
| `--create-branch`      | Create the target environment's branch from its repository's default branch when it does not exist yet |
| `--wait`               | Follow it to its end                                                                                   |
| `--timeout <duration>` | How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3                               |
| `--dry-run`            | Show the plan, change nothing, exit 0                                                                  |

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ project, version, environment, from, request{url,state,check}, status, note, jump{from,to,releases[],withdrawn[]}, relabel{from,to}, closed[]{number,url}, changed, url, waited{durationMs,steps[]{atMs,message}}, next[] }
```

## Exit codes

| Code | Meaning                                                                                                                                                                                                               |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | the request is open: merging it is a person's step (with --wait: live there)                                                                                                                                          |
| 2    | needs --yes without a terminal                                                                                                                                                                                        |
| 3    | with --wait: not live when the timeout ran out; still building the source: run the command in next                                                                                                                    |
| 4    | not allowed by the release rules: ask an organization admin                                                                                                                                                           |
| 5    | no such release or environment: eigenpal releases list                                                                                                                                                                |
| 6    | with --wait: the receiving environment's verification failed; no release yet; the release named is not the latest; or the target branch does not exist (add --create-branch) or could not be created: follow the hint |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal status`, `eigenpal rollback`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
