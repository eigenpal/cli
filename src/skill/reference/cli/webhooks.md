# eigenpal webhooks

The `eigenpal webhooks` commands.

| Command                                                        | What it does                                                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `eigenpal webhooks get <automation>`                           | Which credentials the webhook of a workflow or agent has and who last set one (`ownerId`). Values are never shown. |
| `eigenpal webhooks rotate <automation>`                        | Create the secret URL or bearer secret of a webhook, or replace it. The new value is printed once.                 |
| `eigenpal webhooks revoke <automation>`                        | Revoke the secret URL, the bearer secret, or both (without --kind).                                                |
| `eigenpal webhooks signing-secret set <automation> [@file\|-]` | Store the sender's signing secret (from @file or stdin, never the command line). It is never shown again.          |
| `eigenpal webhooks signing-secret clear <automation>`          | Clear the signing secret. Signed requests fail until a new one is set.                                             |
| `eigenpal webhooks verify-token set <automation> [@file\|-]`   | Store the verify token a query handshake must present (Meta hub.verify_token), from @file or stdin.                |
| `eigenpal webhooks verify-token clear <automation>`            | Clear the verify token. Handshakes that need it fail until a new one is set.                                       |

## eigenpal webhooks get

Which credentials the webhook of a workflow or agent has and who last set one (`ownerId`). Values are never shown.

```text
eigenpal webhooks get <automation>
```

### Examples

```bash
eigenpal webhooks get slack-events
eigenpal webhooks get slack-events --json
eigenpal webhooks get slack-events --env prod
```

### Arguments

| Argument     | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `automation` | Name, path or id of a workflow or agent with a webhook trigger (required) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, project, url, secretUrl, bearer, signingSecret, previousSigningSecretExpiresAt, verifyToken, ownerId }
```

### Exit codes

| Code | Meaning                                                                |
| ---- | ---------------------------------------------------------------------- |
| 0    | shown                                                                  |
| 4    | not signed in or not allowed                                           |
| 5    | no such automation, it is not deployed, or you are not a Manager of it |

Reads only; never asks.

See also: `eigenpal webhooks rotate <automation>`.

## eigenpal webhooks rotate

Create the secret URL or bearer secret of a webhook, or replace it. The new value is printed once.

Replacing one stops the old value at once. Runs then act as you (the owner of the API key), or as the project's webhook service account when the live trigger names a signingSecret variable. A project API key cannot do this; use an organization key.

```text
eigenpal webhooks rotate <automation>
```

### Examples

```bash
eigenpal webhooks rotate slack-events
eigenpal webhooks rotate deploy-hook --kind bearer
eigenpal webhooks rotate slack-events --env prod --yes --json
```

### Arguments

| Argument     | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `automation` | Name, path or id of a workflow or agent with a webhook trigger (required) |

### Flags

| Flag                   | Meaning                                                          |
| ---------------------- | ---------------------------------------------------------------- |
| `--kind <url\|bearer>` | The secret URL (url) or the bearer secret (bearer) (default url) |
| `--dry-run`            | Show the plan, change nothing, exit 0                            |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, project, kind, created, webhookUrl, secret, url, changed }
```

### Exit codes

| Code | Meaning                                                                                                                                                          |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | created or rotated                                                                                                                                               |
| 2    | replacing one needs --yes without a terminal                                                                                                                     |
| 4    | not allowed: you need Manager on the automation and a key that is not a project key                                                                              |
| 5    | no such automation, it is not deployed, or you are not a Manager of it                                                                                           |
| 6    | the live version has no webhook trigger or does not accept this kind of credential, or it verifies Twilio signatures and the installation has no public base URL |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal webhooks revoke <automation>`.

## eigenpal webhooks revoke

Revoke the secret URL, the bearer secret, or both (without --kind).

```text
eigenpal webhooks revoke <automation>
```

### Examples

```bash
eigenpal webhooks revoke slack-events --kind url --yes
eigenpal webhooks revoke slack-events --dry-run
eigenpal webhooks revoke deploy-hook --yes
```

### Arguments

| Argument     | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `automation` | Name, path or id of a workflow or agent with a webhook trigger (required) |

### Flags

| Flag                   | Meaning                                            |
| ---------------------- | -------------------------------------------------- |
| `--kind <url\|bearer>` | The secret URL (url) or the bearer secret (bearer) |
| `--dry-run`            | Show the plan, change nothing, exit 0              |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, project, url, secretUrl, bearer, signingSecret, previousSigningSecretExpiresAt, verifyToken, ownerId, changed }
```

### Exit codes

