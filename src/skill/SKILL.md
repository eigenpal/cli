---
name: eigenpal
description: Use the EigenPal CLI to build, check, run, evaluate and release the workflows and agents of an EigenPal project, and to read runs, experiments, datasets and reviews.
license: Apache-2.0
compatibility: Requires eigenpal CLI.
metadata:
  author: eigenpal
  version: '1.0'
  generatedBy: 'eigenpal@__CLI_VERSION__'
---

# EigenPal CLI

An EigenPal project stores workflows, agents, parsers, extractors,
verification queues, datasets and evaluators in Git.
Edit, commit and push with Git. Use the CLI to check, run, evaluate, inspect
and release automations.

## Principles

1. **JSON.** Piped stdout is one JSON document. Errors return
   `{ "error": { code, message, hint, next, exitCode } }`. Branch on
   `error.code`, never the message.
2. **`next`.** Follow the commands in results and errors. A wrong command
   or flag exits 2 and suggests the correction.
3. **`--dry-run` and `--yes`.** Anything consequential (`release`, `promote`,
   `rollback`, every `delete` and `cancel`, approving or rejecting a review)
   first answers `confirmation_required` (exit 2) with the plan. Show the plan
   to the user. Rerun with `--yes` only when the user asked for that action.
   `--dry-run` shows the plan and changes nothing. Never approve, reject,
   release, promote or roll back on your own initiative.
4. **Waiting.** `run`, `eval` and `release` report progress on stderr every
   30s and write the result to stdout. Set a limit with `--timeout 90s`
   (units required). On exit 3, run `next` and avoid starting duplicate work.
5. **Secrets never go in arguments.** `eigenpal variables set NAME @key.txt --secret`
   reads the value from a file (`-` reads stdin).

| Exit | Meaning | Do |
| --- | --- | --- |
| 0 | Done, outcome good (also `--dry-run`) | Go on |
| 1 | Ran, outcome bad: a run or example failed, `check` found errors, server failed | Read `error.code` or the result |
| 2 | The command is wrong or needs `--yes` | Fix the command |
| 3 | Started, outcome not known yet | Run `next` |
| 4 | Not signed in or not allowed; `not_checked`: eval checked nothing | Ask the user; for `not_checked` do `next[0]` |
| 5 | The thing named does not exist | Check the name with a `list` |
| 6 | The state does not allow it yet | Do what `hint` says, then retry |

## Where you are

- Run `eigenpal --version` first. If CLI and server versions differ or JSON
  includes `cliVersionWarning`, tell the user and suggest the indicated
  `npm i -g @eigenpal/cli@<server version>` command.
- Inside a clone, the folder selects the project and sign-in. Outside,
  pass `--project <slug>`. Local checks, draft runs and draft evals require a clone.
- `eigenpal clone <project>` prints the project folder (`path`). Follow
  `next[0]` to enter it.
- **A GitHub or GitLab repository that is no project yet:** `git clone <url>`,
  `cd` into it, `eigenpal init` (writes a blank starter into the clone, no
  sign-in), `git add . && git commit -m "Add EigenPal project"`,
  then `eigenpal projects create --dry-run` (what goes live) and
  `eigenpal projects create --yes`. It pushes that commit to the production
  branch, creates the project and links the clone; that commit goes live at once.
  Importing a repository needs an owner or admin role.
- **A clone that is not linked** (commands answer `project_required`):
  `eigenpal link` finds the project from the Git origin.
- Read environment names with `eigenpal status` before using `--env <name>`
  or `promote --to <name>`.
- **Signing in without a terminal:** set `EIGENPAL_API_KEY` (and
  `EIGENPAL_BASE_URL` for a self-hosted server), or pipe a key to
  `eigenpal auth login --with-token`.

## Task to command

| Task | The one command |
| --- | --- |
| Who am I, which project, what is live per environment | `eigenpal status` |
| Projects I can open | `eigenpal projects list` |
| Get the source | `eigenpal clone <project>` |
| Make a project from a GitHub or GitLab repository | `eigenpal projects create` |
| Automations of the project | `eigenpal automations list` |
| Inputs, output schema and a ready `run` command | `eigenpal automations get <automation>` |
| Check before running or releasing | `eigenpal check` (`--fix` writes generated types and formatting) |
| Check before every push and in CI | `eigenpal setup` |
| Run my local change as a draft (nothing live changes) | `eigenpal run <automation> --input <name>=<value>` |
| Run with the whole input as JSON | `eigenpal run <automation> --input @input.json` (`$file` paths relative to it) |
| Run what is live | `eigenpal run <automation>@live` |
| Grade the local source on the dataset | `eigenpal eval <automation>` |
| Add a dataset example from a case you have | Write `<automation>/dataset/<name>/input.json` and `expected.json` by hand |
| Turn a run into a dataset example | `eigenpal datasets add --from-run <run>` |
| Find runs | `eigenpal runs list --automation <automation>` |
| One run: status, output, failed step | `eigenpal runs get <run>` |
| Ship a pushed branch | `eigenpal release patch` (or `minor`, `major`) |
| Move a release to the next environment | `eigenpal promote <version> --to <environment>` |
| Releases and where each is live | `eigenpal releases list` |
| Runs waiting for a person | `eigenpal reviews list` |
| Have people check a record | `eigenpal verification submit <queue> @record.json` |
| Set a variable or secret | `eigenpal variables set <NAME>` |
| Anonymize documents (a new batch for a person to review) | `eigenpal anonymize <path...> --wait` |
| An anonymizer batch: status and quality counts; the copies | `eigenpal anonymize-batches get <batch>`, `eigenpal anonymize-batches download <batch> --out <folder>` |
| Read the docs | `eigenpal docs read <topic>`, `eigenpal docs search <words>` |

