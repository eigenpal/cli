<p align="center">
  <a href="https://www.eigenpal.com">
    <img src="https://raw.githubusercontent.com/eigenpal/cli/main/readme-logo.svg" alt="EigenPal" width="320" height="90" />
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@eigenpal/cli"><img src="https://img.shields.io/npm/v/@eigenpal/cli?style=flat-square&color=1E8E1E" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@eigenpal/cli"><img src="https://img.shields.io/npm/dm/@eigenpal/cli?style=flat-square&color=1E8E1E" alt="Monthly npm downloads" /></a>
  <a href="https://github.com/eigenpal/cli/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-1E8E1E?style=flat-square&color=1E8E1E" alt="Apache 2.0 license" /></a>
  <a href="https://docs.eigenpal.com/cli/overview"><img src="https://img.shields.io/badge/Docs-1E8E1E?style=flat-square&color=1E8E1E" alt="CLI documentation" /></a>
</p>

# EigenPal CLI

Check, run, evaluate and release EigenPal workflows and agents from your terminal. Agent-ready.

## Install

```bash
npm i -g @eigenpal/cli
eigenpal auth login            # or set EIGENPAL_API_KEY in CI
eigenpal skill install         # install the skill for your coding agent
eigenpal docs search evaluator # search release-matched docs offline
```

Needs Node.js 22 or newer, and [Git LFS](https://git-lfs.com) for dataset
files. The CLI bundles workflow code with [esbuild](https://esbuild.github.io),
which installs a native binary for your platform (an `@esbuild/<platform>`
optional package of about 10 MB). Behind a registry mirror or offline, mirror
those `@esbuild/*` packages too, and prefer a global or project install to
`npx`, which downloads the binary on every cold run.

## How it works

An EigenPal project is a Git repository: workflows, agents, datasets and evals
are files you edit, commit and push. The CLI does what Git cannot: it runs
automations on the server, checks the project, shows runs and other records,
and makes releases.

```bash
eigenpal init payments && cd payments && npm install
git switch -c raise-limit                        # a branch: release merges it
eigenpal check                                   # typecheck, lint, workflow graph, dataset folders
eigenpal run payment-review --input amount=1250  # the local source as a draft; nothing live changes
eigenpal eval payment-review                     # every dataset example
git commit -am "Raise the limit" && git push -u origin raise-limit
eigenpal release patch --yes                     # merge, wait until live, tag the next version
```

- **JSON when piped.** Output is one JSON document whenever stdout is not a
  terminal; results carry `url` and `next` (the commands that usually follow).
- **Safe by default.** `release`, `promote`, `rollback`, every `delete` and
  `cancel` show a plan and ask; without a terminal they need `--yes`.
  `--dry-run` shows the plan and changes nothing.
- **Exit codes** 0 good, 1 failed, 2 wrong command line, 3 still running, 4 not
  signed in or not allowed, 5 not found, 6 not possible yet (for example
  unpushed commits). Every error has a stable `code` and a `hint`.

## Commands

| Command                                                                                                                                                                                            | Purpose                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [`init`](https://docs.eigenpal.com/cli/init), [`clone`](https://docs.eigenpal.com/cli/clone), [`link`](https://docs.eigenpal.com/cli/link)                                                         | Create, clone or link a project.                                        |
| [`status`](https://docs.eigenpal.com/cli/status)                                                                                                                                                   | Who and where you are, what differs from live, each environment.        |
| [`check`](https://docs.eigenpal.com/cli/check), [`dev`](https://docs.eigenpal.com/cli/dev)                                                                                                         | Validate the project (`--fix` writes its types), sync drafts to Studio. |
| [`run`](https://docs.eigenpal.com/cli/run), [`eval`](https://docs.eigenpal.com/cli/eval)                                                                                                           | Run an automation, or evaluate it over its dataset.                     |
| [`release`](https://docs.eigenpal.com/cli/release), [`promote`](https://docs.eigenpal.com/cli/promote), [`rollback`](https://docs.eigenpal.com/cli/rollback)                                       | Release, promote to the next environment, roll back.                    |
| [`automations`](https://docs.eigenpal.com/cli/automations), [`runs`](https://docs.eigenpal.com/cli/runs), [`experiments`](https://docs.eigenpal.com/cli/experiments)                               | The automations of a project, their runs and experiments.               |
| [`datasets`](https://docs.eigenpal.com/cli/datasets), [`releases`](https://docs.eigenpal.com/cli/releases), [`reviews`](https://docs.eigenpal.com/cli/reviews)                                     | Examples from runs, releases, runs waiting for a person.                |
| [`variables`](https://docs.eigenpal.com/cli/variables), [`email-servers`](https://docs.eigenpal.com/cli/email-servers)                                                                             | Variables and secrets, email servers.                                   |
| [`projects`](https://docs.eigenpal.com/cli/projects), [`models`](https://docs.eigenpal.com/cli/models), [`auth`](https://docs.eigenpal.com/cli/auth)                                               | Projects, models, sign-in.                                              |
| [`docs`](https://docs.eigenpal.com/cli/docs), [`skill`](https://docs.eigenpal.com/cli/skill), [`api`](https://docs.eigenpal.com/cli/api), [`completion`](https://docs.eigenpal.com/cli/completion) | Offline docs, the agent skill, any API call, shell completion.          |

Every command: [CLI overview](https://docs.eigenpal.com/cli/overview). Flags on every command:
[global flags](https://docs.eigenpal.com/cli/global-flags). Errors:
[errors](https://docs.eigenpal.com/cli/errors). `eigenpal --help --json` prints the whole
tree as one document.

## Use it with an agent

`cd` into a project, then ask your agent:

> Add a workflow that extracts line items from these PDFs, add five dataset
> examples, and run the evals.

The skill teaches your agent the commands and the schemas. The platform
handles versions, evals, traces and governance.

## Environment variables

Most users never need these: `eigenpal auth login` saves a sign-in to
`~/.config/eigenpal/credentials.json`, and a linked project picks the sign-in
for its server. Use them in CI or to switch context for one shell.

| Variable            | Purpose                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `EIGENPAL_API_KEY`  | Sign in with this key; no saved sign-in is read. Use a service account key in CI.          |
| `EIGENPAL_BASE_URL` | The server for `EIGENPAL_API_KEY` (default: the EigenPal cloud).                           |
| `EIGENPAL_PROFILE`  | The saved sign-in to use for one shell. Persistent equivalent: `eigenpal auth use <name>`. |
| `EIGENPAL_PROJECT`  | The project to act on, like `--project`.                                                   |
| `EIGENPAL_OUTPUT`   | `human` prints for a person even when stdout is not a terminal, like `--no-json`.          |

Resolution order: flags, then environment variables, then the linked folder,
then the active sign-in.

## Support

File issues at [github.com/eigenpal/cli/issues](https://github.com/eigenpal/cli/issues).

## License

Apache-2.0. See [LICENSE](./LICENSE).