| Code | Meaning                                                                |
| ---- | ---------------------------------------------------------------------- |
| 0    | revoked (changed false when there was nothing to revoke)               |
| 2    | needs --yes without a terminal                                         |
| 5    | no such automation, it is not deployed, or you are not a Manager of it |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal webhooks rotate <automation>`.

## eigenpal webhooks signing-secret set

Store the sender's signing secret (from @file or stdin, never the command line). It is never shown again.

The replaced secret keeps verifying for --grace seconds (default 86400) so the sender can switch without gaps. Runs then act as you. When the live trigger names a signingSecret variable, this secret is ignored and runs act as the project's webhook service account.

```text
eigenpal webhooks signing-secret set <automation> [@file|-]
```

### Examples

```bash
eigenpal webhooks signing-secret set github-prs @secret.txt
eigenpal webhooks signing-secret set github-prs - < secret.txt
eigenpal webhooks signing-secret set stripe-payments @whsec.txt --grace 3600
```

### Arguments

| Argument     | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `automation` | Name, path or id of a workflow or agent with a webhook trigger (required) |
| `value`      | @file to read a file, or - for stdin (without one a terminal asks for it) |

### Flags

| Flag                | Meaning                                                                   |
| ------------------- | ------------------------------------------------------------------------- |
| `--grace <seconds>` | How long the replaced secret keeps verifying, 0 to 604800 (default 86400) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, project, url, secretUrl, bearer, signingSecret, previousSigningSecretExpiresAt, verifyToken, ownerId, changed }
```

### Exit codes

| Code | Meaning                                                                              |
| ---- | ------------------------------------------------------------------------------------ |
| 0    | set                                                                                  |
| 2    | the secret was given as an argument, is empty, or --grace is not a number of seconds |
| 4    | not allowed: you need Manager on the automation and a key that is not a project key  |
| 5    | no such automation, it is not deployed, or you are not a Manager of it               |
| 6    | the trigger verifies Twilio signatures and the installation has no public base URL   |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal webhooks signing-secret clear <automation>`.

## eigenpal webhooks signing-secret clear

Clear the signing secret. Signed requests fail until a new one is set.

```text
eigenpal webhooks signing-secret clear <automation>
```

### Examples

```bash
eigenpal webhooks signing-secret clear github-prs --yes
eigenpal webhooks signing-secret clear github-prs --dry-run
eigenpal webhooks signing-secret clear github-prs --env prod --yes
```

### Arguments

| Argument     | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `automation` | Name, path or id of a workflow or agent with a webhook trigger (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, project, url, secretUrl, bearer, signingSecret, previousSigningSecretExpiresAt, verifyToken, ownerId, changed }
```

### Exit codes

| Code | Meaning                                                                |
| ---- | ---------------------------------------------------------------------- |
| 0    | cleared                                                                |
| 2    | needs --yes without a terminal                                         |
| 5    | no such automation, it is not deployed, or you are not a Manager of it |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal webhooks signing-secret set <automation>`.

## eigenpal webhooks verify-token set

Store the verify token a query handshake must present (Meta hub.verify_token), from @file or stdin.

```text
eigenpal webhooks verify-token set <automation> [@file|-]
```

### Examples

```bash
eigenpal webhooks verify-token set whatsapp-inbox @token.txt
eigenpal webhooks verify-token set whatsapp-inbox - < token.txt
eigenpal webhooks verify-token set whatsapp-inbox @token.txt --env prod
```

### Arguments

| Argument     | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `automation` | Name, path or id of a workflow or agent with a webhook trigger (required) |
| `value`      | @file to read a file, or - for stdin (without one a terminal asks for it) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, project, url, secretUrl, bearer, signingSecret, previousSigningSecretExpiresAt, verifyToken, ownerId, changed }
```

### Exit codes

| Code | Meaning                                                                             |
| ---- | ----------------------------------------------------------------------------------- |
| 0    | set                                                                                 |
| 2    | the token was given as an argument or is empty                                      |
| 4    | not allowed: you need Manager on the automation and a key that is not a project key |
| 5    | no such automation, it is not deployed, or you are not a Manager of it              |

Changes nothing that cannot be undone; never asks.

See also: `eigenpal webhooks verify-token clear <automation>`.

## eigenpal webhooks verify-token clear

Clear the verify token. Handshakes that need it fail until a new one is set.

```text
eigenpal webhooks verify-token clear <automation>
```

### Examples

```bash
eigenpal webhooks verify-token clear whatsapp-inbox --yes
eigenpal webhooks verify-token clear whatsapp-inbox --dry-run
eigenpal webhooks verify-token clear whatsapp-inbox --env prod --yes
```

### Arguments

| Argument     | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `automation` | Name, path or id of a workflow or agent with a webhook trigger (required) |

### Flags

| Flag        | Meaning                               |
| ----------- | ------------------------------------- |
| `--dry-run` | Show the plan, change nothing, exit 0 |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ id, automation, project, url, secretUrl, bearer, signingSecret, previousSigningSecretExpiresAt, verifyToken, ownerId, changed }
```

### Exit codes

| Code | Meaning                                                                |
| ---- | ---------------------------------------------------------------------- |
| 0    | cleared                                                                |
| 2    | needs --yes without a terminal                                         |
| 5    | no such automation, it is not deployed, or you are not a Manager of it |

Asks for confirmation: without a terminal it needs `--yes`; `--dry-run` shows the plan and changes nothing.

See also: `eigenpal webhooks verify-token set <automation>`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
