# Working on this EigenPal repository

Read `node_modules/@eigenpal/automations/AUTHORING.md` before changing workflows or agents.
Use the installed declarations and existing examples.

- Put one `workflow.ts` or `agent.ts` in each automation's folder. The folder gives it a name
  that must be unique across workflows and agents in the project. For example,
  `sales/lead-intake/workflow.ts` appears in Studio as `lead-intake` under `sales`.
  Default-export the workflow chain or the result of `createAgent(...)`.
- Set `triggers` on `createWorkflow` or `createAgent`. For email, declare aliases with explicit sender
  allowlists. Check `npx eigenpal docs read guides/triggers` for typed mappings and webhook setup.
- Step ids are plain names (`parseInvoice`), written in place. Selectors (`input:`, `when:`, `items:`,
  `.output()`) only compute from `input` and `steps`; network calls, time and randomness go in a `code` step.
- Secrets in platform steps: list them in the step's `env` and write `env.NAME` (a reference the worker fills in).
- Run `npm run format` before committing, and `npx eigenpal check --fix` after adding or removing a workflow or agent
  (it writes `eigenpal-env.d.ts`).
- Add behavior tests for business rules. Run `eigenpal check --tests --json`
  for structured diagnostics. It checks the whole
  TypeScript project, configured lint script, workflow graph and tests.
- Use `eigenpal check --tests --connected --json` to also validate dependencies
  on your configured development instance. Incomplete checks are not a pass.
- Never call `eigenpal check` from the lint or test scripts.
- `eigenpal check` also runs before every push (a pre-push hook) and in CI on every pull or merge
  request (`.github/workflows/eigenpal-check.yml` or `.gitlab/eigenpal-check.gitlab-ci.yml`), both
  written by `eigenpal setup`. Fix what it reports; never skip it with `git push --no-verify` unless
  the user asks. Git does not clone hooks: in a fresh clone run `npx eigenpal setup --ci none --no-lint`
  once (a second run changes nothing).
- For quick editor feedback use `npm run typecheck`; use `npm test` for
  business-rule tests. Resolve diagnostics at their reported file and line.
- Use the development instance for draft runs. Never publish, promote, change
  permissions, or run against production without an explicit request.
- Secrets stay on the instance or in the CLI credential store, never in Git.
- `npx eigenpal --help` lists the commands and `npx eigenpal docs list` the guides (in a repository that
  already had a README.md, that README is the repository's own, not EigenPal's).

- A case is a dataset example folder. The `dataset/` folder next to `workflow.ts` is the eval suite: every
  example runs with `eigenpal eval` and on a pull request; `--example <name>` (repeatable) runs some of them.
- Keep complete expected outputs. Configure comparison rules in the workflow's
  evaluators (`.defineEvaluator`); do not reshape ground truth for a scorer.
- Dataset examples are folders under `<automation>/dataset/<example>/` (`input.json`, `expected.json`,
  and their files). Edit them and commit; `eigenpal datasets add --from-run <run>` writes one from a run,
  and `eigenpal check` validates them.
- Run `eigenpal eval <automation>` (its folder's name; `eigenpal automations list` lists them) against the
  authenticated development instance. These are real executions, not local unit tests, and agent cases may
  call model providers.
- A file of an example goes under its `input/` or `expected/` folder and is named in the JSON as
  `{ "$file": "input/invoice/a.pdf" }`. Those files are plain Git files unless `.gitattributes` turns on Git LFS.
- `main` (the production branch) is live: whatever reaches it goes live, with or without a release. The
  only push to `main` is a new project's first commit (`eigenpal projects create` pushes it, through a pull
  request when `main` is protected, or you push it before importing the repository in Studio), and that
  commit goes live at once, without a release (your first `eigenpal release` is 0.1.0): commit only what should
  run (replace the starter's folder with your own automation if you do not want it: a project needs at
  least one). After that, ship every change from a branch:
  commit, `git push -u origin <branch>`, then `eigenpal release patch --dry-run` (the size is required:
  `patch` for a fix, `minor` for a new capability, `major` for a breaking change, or `X.Y.Z`) and
  `eigenpal release patch --yes` once the plan is right and the user asked for it. Release merges the
  branch into `main`, waits until it is live and tags it. Do not push to `main` yourself (EigenPal
  refuses that push only when your release rules or the repository's branch rules do not allow it;
  otherwise it goes live at once), and do not
  save dataset edits in Studio's Dataset tab (it commits them straight to `main`): edit the dataset on
  your branch.
