# eigenpal completion

Print a shell completion script for bash, zsh or fish.

```text
eigenpal completion <shell>
```

## Examples

```bash
eigenpal completion zsh > "${fpath[1]}/_eigenpal"
eigenpal completion bash > /usr/local/etc/bash_completion.d/eigenpal
eigenpal completion fish > ~/.config/fish/completions/eigenpal.fish
```

## Arguments

| Argument | Meaning                      |
| -------- | ---------------------------- |
| `shell`  | bash, zsh or fish (required) |

## Output

Printed as it is; `--json` wraps it.

```text
{ the script }
```

## Exit codes

| Code | Meaning                          |
| ---- | -------------------------------- |
| 0    | printed                          |
| 2    | unknown shell: bash, zsh or fish |

Reads only; never asks.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
