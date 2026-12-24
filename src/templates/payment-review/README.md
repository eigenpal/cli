# __NAME__

TypeScript workflows with a dataset of eval cases in the repository, run and released with EigenPal.

## Develop

```sh
npm install
npm run typecheck
npm test
npx eigenpal auth login
npm run dev
```

`npm run dev` opens Studio on **Local**, your working tree as drafts. Save workflow or dataset changes to update them.
The starter records a payment review decision; it never sends money.

## Test

- `npm test`: local unit tests for the payment policy.
- `npm run check`: validate the project and run local tests.
- `npx eigenpal eval payment-review`: execute the five
  dataset examples on the connected instance. It names each failing case and
  field and exits non-zero on a failure; piped, it prints one JSON document.
- Studio **Evals**: inspect the same dataset, run experiments, and open executions.

Each case is a folder in `finance/payment-review/dataset/` with `input.json` and the complete
`expected.json`. The folder is the workflow's eval suite: every example runs with `eigenpal eval` and on
a pull request. Comparison rules live in the
workflow's evaluators (`.defineEvaluator`). For file inputs, put a synthetic file under the example's
`input/` folder (Git LFS) and name it in `input.json` as `{ "$file": "input/<field>/<file>" }`.
Credentials stay in the CLI profile or instance, never in Git.

## Triggers

Workflows and agents both accept `triggers` in code. Studio and API runs are on by default.
Run `npx eigenpal docs read guides/triggers` for email aliases, sender allowlists, webhooks
and typed input mappings. Only a live deployment receives email and webhook events.

## Release

The first commit of a new project (this scaffold, with `package-lock.json`) goes to `main`:
`npx eigenpal projects create` shows what goes live, asks (`--yes` answers), pushes it (through a pull request EigenPal merges when `main` is protected) and creates the project from your GitHub or GitLab repository
(or push it and import the repository in Studio, **Projects**), unless `eigenpal init` created the
project on EigenPal Git. EigenPal installs the packages from `package-lock.json` (`npm ci --ignore-scripts`),
builds `main` and makes it live without a release (it has no release number; your first
`eigenpal release` is 0.1.0), with every workflow that commit holds: delete the starter's folder
first if you do not want it live. Its status is on the project's page in Studio. The lockfile records
where each package came from: if your `.npmrc` points at a private mirror, the server build installs
from that mirror too, so it must be able to reach it.

After that, do not push to `main`: a push there goes live without a release. Work on a branch and
release it the way Studio's **Release** does:

```sh
git push -u origin my-change
npx eigenpal release patch --dry-run   # what would be released; nothing changes
npx eigenpal release patch --yes       # merge into main, wait until live, tag the next version
```

`eigenpal release` needs a clean tree and a pushed branch, waits until the
build is live and tags it; if one workflow fails to build, none change. It
releases on the instance you are signed in to (`npx eigenpal status` shows
which). A GitHub or GitLab repository builds on push only once it is imported
as a project in Studio (**Projects**): EigenPal then makes the production
branch live, can preview other branches, and checks pull requests.
