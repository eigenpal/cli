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

An EigenPal project is a Git repository. Workflows, agents, datasets and
evaluators are files in it: you change them with an editor, `git commit` and
`git push`. The CLI does what Git cannot: it checks the project, runs
automations on the server, shows records (runs, experiments, releases,
reviews) and makes releases. It never wraps a git command.

## Principles

1. **JSON.** When stdout is not a terminal you get one JSON document, without
   `--json`. An error is `{ "error": { code, message, hint, next, exitCode } }`.
   Branch on `error.code`, never on the message.
2. **`next`.** Results and errors carry `next`: what to do now, ready to run.
   Run it instead of guessing. A wrong command or flag exits 2 with the right
   one in `next`.
3. **`--dry-run` and `--yes`.** Anything consequential (`release`, `promote`,
   `rollback`, every `delete` and `cancel`, approving or rejecting a review)
   first answers `confirmation_required` (exit 2) with the plan. Show the plan
   to the user. Rerun with `--yes` only when the user asked for that action.
   `--dry-run` shows the plan and changes nothing. Never approve, reject,
   release, promote or roll back on your own initiative.
4. **Waiting.** `run`, `eval` and `release` wait for the outcome; stdout is
   the result at the end, stderr a `waiting: ...` line every 30s (a run with
   AI steps often takes a minute or more).
   `--timeout 90s` bounds the wait (the unit is required); when it runs out, exit 3: run `next`, never
   start the work again.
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

- **Check versions first:** run `eigenpal --version`. It prints the CLI and
  the server version. When they differ (or any JSON result carries
  `cliVersionWarning`), tell the user and suggest the install command it
  names (`npm i -g @eigenpal/cli@<server version>`) before going on.
- **Inside a clone:** the project and the sign-in come from the folder.
- **Outside a clone, pass `--project <slug>`** on every command. Records
  (`automations`, `runs`, `releases`, `variables`, `status`) work that way;
  `check`, draft `run` and `eval` need the clone.
- **Get the clone:** `eigenpal clone <project>` clones the repository
  (./<repository name>) and prints the project folder (`path`; next[0] is
  `cd <path>`). `cd` there.
- **A GitHub or GitLab repository that is no project yet:** `git clone <url>`,
  `cd` into it, `eigenpal init` (writes a blank starter into the clone, no
  sign-in), `git add . && git commit -m "Add EigenPal project"`,
  then `eigenpal projects create --dry-run` (what goes live) and
  `eigenpal projects create --yes`. It pushes that commit to the production
  branch, creates the project and links the clone; that commit goes live at once.
  Importing a repository needs an owner or admin role.
- **A clone that is not linked** (commands answer `project_required`):
  `eigenpal link` finds the project from the Git origin.
- **Environments come from `eigenpal status`.** It lists the environments of
  this project by name; use those names with `--env <name>` and
  `promote --to <name>`. Never assume an environment exists.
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
| Set a variable or secret | `eigenpal variables set <NAME>` |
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
- Never push to the tracked branch; `release` merges your branch into it.
- `release` merges only once the branch builds; it skips evals: run
  `eigenpal eval <automation>@<branch>` first.
- After a release, start the next change from the tracked branch
  (`eigenpal docs read cli/release-and-promote` says why).

## Writing automations

A folder holding a `workflow.ts` is a workflow, one holding an `agent.ts` is
an agent; the folder name is its name. Read
`eigenpal docs read reference/designing-automations`, then
`node_modules/@eigenpal/automations/AUTHORING.md`, before writing one (`clone`
installs it). `eigenpal check` names every broken rule with file and line.
Two rules decide whether people can follow your work in Studio:

- Give the workflow, every step and every block a `description` (what it does
  and why, one sentence), and fields `.describe('...')`.
- Keep a platform step's `input` to field reads, values and template strings;
  put logic (`.map`, `JSON.stringify`, `? :`) in a `code` step first. Fix every
  `computed-input` warning of `eigenpal check`.

An agent needs a `title` (what people see):
`createAgent({ title: 'Vendor message writer', instructions, inputSchema, outputSchema })`.
A `model` is optional; use an id from `eigenpal models list`.

## More on demand

Read the topic before doing the task:

| Topic | Command |
| --- | --- |
| Step types, blocks, agents, variables, document parsing | `eigenpal docs read cli/add-an-automation` |
| Files: templates, instructions, documents, skills (import to use) | `eigenpal docs read sdks/automations/files` |
| Change an automation without touching live | `eigenpal docs read cli/change-an-automation` |
| Datasets, evaluators, ground truth, PDFs as text input, proving a rule change | `eigenpal docs read cli/datasets-and-evaluators` |
| Runs: reading, waiting, comparing, runs that wait for a person | `eigenpal docs read cli/runs-and-reviews` |
| Releases, approval, conflicts, promotion, rollback | `eigenpal docs read cli/release-and-promote` |
| Every setting of every step type | `eigenpal docs read reference/step-types` |
| Every evaluator and its options | `eigenpal docs read reference/evaluators` |
| One command in full | `eigenpal docs read cli/<command>` |
| Every error code | `eigenpal docs read cli/errors` |