`eigenpal <command> --help` prints examples, flags, the JSON keys of the
result and the exit codes.

## The loop

```bash
eigenpal clone finance-ops
cd <path>                                        # next[0] of the clone result
eigenpal automations get payment-review          # input names; never guess them
git switch -c <user>/<change>                   # a new branch nobody else uses (<user>: your name)
# edit its workflow.ts (the folder is `path` in automations list)
eigenpal check payment-review
eigenpal run payment-review --input amount=1000  # a draft: nothing live changes
eigenpal eval payment-review                     # exit 1 when an example fails
git commit -am "<what changed>" && git push -u origin <user>/<change>
eigenpal release patch --dry-run                 # the plan; then --yes only when the user asked
```

- In a clone, `run` and `eval` use the local source (uncommitted changes
  included) as a draft.
- "Nothing was checked" (exit 4, error `not_checked`) is not a pass: do
  `next[0]` (it adds the evaluator or example), then `next[1]` reruns eval.
- A run that waits for a person ends `waiting` (exit 0); `next` names
  `eigenpal reviews get <task>`.
- Never push to the tracked branch. `release` merges a successful build
  and skips evals. Run `eigenpal eval <automation>@<branch>` first.
- After a release, start the next change from the tracked branch
  (`eigenpal docs read cli/release-and-promote` says why).

## Writing automations

The folder containing `workflow.ts` or `agent.ts` names the automation.
Read `eigenpal docs read reference/designing-automations` and the installed
`node_modules/@eigenpal/automations/AUTHORING.md`. Run `eigenpal check` for
file and line diagnostics.

- Give the workflow, every step and every block a `description` (what it does
  and why, one sentence), and fields `.describe('...')`.
- Keep a platform step's `input` to field reads, values and template strings;
  put logic (`.map`, `JSON.stringify`, `? :`) in a `code` step first. Fix every
  `computed-input` warning of `eigenpal check`.

An agent is `createAgent({ description, instructions, inputSchema, outputSchema })`;
every field is optional. Use a `model` id from `eigenpal models list`.
For both kinds `timeout` limits the whole run. The same `triggers` settings
apply to workflows and agents. Studio (`manual`) and `api` default to on.
For inbound mail, declare `email.aliases` with an address and an explicit
allowlist. Use `emailInputSchema` for the whole message or `email.inputMapping`
for an existing schema. For set times, declare `cron: '0 6 * * *'` (UTC), or
`cron: { schedule, enabled: false }` to keep it off; no input field may be
required. Only live automations receive email and webhooks or
run on schedule.

## More on demand

Read the topic before doing the task:

| Topic | Command |
| --- | --- |
| Step types, blocks, agents, variables, document parsing | `eigenpal docs read cli/add-an-automation` |
| Files: templates, instructions, documents, skills (import to use) | `eigenpal docs read sdks/automations/files` |
| Manual, API, email and schedule triggers, sender lists and file mapping | `eigenpal docs read guides/triggers` |
| Inbound webhooks, signing secrets and test events | `eigenpal docs read guides/webhook-triggers` |
| Change an automation without touching live | `eigenpal docs read cli/change-an-automation` |
| Datasets, evaluators, ground truth, PDFs as text input, proving a rule change | `eigenpal docs read cli/datasets-and-evaluators` |
| Runs: reading, waiting, comparing, runs that wait for a person | `eigenpal docs read cli/runs-and-reviews` |
| Releases, approval, conflicts, promotion, rollback | `eigenpal docs read cli/release-and-promote` |
| Every setting of every step type | `eigenpal docs read reference/step-types` |
| Every evaluator and its options | `eigenpal docs read reference/evaluators` |
| One command in full | `eigenpal docs read cli/<command>` |
| Every error code | `eigenpal docs read cli/errors` |
