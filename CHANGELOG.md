# @eigenpal/cli

## 1.3.3

### Patch Changes

- cc6e653: `eigenpal check` refuses an agent that has no instructions, neither in `createAgent` nor in an `AGENT.md` next to it, because every run of it fails. An agent with `.withFilesystem()` may leave them out. A CI job that runs `eigenpal check` on such a project fails until the instructions are there.
- 86d6c33: `eigenpal releases get` shows an average score of 0.996 as 0.996 instead of 1.00.
- 7f5731d: `eigenpal docs` includes the new steps to back up and restore a self-hosted installation.
- c02e82c: `eigenpal anonymize-batches download` with `--document` no longer names a copy after an ending EigenPal does not know: the copy of `contract.novak` is `<batch>-01.pdf`, not `<batch>-01.novak`.
- c57fa66: `eigenpal eval` and `eigenpal experiments get`: the link of an experiment of an agent that is not live opens that agent, also when a live workflow has its name.
- f3a02b6: `eigenpal release` says what the released build warned about, and `eigenpal status` says it for the latest production build and for the branch you are on.
- 3a28aff: `eigenpal check` also says that Git LFS is not set up on your machine when the dataset has thousands of files. Before, it left this check out for such a dataset without a word. When a release stops because thousands of files changed on both sides, `eigenpal release` names 20 of them and counts the rest.
- 1ebd292: `eigenpal check` names the dataset examples that have no expected.json when the automation compares its output with an `exactDiff`. Before, they were found only after an eval had run them. The guide "Build a dataset" now shows how to turn a folder of documents and a spreadsheet of correct values into examples.
- 0a4d956: `eigenpal check` now names the file, the line and the workflow when a workflow does not load, for example because `inputMapping` of a trigger names a field the input does not have. Before, the message said what was wrong but not where, so in a project with many workflows you had to search for it.
- 2aba732: `eigenpal check` works in a project without a `tsconfig.json`. It stopped with `No "exports" main defined in .../@eigenpal/automations/package.json` and told you to install TypeScript, which was installed. It now also checks such a project with the zod version the project installed. When TypeScript is installed but cannot check the project, the hint says so.
- 7a17524: `eigenpal eval` and `eigenpal experiments get` say when a field is wrong the same way in many examples, such as always 1,000 times the expected value. Check the expected values first then; if they are right, the automation makes the same mistake each time. With `--json` it is in `suspicions`, with three examples for each field. Scores and exit codes stay as they are.
- e4cb33e: Clearer failures in the CLI: `eigenpal release` on the production branch names the build that failed or cannot go live, and why, instead of asking you to wait for it. `eigenpal dev` closes its session in Studio when you stop it. `eigenpal init` says when Git in the new folder could not be set up to sign in, and how to fix it.
- fc2aee0: `eigenpal dev --no-json` prints text for a person (on stderr) also when its output is piped, as `--no-json` and `EIGENPAL_OUTPUT=human` do for every other command. It printed JSON lines.
- c1f89ad: `eigenpal runs logs --follow` and the live output of `eigenpal run` and `eigenpal dev` no longer skip the new events of a step that runs again, and also show output that is stored only as the run ends.

  `eigenpal email-servers set` can update an SMTP server without `port` and `security` in the document: the stored ones stay. Name both when you change the host or `security`. If you change only the port to one that rarely goes with the stored `security`, such as 465 on a `starttls` server, the command asks you to name `security` too.

- aa501b8: `eigenpal release` on GitHub says when it waits for a required check of the pull request (`waiting: pipeline`), and names a required check that did not pass.
- 4de0a99: `eigenpal release` on GitLab says when it waits for the pipeline of the merge request (`waiting: pipeline`), and what the merge request lacks when GitLab does not merge it, such as a failed pipeline or open threads, instead of asking for an approval that would not help.
- fc3278a: `eigenpal experiments get` shows what an AI judge did not see, such as the end of a very long input: as `warnings` in the JSON, on a line of its own in the text, and after the reason in the CSV.
- fc2aee0: `eigenpal link` works in a project that has the pre-push hook of `eigenpal setup` (every project `eigenpal init` makes). It failed with "Hook already exists: pre-push" where Git LFS is installed. The hook now runs the check and then Git LFS.
- e0c5143: `eigenpal automations get <project>/<automation>` shows what is live in that project, as `eigenpal run <project>/<automation>` runs it. Before, it did not read the project from the name: it asked for `--project`, or looked in the project in use. A folder path such as `finance/payment-review` still works.

  `eigenpal run`, `runs get` and `runs logs` say how often a step was tried when it was retried (`tried 3 times`, and `attempts` in the JSON of a run), as Studio does. `runs logs` and the live progress need a server of this release or later for it.

- fc2aee0: `eigenpal releases restore` suggests a promotion only when an environment follows this one. In a project with one environment, the command it suggested failed.
- 068310e: `eigenpal experiments get --format csv` keeps an example's own name, score and fields when an evaluator is called `name`, `score` or `fields`. A carriage return in a reason no longer splits a row of the CSV, and a value with a line break no longer splits a row in the tables the CLI prints.
- 5517ea2: `eigenpal rollback` does the plan it showed, or nothing. If something else went live, or a release was withdrawn or restored, between the plan and the rollback, it stops with `conflict` (exit 6). The command a plan suggests carries the plan's id (`--plan`), so running it later is held to the same plan. Before, a rollback could undo one that somebody else had just made. The plan also names the workflows and agents that are archived, and says when it takes back an earlier rollback. Servers from before this release roll back as before.
- e18053f: When a server accepts a request but does not answer, `eigenpal` no longer waits in silence: after 10 seconds it says which server it is waiting for and that Ctrl+C stops it, and again every 30 seconds. While a large file is still being sent, it says that instead. The line goes to stderr, also when it is not a terminal, and `-q` keeps it away. The result on stdout and the exit codes stay the same.
- fc2aee0: When `eigenpal variables set` saves something named like a credential as a plain variable, the command it suggests to encrypt it now works in a script too, and names the organization scope when you set it there. Without a terminal the old one failed with "needs a value".
- fc2aee0: Two refusals of the server now say what to do in the CLI. A rate limit names the seconds to wait. A refused API key names `eigenpal auth login`, or `EIGENPAL_API_KEY` when the key comes from there. The error is no longer printed a second time below itself as `<root>`.
- 2bc844c: `eigenpal release` and `eigenpal promote` answer `sign_in_required` (exit 6) when the release or promotion waits because whoever asked for it first has to sign in again with single sign-on. Running the command as somebody else starts a new one.
- fc2aee0: `eigenpal status` no longer says "nothing live yet" about a project it could not ask the server about, for example when you are signed out. It says that it does not know, with the reason below.
- 53aad3c: `eigenpal webhooks get` shows in `ownerProblem` why every request to a webhook is refused when the person its runs act as left the organization or lost runner access.
- 6b6d873: When a run waits for a review in a queue, `eigenpal run` and `runs get` say that this key cannot open the review and that a reviewer decides it in Studio. Before, they said only that a review step held the run. When the run also waits for a review that the key can open, they name that one and mention the other.
- bac461f: `eigenpal experiments compare` names the fields that are wrong now and were right before, and the other way round, with their examples and what was expected (`fields` in the JSON). An example that fixed one field and broke another with the same score has the status `changed`, no longer `same`. `eigenpal eval` finds the live experiment to compare with also in a project that goes live on a push, without releases, and suggests the comparison when an example got worse.
- e98858a: `eigenpal experiments compare` and the baseline of `eigenpal eval` no longer call an example worse because a model judge gave a slightly different score. Without `--threshold`, a judge's change of at most 0.05 is ignored, and an example that failed before and passes now is not worse only because a judge scored it lower. Other evaluators are as strict as before. `--exit-code` follows the same rule; `--threshold 0` counts every change of a score. An evaluator in the JSON of an experiment has `judge: true` when a model gave the score.
- fa1a6c7: `eigenpal experiments compare` shows why an AI judge changed its score: under each example that got worse or better, its reason before and after, or the error when it gave no score. In the JSON they are `reasons` of the example's evaluator. `eigenpal experiments get` no longer lists an evaluator in `failedBy` of an example that passed only because its score is below the pass line.
- 3d19845: Some damaged ZIP files that took long to read are now refused at once.
- 7378bf4: The docs, also those the CLI shows, now say what `retry` does on an AI step: with `retry` on the step, a failed attempt runs the whole step again and asks the model again. They said that an AI step always runs once. They also say that `invoke` takes no `retry`. The behavior itself did not change.
- 43aec4c: `eigenpal docs` has a new guide, "Build an integration": send a document, receive a signed webhook when the run ends, save the output files, handle a failed run, and stay safe when an event comes twice. The examples are complete programs in TypeScript and Python. The Express receiver in the webhook reference now accepts events larger than 100 KB; before, it answered `413` and the event was not sent again.
- fc2aee0: The help of `variables`, `experiments`, `releases` and `datasets reviews` lists the JSON fields it left out, and says that `variables set` exits 1 for a value that is not of its `--type`. In the docs, the workflow test is a complete test file, and the pages say how `eigenpal check` treats an unknown project setting, how to turn a plain variable into a secret, and where the id of an experiment shows.
- baf0be1: The bundled documentation (`eigenpal docs read`) no longer has links to headings that do not exist. In the online docs, the contents lists of the TypeScript and Python SDK references work again.
- 2021718: The bundled guides say to enforce GitLab merge trains, so that a release does not merge past them, and name the case where the EigenPal check and its evals hold a release: "Pipelines must succeed" on GitLab, or a required check on GitHub.
- 8bb4927: In the guides, also in `eigenpal docs`, the API request that sends the corrected output of a run now has a complete JSON body, so it works as it is written. The guide to 1.0 shows the import with the renamed SDK client.
- 3500d13: The examples in `eigenpal run --help` and `eigenpal docs read --help` work as they are printed. The first left out two required inputs and the second named a page that does not exist.

  `eigenpal check` no longer says that an old `tmpl_...` template id stops working in 1.3.0. It still runs, and a later release will remove it.

  The SDK reference says what `promote` and `rollback` wait for. `promote` waits by default until the request into the next environment is open. The version is live there only after a person merges the request. `rollback` has no `wait` option: the earlier build is live when it answers.

- 115c676: `eigenpal email-servers` finds a server by its name also when the name looks like an id (`ems_…`).
- 519409f: Errors of the CLI lead to the fix:
  - A certificate of your organization's own authority names `NODE_EXTRA_CA_CERTS`, and a proxy that Node.js does not use names `NODE_USE_ENV_PROXY`.
  - In the folder of a self-hosted project with only `EIGENPAL_API_KEY` set, the hint is to set `EIGENPAL_BASE_URL`; signing in again changed nothing. With a key of another organization it says that this key cannot see the project.
  - `eigenpal init`, `clone` and `link` say when Git itself is missing, before anything is created. `eigenpal link` outside a Git repository says so and writes no link. `eigenpal init` without npm no longer waits two minutes.
  - `eigenpal run` names a project, a release or a branch preview that does not exist, and a folder given for a file.
  - The CLI warns when Node.js is older than version 22.

- 41c52b0: `eigenpal eval <automation>` says before it starts when it will test the live version and not your local files, for example outside a project folder, and how to test the files. The exit code and the result stay the same; the JSON has one more entry in `warnings` (`evaluates_live`). The text output of `eigenpal experiments list` and `get` shows scores as `86%`, and one just under 100% never shows as 100%; the JSON keeps every digit.
- 0f45ec8: The dataset reference of the skill says that an evaluation gives an agent the input of the example only, not its `expected.json` or `meta.json`, so what the agent needs belongs in `input.json`.
- 0afd730: `eigenpal eval` and `eigenpal experiments get` say when an experiment stopped because your organization ran out of credits, and which examples never started. For a live version with up to 10 of them, the next command runs only those.
- 230779e: `eigenpal experiments cancel` waits up to 30 seconds for the last runs to end and prints how the experiment ended. Before, it printed `running` right after the cancel. If the experiment had finished before the cancel reached it, it says so.
- d8804b7: `eigenpal release` names files with spaces or accents the way they are written, such as `náklady 2026.csv`, when it says what is not committed yet or what would conflict. `eigenpal projects create` counts a renamed file that is not committed yet as one file.
- e4d8c2f: `eigenpal runs cancel` on a run that is cancelled already stops the runs below it that are still open, and says how many. Before, it changed nothing. Like every cancel, it asks first, so without a terminal it needs `--yes`, and it needs Runner access.
- 6ac04f6: On an installation without EigenPal Git, such as a Helm install, `eigenpal run` and `eigenpal eval` in a project folder and `eigenpal dev` say that local source cannot run as a draft and what to do instead. `eigenpal docs` includes the new installation steps.

  `eigenpal link` and `eigenpal projects create` set up the sign-in to EigenPal Git only for a clone from the server you are signed in to. Before, in rare cases, a repository on another Git server got that sign-in too, and with it your API key. To check a clone from GitHub, GitLab or another Git server that is not EigenPal Git, run `git config --local --get-regexp credential` in it. (A clone from EigenPal Git has the line below too, and needs it.) If a line contains `auth git-credential`, update the CLI and run `eigenpal link <project>` again, which removes that sign-in. Then replace the API key under Developer > API Keys.

- 1692a88: `eigenpal init` now says up front when your organization's release rules do not let you deploy. It creates no project and writes no files, tells you whom to ask, and offers `--no-remote` to write only the files.
- f199c5d: `eigenpal check --connected` warns about a step that invokes a workflow or agent that does not exist or that you may not run.
- c02e82c: `eigenpal run`, `eigenpal eval` and `eigenpal dev` run the agent in your folder also when a workflow of the same name is live. Before, the draft of such an agent was looked up as a version of the workflow and not found.
- 5129349: When the organization has no credits left, the CLI points at Settings > Billing and reports the code `insufficient_credits` instead of `validation_failed`. The exit code stays 1.
- a694d22: The example of `ai.parse` in the docs no longer requires word coordinates, which most OCR models do not give. The guide now says which models and files do, and the example of `file.embedText` names a model that works. The documentation the CLI shows (`eigenpal docs read`) says the same.
- 3420b4e: After a commit that changes no file of the project, such as an empty one, a branch preview is ready right away. Before, `eigenpal status` showed it as `building` for good, and `eigenpal run <automation>@<branch>` and `eigenpal eval <automation>@<branch>` waited until `--timeout`.
- 48ee8d2: `eigenpal release` and `eigenpal releases get` say how many workflows, agents and review queues a release covers that you cannot open.
- 725e2f4: `eigenpal release` on the production branch, or with `--ref`, releases what its plan showed, or nothing. If somebody rolls back or pushes while the question is open, nothing is released: it stops with `conflict` (exit 6), says the plan as it is now, and names the command for it. Before, it released the commit of the old plan, also when that code had just been rolled back. With `--ref` the plan says when that commit is not live. Servers from before this release work as before.
- 74b4b79: `eigenpal releases get` counts examples that ended in an error in its evals summary, as Studio does: "11 of 12 passed", not "11 of 11 passed".
- 14ddb12: `eigenpal release` that stops because a build failed after the merge names `eigenpal status` and what the server says to do. It named `eigenpal check` before, which finds nothing when the failed build is a newer commit of somebody else.
- cde0925: `eigenpal release` on the production branch now also works when the newest commits changed only examples: the plan says that the newest commit is built first, and the release waits until it is live. If somebody rolls back or pushes while the question is open, that commit is not built: the release stops with `conflict` (exit 6) and names the commands for what is live now and for the newest commit.
- da8b447: When the server does not answer `eigenpal release` and somebody else releases the same number in the meantime, the command now stops and says whose release that is. Before, it reported the other release as yours, although your branch was not released.
- 8a1d201: When the server leaves workflows out of a release plan because you cannot open them, `eigenpal release --dry-run` reads the full list from your clone. The release answer has the field `automationsHidden`.
- ef875b1: `eigenpal release --ref <commit> --dry-run` shows the tracked branch, and no longer shows `queues  -` when the build has none. `eigenpal rollback <version>` of a release that is live already shows its commit and build. The command that `eigenpal variables set` suggests when it refuses a value keeps your `--project`, `--scope` and other settings, so it sets the same variable.
- 0a6d3fe: When the server does not answer `eigenpal release`, the command now finds your release by the commit you released. A push to the branch right after it no longer makes the command stop with `already_exists`, and a release that somebody else made in the meantime is not reported as yours, also when it holds your commit.
- afa9e2c: `eigenpal reviews set` keeps a code such as `00123` or a 20 digit account number as text when the field was empty. Before, it was stored as a number, without its zeros or last digits.
- 89bfe02: `eigenpal reviews list --automation <name>` also lists the reviews that your own `eigenpal run` is waiting for, also for a workflow that was never released when you run it in the clone.
- 4ac309d: Undoing a rollback can also put a push live that the rollback had held back. `eigenpal rollback` now names that push before you confirm (`goesLiveNext`). If another build would go live by then, nothing changes, and you are asked to look at the plan again.
- ce2e976: `eigenpal rollback` warns when it also changes or archives workflows or agents that you cannot open, and the plan and the result (JSON) then carry `automationsHidden: true`.
- 41d5110: `eigenpal runs get` shows `outputUnavailable: true` when the output of a run cannot be read at the moment, and `eigenpal runs compare` and `eigenpal experiments compare --outputs` say so instead of comparing it as empty.
- 2005b1e: The commands in the README, the starters and `eigenpal docs` work when you paste them into a terminal, also in the default shell of a Mac, where a comment behind a command was read as part of it. `eigenpal verification evidence` and `download` now say that a record has no such evidence or file yet, instead of that the record does not exist.
- be33b53: `eigenpal run <automation>@<commit>` shows the source `live` for a commit that went live without a release number, instead of `release`. The suggestion after a wrong short flag no longer repeats it: `eigenpal api ... -d` leads to `--data` and `-o json` to `--json`, and `-n` no longer leads to `--env`.
- 9275a8f: `eigenpal status` no longer reports `build_failed` with the advice to run `eigenpal check` when no build failed: a problem of the production branch itself, such as a repository EigenPal cannot read, is `not_live` and its message says what to do.
- 9870a28: The summary agent reads Word files that have no default paragraph style. Before, such a file was marked as failed and left out of the report.
- eaad0be: `eigenpal` still says when a server has no route for a command, for example an older server, now that servers answer an unknown address with a JSON error instead of a web page.
- 7d96de7: The help of `eigenpal webhooks` says who runs act as when the webhook has a `signingSecret` variable: the project's webhook service account, not you. `eigenpal webhooks get` shows who last set a credential, and its help now says so.
- f624e55: `eigenpal webhooks rotate` with `--dry-run`, or before it asks for a yes, now says when the server would refuse the change, for example a secret URL for a webhook that takes only a bearer secret. Before, it showed a plan that could not be applied. The SDKs have the same check as `dryRun`.
- 34c019f: `eigenpal releases withdraw` now also works on a release that a rollback withdrew, so it stays withdrawn when you undo the rollback. Before, it answered that nothing changed. `eigenpal rollback` now also lists the releases it restores, in the dry run and in the result (`restored`).

## 1.3.2

### Patch Changes

- 616dde8: The bundled Kubernetes guide now shows how to configure S3 access with an IAM role and verify it before retiring access keys.

## 1.3.1

### Minor Changes

- 0eaf391: `fail` takes an optional `reason` (capital letters, digits and underscores, at most 64 characters) and `details` (a JSON object of at most 4 KB). `eigenpal runs get` and `runs list` show the reason, `expected.json` accepts it in `$error`, and the TypeScript and Python SDKs have `error.reason` and `error.details` on a run. The error guide also suggests how to report findings that do not stop a run.

### Patch Changes

- 9e0030e: `eigenpal check` now reports a workflow that runs an agent the project does not have, also when the project has no agents at all. Before, it only gave a warning that suggested `--connected`, and the problem showed when the workflow ran. `eigenpal check --connected` now also reports an agent named by its ID when that agent belongs to another project or has no folder in this one. Without `--connected`, an ID still gives only a warning, because only the server knows which agent it names.
- 88321f5: Before it starts a release, `eigenpal release` now compares the branch on the server with the commit you have checked out, and stops when they differ, for example because a colleague pushed after your last `git pull`. It says which side has the newer commits and which command to run, and `--dry-run` shows it in the plan. A merge of the production branch into your branch, which a release makes itself, does not stop it. Before, `eigenpal release --yes` put the other person's commits live without a word.
- 623f450: `eigenpal runs rerun` says why a run cannot be rerun, for example because the version of a draft or preview was deleted.
- 6882a9b: With an API key limited to one project, `eigenpal variables delete NAME --scope organization` could delete the project's variable of the same name instead of being refused. `variables set` and `variables delete` with `--scope organization` now stop with a clear message and change nothing, and `eigenpal api DELETE /v1/variables/NAME` no longer adds the project of the key on its own. `eigenpal variables list` for one project with the key of another (`--project`, `EIGENPAL_PROJECT` or a linked folder) is refused instead of listing the variables of the project of the key.

  `eigenpal api` shows the project it adds to a request before you confirm it. Commands that change or delete variables, webhook credentials, email servers and routes now say which project or organization they acted on, also in `--json`.

## 1.3.0

### Patch Changes

- 0af3621: `eigenpal run` and `eigenpal eval` say `no_match` when no release matches a version range. After `eigenpal release` in a project on EigenPal Git, the message no longer says that evals score the live build, because none start there by themselves.
- f41a571: `eigenpal` uploads `.asice`, `.sce`, `.asics` and `.scs` files as signed containers.
- cb36530: A project made with `eigenpal init` or `eigenpal clone` can be released right away. The files these commands add for you alone (the EigenPal skill and the link in `.eigenpal/`) no longer count as uncommitted changes that `eigenpal release` refuses, and a skill your repository already holds is left as it is. `eigenpal init` also writes and commits the generated types of the project, which `eigenpal dev` used to add later, and the refusal names the files that are not committed.

  Clearer answers to common mistakes: `eigenpal release` on a `main` that lacks the last release says to run `git pull`, `eigenpal webhooks` on a workflow that is not live yet says to release it first, a mistyped automation name lists the names the project has, a mistyped command followed by arguments (`eigenpal inti payments`) gets a suggestion, and a server address without `http://` says what to type.

- 17dd748: `eigenpal anonymize`, `eigenpal anonymize-batches add` and the SDKs add documents up to 25 MB on EigenPal Cloud. Before, files over 4.5 MB were refused there.
- 0eb2346: Some warnings were missing when the CLI prints JSON (`--json`, or a pipe in CI). They are now in `warnings`: for example that packages were installed with `EIGENPAL_PACKAGE_REGISTRY=off`, or that `eigenpal init` could not write `package-lock.json`. `eigenpal dev` prints them while it runs.
- c653a6f: The description of `email.send` and the docs in the CLI say that `server` takes the name of an email server, its id (`ems_…`) or a variable.
- 1419def: `eigenpal eval` and `eigenpal experiments get` now say where an evaluator goes for the kind of automation you evaluated. For an agent, a parser or an extractor without an evaluator they name `createAgent({ ... })`, `createParser({ ... })` or `createExtractor({ ... })` in its own file, where they used to point to the `.output(...)` of a workflow. The suggested evaluator also fits the kind: an agent needs an `outputSchema`, and a parser is compared on its text.
- c6263fd: The help and the bundled docs match what the commands do: `eigenpal init` says which servers host projects on EigenPal Git, setting a secret from a file is shown as `eigenpal variables set NAME @file --secret`, and the SDK guide says to name the project of the workflow or agent you run. The SDK error for a missing or invalid API key names the right place in Studio: Developer → API Keys.
- 934dbe9: Errors a new project meets early say what helps. When a build fails on EigenPal's side, `eigenpal run`, `eval` and `status` say so, give the reason, and suggest trying again instead of fixing your source. `eigenpal release` does the same for the build of a merged branch, and builds it again. `eigenpal check <name>` suggests an eval only when there are examples, and otherwise how to add one from a run. `eigenpal automations get` explains how to add an evaluator to an agent, and a refused connection to your own computer first asks whether EigenPal is running there.

  The project status names the cause of a failed build: `failureCause` is `project`, `eigenpal` or `other`.

- a6d19c2: `eigenpal init <project>` works with that project's own API key when the project was already created in Studio and is still empty.
- cea2531: The reference of the `review` step now says what happens: the schema, selection and instructions a verification queue sets replace those of the step.
- 3eacf68: `eigenpal datasets add --from-run` now writes the corrections approved in Verification. It wrote the uncorrected output before, without saying so. It warns about corrections that are missing from the example, also when they were made in a review step you cannot open. When two corrections of a run differ, nothing is written until you name the right one with the new `--verification` flag. When you cannot read an approved verification, nothing is written either.
- faeb762: `eigenpal webhooks rotate` no longer prints a secret URL or bearer secret that the live webhook trigger does not accept. It says which one the trigger accepts and changes nothing.

## 1.2.3

### Patch Changes

- 00b6d0c: The CLI installation guide explains how to connect Amazon Bedrock models through an OpenAI-compatible gateway. Self-hosted installations now report a configuration error if a model uses an unsupported direct Bedrock connection.
- 8020bf2: Commands that wait (`eigenpal run`, `eval`, `release`, `runs get --wait` and others) no longer give up when the server limits the request rate while they follow what they wait for. They ask again after the time the server names, up to `--timeout`. Before, `eigenpal run` ended with `outcome_unknown` although the run went on.
- 43b38b5: When `eigenpal init` is stopped after it created the project (a rate limit, for example), the error now names the project it left on the server and the command that finishes it. A rate limit is reported as `rate_limited` instead of `server_error`.
- dec23ab: `eigenpal webhooks rotate --dry-run` no longer creates a secret URL or bearer secret when the automation has none yet. It now shows the plan and changes nothing, as it already did when replacing one.

## 1.2.2

### Patch Changes

- 4840600: The bundled docs say that on a multi-tenant installation every organization has the anonymizer and the document reading playground once the deployment offers them, unless an operator switches one off.

## 1.2.1

### Minor Changes

- 3ba890d: New `eigenpal anonymize <path...>` uploads files and folders as a batch for the document anonymizer, and `eigenpal anonymize-batches` lists, follows, extends, downloads, reruns and deletes batches. Available where the `anonymizer` module is on; otherwise they answer 404 `anonymizer_disabled`.

## 1.2.0

### Minor Changes

- e6afb61: Run parsers and extractors, publish review queues and integrate a document router with Verification from the CLI.
  - Use `eigenpal check` to validate extractor examples and queue references before release. A project containing only queues can pass checks and ship independently. Release and rollback plans identify queue changes.
  - `eigenpal check --connected` reports definitions and steps that require disabled modules. It warns if the server cannot report availability. It also checks project model overrides for a named installation even if it has no Promotion path.
  - `eigenpal automations list` shows parser and extractor definitions and lists queues separately. The run, evaluation and development commands support document definitions, as does `createEvalTest` in `@eigenpal/cli/vitest`. Filter historical runs with `eigenpal runs list --kind parser` or `--kind extractor`.
  - `eigenpal verification queues list` finds queues you can use. Use `submit` for a record with documents and evidence, `submit-run` for a completed run and `get --wait` for the decision. Retrieve files with `download` or `evidence`. Reviewers follow the Studio link to assign tasks and decide.
  - `eigenpal reviews list` and `reviews get` show the queue and assignee. The `run` field is null when no run is waiting for that decision.
  - Use `eigenpal runs evidence` to download a parsed document, lineage graph or rendered PDF by reference.

### Patch Changes

- 01e7fb4: The EigenPal CLI and SDK READMEs now show the latest published versions and link directly to each package's documentation and license.

## 1.1.4

### Patch Changes

- 12073cb: The docs of `eigenpal routes` now say that legacy promotion routes are removed in 1.2.0.

## 1.1.0

### Minor Changes

- e08a628: An automation is addressed by its name or its id everywhere. `eigenpal run`, `eval`, `automations get`, `webhooks`, `runs list --automation` and `reviews list --automation` take an id where they took a name (with `@version` behind it), and in a clone the id of that project's automation means the same as its name, so `run <id>` runs the local source. `eigenpal check` still reads folders: it takes names and paths, and says so when given an id. In a workflow, `.invoke({ workflow: 'wf_...' })` and `.invoke({ agent: 'agent_...' })` work like the name does; a name stays better in code, because ids differ between environments.

  **Breaking:** the `automationId` filter of `GET /api/v1/reviews` is now `automation`, as in `GET /api/v1/runs`.

- e08a628: New `eigenpal upgrade` moves a project to SDK 1.1. Run it before you install the new SDK: it raises the SDK in `package.json`, renames a workflow's `timeout` and `retry` to `stepTimeout` and `stepRetry`, turns an agent's `title` into `description`, wraps bare JSON Schemas in `jsonSchema(...)`, shows what it changed (`--dry-run` only shows), and lists what it cannot change safely with its file and line (an email trigger that needs an address or sender allowlist, an option not written out in the file, a schema from another file, an agent's `.json` import that was used as text). It reads aliased and namespace imports of the SDK, never edits a type-only import, and never lowers a version range. A project whose SDK is already 1.1 or later is left alone; `--from 1.0` rewrites its source anyway.

  `eigenpal check`, `automations list` and `automations get` compile agents on your machine, signed in or not, and report an error at its file and line; an agent that does not build shows `does_not_build` in the list, as a workflow does. Agents are loaded with the same globals the server has, so what passes here compiles there. `check` also warns about a step that may take longer than its workflow's `timeout` and refuses one email address on two automations, and a project that does not install or build is `check_failed`, not `internal`. `eigenpal webhooks` works for agents as it does for workflows. Server-only notices such as `agent_not_compiled` are gone.

  **Breaking:** a name that several projects hold answers `ambiguous_project`; `ambiguous_automation` is gone, because a project holds one automation per name. Agents no longer have a `title` in any output, and links to Studio are `/<project>/automations/<name>` for both kinds.

### Patch Changes

- e08a628: `eigenpal upgrade` follows an agent's imports and lists every `.json` file the agent reads, also through helper files, re-exports and path aliases: in 1.1 a `.json` import is its value, no longer text. An import that cannot be followed is listed too.
- e08a628: `eigenpal upgrade` raises `@eigenpal/cli` to 1.1 together with `@eigenpal/automations`.
- e08a628: `eigenpal upgrade` leaves a branch alone, and says why, when its `package.json` names no EigenPal SDK or when it is a symbolic link; a branch already on the new SDK (by its locked version, then its range) never gets an empty commit. Automation ids are told from names by their exact form (`wf_` or `agent_` followed by the full id), so a workflow named like an id is still found by its name, and `eigenpal run` sends an id to the server as an id: only a live automation of the cloned project is turned into its name.

## 1.0.16

### Patch Changes

- 7187f04: Self-hosted installations set their npm registry once for the whole deployment with `EIGENPAL_NPM_REGISTRY` (Helm `npmRegistry`): server builds, the 1.0 migration and the CLI install from it, and Settings > Package registry is hidden. Without it, each organization's Settings > Package registry applies as before. An organization's package registry CA bundle now adds to `NODE_EXTRA_CA_CERTS` instead of replacing it, and a build that cannot reach its registry says where that registry is set.

  Breaking for Helm users: `migrate.npmRegistry` and `EIGENPAL_MIGRATION_NPM_REGISTRY` are removed. The chart refuses `migrate.npmRegistry`; move the value to the top-level `npmRegistry`. On single-node, rename `-e EIGENPAL_MIGRATION_NPM_REGISTRY=` to `-e EIGENPAL_NPM_REGISTRY=`.

## 1.0.13

### Patch Changes

- 9b9ed60: `eigenpal clone` now installs dependencies without install scripts (`npm ci --ignore-scripts`), so it works on machines whose security policy blocks programs like esbuild. `--scripts` runs them (and falls back to an install without them when that fails), `--no-install` skips the install, and a failed install no longer makes the clone look failed.

## 1.0.12

### Patch Changes

- 94efef8: `eigenpal release` on a new project now plans 0.1.0 as the first release, whatever the size, and says what each size gives next (`minor` after 0.1.0 is 0.2.0; `major` is 1.0.0, the usual number for the first version in production). `eigenpal projects create` and the starter notes name 0.1.0 as the first release.

## 1.0.11

### Patch Changes

- dc5d12c: `eigenpal --version` now also shows the version and address of the server you are signed in to (or `server unreachable`). When your CLI is behind the server or on another minor version, commands tell you once a day and name the command that installs the matching CLI, for example `npm i -g @eigenpal/cli@1.0.10`. JSON results carry the same note as `cliVersionWarning`, so agents notice it without reading stderr.

## 1.0.9

### Patch Changes

- 0db9302: The bundled documentation (`eigenpal docs`) describes the organization egress policy for code steps and agent sandboxes: `public` or `allowlist`, read and changed through `/api/egress-policy`.
- 6d49c45: The bundled self-hosting docs describe the code-sandbox network isolation check and `codeSandbox.isolationCheck.mode`: `enforce` (recommended) keeps code off sandbox pods until they prove NetworkPolicy is enforced; `warn`, the default for existing installations, runs the same check and reports it without blocking anything. They also say how to rerun it with `helm test`.
- 8aad55d: `eigenpal variables set` warns (`secret_choice_missing`, exit 0) when it creates a variable without `--secret` or `--no-secret`: the variable is still plain, as before, and the warning says which flag to pass, with stronger text for a name that reads like a credential. Hints for setting a missing variable now name `--secret` or `--no-secret`. The warning for a plain variable named like a credential now also covers names such as `SFTP_CREDENTIALS` and `GITHUBTOKEN`.

## 1.0.6

### Patch Changes

- 9cda6d3: The offline documentation bundled with the CLI includes the new Verify release images guide for self-hosted installations.
- 6dab8f1: Draft runs and evals build faster: running or evaluating a draft again with no change to the source reuses the build of the first run instead of building the whole project again.

## 1.0.5

### Patch Changes

- 49cfbcc: `eigenpal run`, `dev` and `eval` push drafts of local source to `refs/eigenpal/drafts/` on EigenPal Git instead of an `eigenpal-dev/...` branch, so they no longer show up as branches in clones.

## 1.0.4

### Patch Changes

- 11eec2a: `eigenpal check` accepts dataset example folders with capital letters (as projects upgraded to 1.0 have them) and names the folder when its name is invalid.

## 1.0.3

### Patch Changes

- 0cd5cd5: `eigenpal clone` and `eigenpal link` turn on Git LFS again when it is installed (they failed with "git lfs install failed: mkdir /dev/null" and left dataset files as LFS pointers), and say what failed instead of claiming Git LFS is missing. Studio links the CLI prints name the organization of the sign-in (`?org=<id>`), and Studio switches to that organization before it opens the page, so a link no longer opens another organization's project of the same name. `eigenpal routes` on an installation that does not promote says so with a hint; `eigenpal status` no longer matches an environment to a saved profile of another organization on the same server; the `eigenpal release` waiting line says it is waiting for the merged commit to go live; `eigenpal runs download <run> input/<field>/<name>` finds an input file by the name it was uploaded with, and a missing input lists the stored ones.
- 5e4523b: `eigenpal datasets add` keeps a new dataset's files in Git LFS when the project's other datasets are (projects upgraded to 1.0 track each dataset with its own `.gitattributes`). `eigenpal clone`, `link` and `init` no longer fetch the server's stored-build and draft branches (`eigenpal-builds/...`, `eigenpal-dev/...`), so `git branch -r` lists only real branches.
- 1ffe49e: `eigenpal run`, `eigenpal runs get` and `eigenpal eval` say when a queued run waits because no worker is running right now, instead of a plain "queued".
- 9f5b417: `eigenpal variables set` now warns when a secret value was typed on the command line, where it may stay in your shell history: when the variable is a secret, or its name says it is one. Read secrets from a file (`@<path>`), from stdin (`-`) or at the hidden prompt (`--secret`).
- 8afeccf: New `eigenpal webhooks` commands set up a workflow's webhook without Studio: `get`, `rotate` (create or replace the secret URL or bearer secret, printed once), `revoke`, `signing-secret set|clear` and `verify-token set|clear`. Secrets are read from a file or stdin, never from the command line.

## 1.0.0

### Major Changes

- 4c45867: **Breaking: the EigenPal CLI 1.0 command tree.** The CLI now works on the project in the folder you are in, and Git holds what you make: workflows, agents, datasets, evals and evaluators are files you edit, commit and push. 215 commands become 68, in three groups:
  - **Project verbs:** `init`, `clone`, `link`, `status`, `check`, `types`, `dev`, `run`, `eval`, `release`, `promote`, `rollback`.
  - **Records:** `automations list|get`, `runs list|get|logs|download|cancel|rerun|compare`, `experiments list|get|compare|cancel`, `datasets add --from-run`, `datasets reviews create|list|get|comment|close`, `releases list|get|withdraw|restore`, `reviews list|get|set|approve|reject|download`, `variables list|set|delete`.
  - **Organization and reference:** `projects list`, `models list`, `templates`, `email-servers`, `auth`, `docs`, `skill`, `api`, `completion`.

  What changes for you:
  - **One automation surface.** Workflows and agents are both automations, named by their folder. `eigenpal workflow ...` and `eigenpal agents ...` are gone; `ls` is `automations list`, `describe` is `automations get`.
  - **`release` does what Studio's Release does:** from your branch it merges into the tracked branch, waits until the build is live and tags it. `deploy`, `deploy --ci` and `build` are removed: push, then `release`. The server checks pull requests itself, so the GitHub Action and GitLab template of 0.x are no longer needed (`eigenpal/cli@v1` stays on the last 0.x release).
  - **Releases and environments.** A release is one Git tag on the live commit (`v1.4.0`, or `<folder>/v1.4.0` for a project in a folder); `releases list|get|withdraw|restore` manage them. `rollback [version]` makes the build of an earlier release live again (`--keep-release` keeps the release it leaves). `promote [version]` moves a checked commit or a release to the next environment; where each environment runs its own branch it opens a pull or merge request into that branch. `status` shows what each environment runs. `release`, `promote` and `rollback` stop before asking when the organization's release rules would refuse them.
  - **Datasets are folders in Git.** Add or change an example by editing `<automation>/dataset/<example>/` and committing it (files go to Git LFS, which is now required). `datasets add --from-run` writes an example from a run, `check` validates every example, `eval` runs them, uncommitted changes included. There are no dataset upload or download commands.
  - **No Git wrappers.** Use plain `git`; `clone` and `link` set up sign-in and Git LFS for you.
  - **JSON when piped.** Output is one JSON document whenever stdout is not a terminal (`--no-json` turns it off). Every result has `url`, and `next` with the commands that usually follow. Errors are `{ "error": { code, message, hint, next, ... } }` with a stable `code`.
  - **New exit codes:** 0 good, 1 failed, 2 wrong command line or `--yes` needed, 3 still running, 4 not signed in or not allowed, 5 not found, 6 not possible yet (for example uncommitted or unpushed work). Scripts that retried on 2 after a timeout should check for 3.
  - **Consequential commands ask.** `release`, `promote`, `rollback`, every `delete` and `cancel`, `reviews approve|reject` show a plan; without a terminal they fail with `confirmation_required` and the plan until you pass `--yes`. `--dry-run` shows the plan and changes nothing. Nothing ever prompts without a terminal.
  - **Commands wait.** `run`, `eval`, `release` and `rollback` wait for the outcome (`--no-wait`, `--timeout 10m`). `run` takes inputs as `--input <name>=<value>` or one JSON document (`--input @case.json`); `--input-json` and `--input-file` are gone.
  - **`secrets` are `variables`:** `eigenpal variables set NAME --secret` reads the value from stdin or `--value-file`, never from an argument.
  - **Every 0.x command answers with its 1.0 replacement** and exits 2, so scripts and agents find the new command on the first failure.

  YAML workflows still convert with `eigenpal migrate workflow.yaml --out .` in 1.0.x.

- 4c45867: One way to say each thing on the command line:
  - `run` takes inputs only as `--input <name>=<value>` (repeatable), `--input @file.json` or `--input -`; `--<input> <value>` is refused with the `--input` form in `next`.
  - The version is part of the name everywhere: `run <automation>@live`, `eval <automation>@1.4.0`, `automations get <automation>@live`, `runs rerun <run>@1.8.0` (or `@original`). `--live` on `run`, `eval` and `automations get`, `--baseline live` and `runs rerun --version` are gone.
  - Text values read a file with `@file` and stdin with `-`: `release --notes @CHANGES.md`, `variables set NAME @key.txt --secret`, `--reason`, `--description`, `--focus-reason`. `--notes-file` and `--value-file` are gone.
  - `templates upload <file> --name <name> --force` replaces a template of that name; `link --force` replaces a link; `variables set|delete --scope organization|project` replaces `--organization`.
  - `experiments compare` has one JSON shape with or without `--outputs` (`evaluators`, `examples[]` with `before`/`after`, `worse`, `better`) and exits 1 on a worse example only with `--exit-code`; `runs compare` reports `before`/`after` too.
  - `release` and `promote` report `waited.durationMs` and `steps[].atMs` (milliseconds, like every other command).
  - `init --starter <name>` and `eigenpal starters list` replace `init --template`. `eigenpal types` is gone: `eigenpal check --fix` (and `eigenpal dev`) write the generated types file.
  - Every `list` command pages with `--limit`, `--cursor` and `--all`. `skill install claude cursor` names the tools as arguments.
  - `run`, `runs get` and `runs rerun` return one run record (`input` and `rerunOf` are always present). Downloads return `{ id, files[]{path,bytes,savedTo} }`.
  - `EIGENPAL_ENV` sets `--env`. Saved sign-ins follow `EIGENPAL_CONFIG_DIR`, else `$XDG_CONFIG_HOME/eigenpal`, else `~/.config/eigenpal`, and `credentials.json` carries a `version`. `EIGENPAL_DIR` is gone.

- 4c45867: The `eigenpal templates` command is removed, and with it `client.templates` in the TypeScript and Python SDKs. A Word or Excel file a workflow fills is a File template, a folder in the project (`resources/templates/<slug>/`). The `/v1/templates` API keeps working until 1.3.0 through `eigenpal api` or `client.api`.

  `eigenpal setup` keeps the formatting of `package.json` when it adds scripts. `eigenpal dev` in a clone that is not linked to a project says to run `eigenpal link` instead of printing the server's error. Opening a File template in Word no longer makes `eigenpal dev` upload new drafts: Office lock files, `.DS_Store` and similar files are ignored.

- 4c45867: Releases and promotions run on the server: `POST /v1/projects/{id}/releases` and `/promote` answer 202 with an operation the server carries out on its own, and `GET /v1/projects/{id}/operations/{operationId}` follows it. `eigenpal release`, `eigenpal promote`, `client.release()` and `client.promote()` ask once and poll the operation; leaving early (`--no-wait`, a timeout) no longer stops the work, and asking again follows the same operation.

### Minor Changes

- 4c45867: Breaking: the CLI requires Node.js 22 or later. Node 20 is no longer supported; installing on it gives an engines warning, or a refusal with npm `engine-strict` or pnpm. Upgrade CI images and machines to Node 22 before upgrading the CLI.
- 4c45867: The CLI builds workflows on Node.js without Bun or the EigenPal monorepo. Workflow files and the project configuration are evaluated in a separate Node process with no environment variables, and Node's permission model lets that code read and write only a scratch folder, so code a workflow imports cannot read your credentials file or start processes while you build. Any project with dependencies needs a committed lockfile (`bun.lock` or `package-lock.json`); installs run frozen, without install scripts, and only when the lockfile changed. Native addons are refused with a hint to use a pure-JavaScript package. `eigenpal check` uses the project's own TypeScript and declaration files, reports type errors that were previously missed, and says so when TypeScript is missing or could not run.
- 4c45867: New `eigenpal setup`: makes a project's repository run `eigenpal check` before every push (a pre-push hook) and on every pull or merge request (a GitHub Actions workflow or a GitLab CI job, with a configurable npm registry for private mirrors), and adds a lint script when the project has none. It adds its step next to husky, lefthook, pre-commit, a custom `core.hooksPath` or an existing hook and never replaces theirs; `--dry-run` shows the plan and a second run changes nothing. `eigenpal init` now runs it (hook and CI only), and the starter's AGENTS.md says so.
- 4c45867: Add repository file fixtures to code-defined eval suites. Import input and expected files into instance datasets, include file contents in case revisions, and support workflow-to-agent imports when collecting evals in Vitest.
- 4c45867: Code steps are the way to write custom logic in workflows as code. `eigenpal check` now warns, without failing, for each glue step a `createStep` code step replaces (`transform.script`, `transform.set`, `action.http` and similar) and says what to write instead. The SDK exports the list as `CODE_STEP_REPLACES` and marks those step types as deprecated in `step(...)`. They keep working in workflows built in Studio. Branches and `control.fail` are not deprecated: control flow stays visible in the workflow graph.
- 4c45867: `eigenpal variables set` takes `--drafts` (and `--no-drafts`) to let drafts and branch or pull request previews read a secret, and reports `availableToDrafts`. Without a value (`eigenpal variables set NAME --drafts --scope organization`) it changes only that setting and keeps the stored value; `PUT /v1/variables/{name}` likewise takes no `value` on a replace; the SDK's variables methods take and return `availableToDrafts`. Without it a secret reaches only released runs, and a draft that reads one fails with `env_var_live_only`.
- 4c45867: Project files are used in two places only. `instructions`, on every AI step and every agent, is what the model always reads: text, an imported text file (`.md`, `.txt`, `.csv`), or a list of both, joined in the order written (`instructions: ['Totals only.', style]`), each file's text under a `### <project path>` heading. The 200,000-character cap, and the trimming of each part, now apply to all of a step's or agent's instructions, plain text included (also text filled in from step outputs at run time), not only to imported files. `files`, on agents, is what the agent looks up when it needs it: documents (text, PDF, Word, Excel; a Word or Excel file can also be filled) and skills (`SKILL.md`, which need `.withFilesystem()`), seen by their project paths: at most 126 files (an agent's own code file and `AGENT.md` count toward its 128 source files), of them at most 31 Word, Excel and skill files together, each listed once. AI steps' `prompt` (and the `rules` of `ai.split` and `ai.segment`) is now `instructions`; AI steps' `rules` and `context`, agents' `rules` and `knowledge` maps and `.withFilesystem({ skills })` are gone. A mistake in an agent's `instructions` or `files` (a skill without `.withFilesystem()`, a skill or a non-text file in instructions, instructions over the cap, a file listed twice) is reported in plain words. The 1.0 cutover writes the new shape; a project already on a 1.0 release candidate moves to it with `eigenpal check --fix`, which rewrites those settings in place and can run again safely.
- 4c45867: `eigenpal run` and `eigenpal dev` print step progress, what code steps print and agent tool calls and messages while a run executes, with secrets masked. A failing code step shows its stack at your own source files and lines. `run --wait --json` still prints the finished run as one JSON document; the new `--jsonl` writes each live event as a JSON line, then the run.
- 4c45867: Workflow builds install packages through the organization's package registry settings: a default registry such as an Artifactory or Nexus mirror, registries for npm scopes, a CA bundle and a proxy. The CLI reads them when it is signed in, says where packages come from, keeps using the last settings it read when the server is unreachable, and takes credentials from your own `.npmrc` as before. Set `EIGENPAL_PACKAGE_REGISTRY=off` to install with only your own npm configuration. The SDKs gain `GET /api/v1/package-registry`.
- 4c45867: The project config sets the project's models (`models`, and `environments.<env>.models` for one environment), its evals on pull requests (`pullRequests.evals`) and its branch previews (`previews`). Signed in, `eigenpal check` reports a model the server does not offer as `model_unavailable`: a pinned model never falls back to another one.
- 4c45867: A project says where it lives in each environment in its project configuration (`environments: { <name>: { repo, branch, path } }`), written as plain values (EigenPal reads the file without running it). `eigenpal check` refuses a value it cannot read and, when signed in, environment names the server does not have or that skip one. `eigenpal status` shows each environment's repository, branch and path and where they come from (`environmentsFrom`). `eigenpal promote` refuses a project that runs only in the first environment with `environments_not_set_up` (exit 6), naming the setting to add, and its plan shows where the project lands (`into`). The status and environments answers gain `mapping`, `setup` and `problems`, and `POST /v1/projects/{id}/environments/setup` writes the setting for a project's first promotion.
- 4c45867: Every project is a folder in a Git repository: `eigenpal link`, `clone`, `projects list` and `status` always name a project, and there is no default project to fall back to. A folder linked before this release reads as not linked; run `eigenpal link <project>` in it again.
- 4c45867: `eigenpal init <name>` also creates the project's repository on EigenPal Git, sets it as the folder's `origin` and pushes the scaffold. Without a sign-in it only scaffolds and prints how to finish; when creating the project or pushing fails it says how to finish and exits with code 1. Running `eigenpal init <name> --dir .` in the folder later completes it, reusing the project an earlier run created while its repository is still empty, and `--no-remote` only scaffolds. `eigenpal dev`, `eigenpal run` and other lookups of a workflow by name act on the project the folder is linked to (`.eigenpal/project.json`, written by `eigenpal init` and `eigenpal link`, or the project repository a fresh clone has as `origin`), so two projects can each have an automation with the same name.
- 4c45867: `eigenpal promote --create-branch` creates the target environment's branch (named in the project's configuration) from the target repository's default branch when it does not exist yet. Without the flag the command stops with `target_branch_missing` (exit 6) and names it; `--dry-run` shows whether the branch exists (`targetBranch`). A Git host that refuses to create it answers `branch_create_refused` (exit 6) with what to ask your Git admin. `POST /v1/projects/{id}/promote` and `POST /v1/projects/{id}/environments/setup` take `createBranch`, and the setup takes `dryRun`. On an installation that promotes between environments, the first environment imports a repository as a project with its own Git token (no Git connection and no promotion route needed).
- 4c45867: `eigenpal promote` promotes the latest release of the environment only: the newest release that is not withdrawn on the branch the environment tracks. The `--ref` flag is gone, so a commit or a branch can no longer be promoted. `eigenpal promote 1.4.0` is refused with `not_latest_release` (exit 6) unless 1.4.0 is the latest release, and without a release the command still answers `not_released`: make one first with `eigenpal release`.
- 4c45867: `eigenpal promote` re-labels when the next environment already runs the same code under an older release (one commit released twice): the plan says so, nothing but the release number changes, and the plan and result add `relabel` (`from`, `to`). Promoting the exact release the environment runs still answers that there is nothing to request.
- 4c45867: Templates, rules, knowledge and skills are plain files anywhere in the project, used by importing them (`import offerLetter from './offer-letter.docx'`). `eigenpal dev` uploads a workflow again when a file it imports changes (only that workflow, and a skill with every file of its folder). `eigenpal init` starters add `"types": ["@eigenpal/automations/files"]` to tsconfig.json, and `eigenpal check` says to add it when TypeScript does not know an imported file. The bundled docs and skill describe the new layout.
- 4c45867: `eigenpal reviews list --status <pending|approved|rejected|cancelled|all>` lists decided review tasks, newest first, with who decided each one and when (`reviewer`, `decidedAt`); review tasks also name their input files (`subject`). `eigenpal reviews get` shows the reviewer and decision time and explains each field's `reason` in words (`reasonText`). `eigenpal runs get` keeps the review on a finished run: `review` now carries its `status`, `step`, `reviewer`, `decidedAt` and `reason`. In the SDKs, `humanReviews.list` takes a `status`, and review tasks carry `subject`, `completedAt` and `completedByName`; a run's detail lists its decided reviews (`execution.humanReviews`).
- 4c45867: Execute workflow mappings and branch predicates on real data in the isolated runtime.
  - Maps support normal TypeScript expressions, async helpers and imported functions, with durable step results.
  - Branches run all matching arms concurrently and return results keyed by step ID. Use `perStep: true` to select only the first match.
  - Code-owned workflows display their original source in Studio and are edited in their repository.
  - Builds include a versioned manifest, compiler and runtime protocol metadata, content hashes and an optional clean source commit. Failed builds preserve the previous artifact.
  - Add a TypeScript repository starter with business-rule tests, Copilot/Claude instructions and an offline authoring guide in the SDK package.
  - Honor API trigger disable flags, enforce workflow output contracts, reject static configuration callbacks, and preserve branch result types.
  - Run TypeScript, lint and workflow/dependency checks before building. Add optional test and instance checks with structured diagnostics and nonzero exit codes for incomplete validation.

### Patch Changes

- 4c45867: Vitest eval suites fail every pending case with a clear message when the eval runner cannot start or sends malformed output, and stopping Vitest (bail, timeout or Ctrl+C) cancels the running experiment. `concurrency` must be a positive integer. Agent evaluator configs now include the agent's `outputSchema` at the same pinned source commit.
- 4c45867: `GET /v1/auth/check` names a project key's project as `{ id, slug }`, like every other response. Run events page with `cursor` and `nextCursor` (null on the last page), the convention human reviews use: `runs.events(runId, { cursor })` in TypeScript and `runs.events(run_id, cursor=...)` in Python read a run with more than 1000 events to the end. Python `run(..., project=...)` names the project a target is looked up in, like TypeScript `run(target, input, { project })`.
- 4c45867: `eigenpal check` now refuses an agent whose `createAgent({ id })` differs from its folder in every project layout, with the same message as the server build.
- 4c45867: `eigenpal check` reports an agent that imports a file outside its folder, signed in or not; before, only the build refused it, after the push. The message names the import and says to move the file into the agent's folder, or into `resources/` to share it.
- 4c45867: A workflow of the same project started as a child run (`mode: 'child'`) runs the code under test: in a draft (`eigenpal run`, `dev`, `eval` on local source), a branch preview and an eval of either it runs at that build's commit, also before the project has a release. Before, it ran the live version, or failed with "Workflow not found" when nothing was live yet.
- 4c45867: An experiment cut off before it finished (for example when a release merged its pull request first) now reads "not finished" in `eigenpal experiments`. Its cancelled examples are counted as `cancelled` and kept out of the score, instead of being reported as failures.
- 4c45867: `eigenpal check` warns when the project holds no workflow or agent, so its build would go live with nothing to run. `eigenpal status` recognizes a branch whose files match what is live after a squash-merged release. It no longer reports commits ahead and behind live, or other projects that differ.
- 4c45867: Add `eigenpal clone <project> [dir]` to clone a project from EigenPal Git and link the clone; `git pull` and `git push` in it sign in through the CLI. `eigenpal run` prints a completed run's output on stdout (also with `--quiet`; `--json` still prints the whole run). The message for a project inside another project names both folders relative to the repository.
- 4c45867: `eigenpal datasets add --from-run` finds the folder of an agent run's agent by its name, so adding an agent run to its dataset works.
- 4c45867: `eigenpal check` and `eigenpal dev` fail when a workflow, step, agent or eval suite imports a package listed only in `devDependencies`, at the import's file and line: steps run with `dependencies` only, so such an import worked on your machine and failed everywhere else. Run `npm install <package>` to move it. Test files may still import devDependencies.
- 4c45867: `eigenpal dev` uploads the workflows again when a File template under `resources/templates/` is added or edited, so draft runs fill the template as it is on disk. `eigenpal setup` writes the GitHub Actions workflow for the repository's default branch instead of always `main`.
- 4c45867: `eigenpal run` and `eigenpal dev` reuse a workflow's newest draft when its source has not changed instead of uploading a new one each time. When `eigenpal dev` cannot reopen its Studio session, it now prints why and retries instead of failing silently.
- 4c45867: `eigenpal eval` rides out a server that restarts (HTTP 502, 503 or 504, or a lost connection) while it builds the draft and starts the experiment, as it already did while it waits, and never starts the same experiment twice. When the outage outlasts `--timeout`, the error says what to run when the server is back. `eigenpal eval --progress ndjson` writes its progress to stderr as one JSON object per line (`started`, `progress` with the examples done, passed and failed, `waiting`, `note`), so an agent can follow a long eval while stdout keeps only the result. `eigenpal reviews set <task> <path> @<file>` sets the field to the file's text (`-` reads stdin, `@@` starts a literal `@`), and a file that cannot be read fails instead of being stored as the value. `eigenpal runs list` names a failed step once, and a draft names every local agent it runs, also those called from the workflows it invokes.

  `eigenpal experiments get` shows why the review routing check (`human-review-routing`) failed an example: each field routed otherwise than its review fixture expects (with what was expected and what happened), each review step or field that never showed up, and its label. `eigenpal reviews get` prints a value the field table cuts in full below the table. `eigenpal status` no longer says a release squash-merged a branch that `eigenpal projects create` merged.

- 4c45867: The CLI now checks what happened when the server stops answering partway through a command, and reports that instead of an error. `eigenpal release` waits out a restart while the release builds. If the release request itself got no answer, it reads the release back and reports it. `eigenpal projects create` reads the project back instead of failing, and never asks you to push again. When the server is still down, the error explains how to check the outcome without releasing twice.
- 4c45867: `eigenpal run --input @input.json` and `--example` upload `$file` references nested in objects and lists (an example's files must stay in its folder, and a `name=@part.json` value resolves its paths relative to that JSON), and a run's input is checked against the workflow's input schema before anything is built, naming the field that does not fit (`counterparty.role: field is required`). `eigenpal init` in a clone writes the blank starter unless `--starter` names one, merges into an existing `package.json` instead of refusing (it keeps every field and script, and only replaces the failing `test` placeholder `npm init` writes), and names the project after the repository when the folder name is generic. `eigenpal projects create` shows what goes live and asks first (`--yes`, `--dry-run`). `eigenpal check` no longer ticks the headline when an agent could not be compiled, says what sign-in it needs, and reports a test script that found no tests as skipped. In `@eigenpal/automations`: an evaluator's `select` gets the full output type, a review step's output is typed from its `schema` (fields of `data` the schema does not name keep their type), an `.if` condition written as a type guard narrows the steps of its arm, and a `mockServices` entry for an inline `.invoke` answers the call instead of running the sibling workflow.
- 4c45867: A folder linked to a project signs in with a saved sign-in whose key belongs to that project (or an organization-wide one), even when another project's sign-in is active in another terminal. With only other projects' keys for that server, `key_for_other_project` names the linked project, the sign-ins it found and the `eigenpal auth login` command that fixes it. `eigenpal variables set` and `delete` work for project variables for whoever may release the project, not only owners and admins.
- 4c45867: A request that gets no answer now names the address it tried (host and path) and hints at the likely cause, instead of "Could not reach the server: fetch failed". `eigenpal run`, `dev`, `eval` and `clone` refuse an internal Git address (such as `127.0.0.1:4010`) handed out by a server on another machine, and say what the server's operator must set.
- 4c45867: `eigenpal init` checks whether the server hosts projects on EigenPal Git before it writes a file. On a server without it (a self-hosted EigenPal) it says so and shows the supported path: run `eigenpal init` in a clone of your GitHub or GitLab repository, push, and import the repository in Studio. `eigenpal auth login` says the same after sign-in, opens the API Keys page with the create form ready, and exits with a message when the input ends at the key prompt instead of printing a Node warning. New projects get a `.gitignore` and a `.gitattributes` (dataset files in Git LFS only on EigenPal Git, GitHub.com and GitLab.com, and only when git-lfs is set up). `eigenpal dev` and `eigenpal check --fix` no longer rewrite the generated types file after a formatter restyled it, and `check --fix` no longer runs the project's format script over unrelated files.
- 4c45867: A nullable workflow input (`z.string().nullable()`) keeps its type: `automations get` and `run` show `<string|null>` and accept a plain string or `null`. Draft versions read as "draft of <date time>" instead of `v0.0.<milliseconds>`.
- 4c45867: `eigenpal projects create` makes a project from a GitHub or GitLab repository: run it in a clone after `eigenpal init`, and it pushes the project to the production branch when that branch does not hold it yet, creates the project and links the clone. `eigenpal clone <repository URL>` finds the project built from that repository, or says how to make one. `eigenpal init` in a clone writes the project files into the clone instead of a nested folder, and installs the agent skill once. Starter projects are formatted as their own formatter expects, so `npm run format` leaves them unchanged. An unlinked clone no project is built from now says to run `eigenpal link` or `eigenpal projects create`, and never suggests other projects of the organization. `--input @input.json` reads `$file` paths relative to that JSON file, and evaluating a branch preview (`@<branch>`) accepts branch names with a slash.
- 4c45867: `eigenpal release` plans warn about any live workflow or agent the release takes offline, and about a branch that holds no automations at all. `--dry-run` lists the automations from your local source when the branch is not built yet. It also says when the commit, request and build will be known instead of showing them as empty. The release result names the automations it took offline.
- 4c45867: `eigenpal reviews get` lists every field of a review that checks the whole record, in the order the schema declares them, and `eigenpal reviews set` can correct any of them. The table no longer pads long values: each is cut to 60 characters, and a field that needs no confirmation shows `-`. `eigenpal reviews approve` on a task with unconfirmed required fields names those fields and says how to confirm them.
- 4c45867: `eigenpal run` and `eigenpal eval` run a branch preview: name the branch (`eigenpal run invoice-extraction@feature/new-vendor`) or the commit of its newest build, short or full (`eigenpal eval invoice-extraction@a1b2c3d`). `--help` shows both.
- 4c45867: `eigenpal docs` explains that a workflow run's definition snapshot leaves out compiled code and TypeScript source, which appear as hash references.
- 4c45867: `eigenpal runs list --tag` is repeatable: `--tag nightly --tag smoke` lists runs with any of the tags.
- 4c45867: A run that waits for a free sandbox now says what the sandbox is for: `queued: waiting for a code sandbox to run its steps in (every one is busy)`.
- 4c45867: A wait (`eigenpal run`, `runs get --wait`, `eval`, `experiments get --wait`) keeps following through a server that is briefly away (HTTP 502, 503 or 504, or no connection) instead of ending with exit 1; if the time runs out first it exits 3 with the command that resumes. Outside a wait such an answer is the new error `server_unavailable` ("the server is restarting or overloaded"), no longer `network` with a hint about `--base-url`. A web page answered with HTTP 404 is `not_found` (exit 5) naming the URL, so `eigenpal api GET` with a path no route has says so. `run` and `runs get --wait` keep following a run that waits on an agent or workflow it started, and stop with exit 0 only when the run ended or waits for a person (its own review, or one of a run it started).
- 4c45867: The documentation bundled with the CLI explains what a code step receives besides its input (`runId`, `stepId`, `attempt`, `idempotencyKey` and `signal`), with an example that charges a payment safely across retries and stops when the step is cancelled.
- 4c45867: `eigenpal experiments compare` no longer reports an example as changed when it failed the same way in both experiments.
- 4c45867: The package READMEs and AUTHORING.md describe 1.0: every code sample in AUTHORING.md passes `eigenpal check` and the type check, a code step's output schema goes through `createStep`, `.invoke` uses `mode: 'child'`, the README shows the 1.0 run request and answer, and the CLI README no longer lists a `types` command. The dataset reference uses `review` and `fail` step ids, and the docs say that every agent receives the contents of its file inputs.
- 4c45867: `eigenpal datasets add --from-run` writes the values a person changed in a review step into `meta.json`, so the example's eval completes the review the same way and can pass. `eigenpal eval` and `eigenpal run` at a branch that a release already merged answer at once (the branch has no preview; run what is live) instead of waiting for a preview. `eigenpal status` says a branch landed by a merge commit is in the live history and can be continued. A review step's `files.attachments` takes a file a step made, as the authoring guide says.
- 4c45867: `review` data, `file.fillTemplate` data and `file.writeSheet` rows typed with an `interface` type-check, and the step's output keeps that type. `mockServices({...}, { variables })` and `runWorkflow(workflow, { variables })` give a test the variables its code steps read. A judge's `select` can pass the example's `input` on as it is. `eigenpal experiments get` no longer lists an evaluator as failed under an example that passed: an evaluator without a pass of its own shows `passed: null`, and the workflow's pass rule decides. The step-types reference is the 1.0 catalog only (about 360 lines instead of 9,000), the evaluators reference no longer names a model a server may not offer, and new projects' AGENTS.md and README say the first commit goes to `main` and every later change ships with `eigenpal release`.
- 4c45867: `eigenpal experiments get` counts errored examples and shows each one's error and each model judge's reason. A draft eval compares with the latest live experiment. `eigenpal experiments compare` matches examples by name, counts an errored example as worse, and fails when the two experiments have no example in common. `eigenpal check` accepts `judgedOnly` fields inside lists such as `issues[].quote` and says when `judgedOnly` names no output field. `eigenpal runs get --step` marks review steps of an evaluation as simulated, and a server error shows its request id.
- 4c45867: `eigenpal projects create` says that the production branch is live: its first build goes live with every workflow and agent the commit holds, and later changes ship with `eigenpal release` (also in the result as `note`). `eigenpal init` in a GitHub or GitLab clone reports the repository, names the project after the repository instead of the clone's folder, says where the starter went, and no longer writes a root `input.json`. `eigenpal status` reports `local.gitLfs` as whether the project stores dataset files with Git LFS, and warns about a missing Git LFS only then. `eigenpal check` accepts a prompt of string literals joined with `+`, prints computed inputs whole or cut at a word, tells a `createStep` step to declare its variables in `createStep`, and the dataset hint shows where `judgedOnly` goes (`llmJudge({ judgedOnly })`).
- 4c45867: `eigenpal experiments list` in a clone also lists the draft experiments of workflows that were never live. `eigenpal eval <agent>` prints the agent's experiment page. `eigenpal experiments get` marks examples whose review an evaluation completed without a person and says so in its note.
- 4c45867: `eigenpal status` lists the branch previews with their state (building, waiting, ready or failed) and the automations each one runs. `eigenpal run <automation>@<branch>` right after a push says the preview is still building (exit 6) instead of "not found". `eigenpal check` reports a server that is restarting as `server_unavailable` instead of a compile error, lists the automations it could not check instead of saying "No errors in all", and prints the test summary with `--tests`. The `dataset_expected_mismatch` message names `judgedOnly` for fields only a judge grades. Run inputs: a list of files (`type: 'array'` of `file()`) takes several positional files or repeated `--input name=path`, and `--input name=@path` reads the file. `eigenpal automations get` shows an example input that is valid for objects with required fields and lists the variables of the sub-workflows a workflow invokes. `eigenpal datasets reviews create` before the automation's first release says to release it first. New projects no longer carry an `eval` npm script or starter-specific notes after you replace the starter, and `eigenpal init` in an existing repository keeps `npm run format` away from the repository's own files.
- 4c45867: `eigenpal check` now checks agents in a clone that is not linked to a project yet, so the first build never puts an unchecked agent live. When an agent still cannot be checked, the summary starts with "Check incomplete" and names it instead of reading like a pass.
- 4c45867: CLI output reads better: `eigenpal init` turns Git LFS on for a GitHub or GitLab clone when git-lfs is installed; `eigenpal eval` prints a `waiting:` line every 30 seconds to a piped caller across building, uploading and waiting; `eigenpal run <automation> ./input.json` takes a dataset example's input.json as the whole input; release plans list automations as one readable line, a first release marks its automations as new, `releases list` says "1 release" and shows "● live" instead of "live in live".
- 4c45867: Evaluation results agree with themselves. An exact comparison that found a difference reports `passed: false`, even when a lowered threshold gives it partial credit. Only that evaluator row changes: the example's verdict and the pass rate still follow the weighted score and the pass threshold (or the pass rule), so a workflow with a lowered threshold passes the same examples as before, now with the differing field shown as not passed. Extra array items that the default `items: 'at_least'` accepts are listed as `allowedExtraItems` in `experiments get` and the evaluator details. A model judge also sees the run's input (with the text of its files, at most 120,000 characters of file text per call, the input cut at 150,000 characters) next to the output, runs at temperature 0 with a fixed seed where the provider supports one, and is told that values from the input are not invented. `datasets check` reports a field that every example leaves out of expected.json once, with advice that fits the workflow's evaluators. When a project is created, a workflow that reads project variables not set yet records its eval baseline at the first live build after they are set. Until then, pull request checks require every case to pass. A live result where every run errored is recorded again at the next live build.
- 4c45867: - `eigenpal check` no longer reinstalls packages you installed with npm when they match the lockfile; it installs when the project folder has none yet or package.json or the lockfile changed since.
  - `eigenpal projects create` says plainly that the production branch goes live at once, with no release and no eval first, and how to evaluate an automation first. Its plan warns when the commit that goes live holds files the `.gitignore` keeps out, such as `node_modules`, and says how to pick your own branch name for the pull request.
  - `eigenpal release` says that the first release is 1.0.0 whatever the size, and after a merge says the next change can go on from the same branch.
- 4c45867: Studio's run form can fill its inputs from a dataset example, names the field in every problem, and no longer sends untouched text as `""` (a blank nullable field runs as `null`, a blank optional one is left out). Booleans are a Yes/No toggle, and a rerun with changes brings the earlier run's uploaded files. Approving a review summarizes the values you changed, and the review queue names a case by its first short input values. The releases table shows each release's eval results per workflow and agent, linked to the experiment (`automationId` on a release's eval rows). A project's status says which automation started an agent's last run (`lastRunBy`). The CLI note for an agent draft says it was uploaded to EigenPal, not to your Git host.
- 4c45867: Add `eigenpal eval <automation>`: runs an automation's eval cases on the instance, names each failing case and field, exits 1 on a failure and 2 on misuse, and supports `--json`. Eval runs, including the Vitest integration, now need only Node.
- 4c45867: The environments answer gains `installation` (each environment of the installation in order, with the Git credential name and user it uses) and `configured` (what the project's configuration says per environment), and `setup.environments` lists every environment not set up yet; `POST /v1/projects/{id}/environments/setup` sets them all up in one commit. Setup requests now come from `eigenpal/_setup/<project>`. `eigenpal status` names every environment a project is not set up in yet.
- 4c45867: `eigenpal eval <name>@<branch>` and `eigenpal run <name>@<branch>` right after a push wait for the branch's newest commit to be previewed instead of using the older preview. A preview that does not finish building within `--timeout` exits 3 and starts nothing.

  Experiments of a preview name its branch or pull request and commit (`preview` in `eigenpal eval`, `experiments get` and the API).

  `eigenpal releases get` lists the release evals of agents next to those of workflows (`kind`), and the release hint suggests `eigenpal eval` for every workflow the release changes before its agents.

  `eigenpal eval` of an automation with no examples asks only for an example when it already has an evaluator. `eigenpal check` says that an expected.json may leave out a field no exactDiff `select` reads. `eigenpal automations get <name>@live` counts the examples of the clone it runs in, and shows the variables an agent reads. A draft run names every local agent it runs, also those an imported sub-workflow calls.

  The `scores` argument of a callback pass rule (`.defineEvalPass((scores) => ...)`) is documented: it maps each evaluator's name to its score from 0 to 1.

- 4c45867: `eigenpal experiments compare <after> <before>` names its sides `after` and `before` in JSON and prints a readable summary (evaluator scores before and after, and each example that changed) in a terminal. `eigenpal eval` reports a baseline with the same worse and better rule as `compare`, so a lower evaluator score counts as worse. `experiments list` and `experiments get` show where an experiment ran (live, draft or preview), its version and its score, and list evaluators in a stable order. An expected failure that failed differently prints what was expected and what happened, and `runs get --json` includes `error.statusCode`. Next steps name the automation, never its internal id.
- 4c45867: Vitest runs each repository eval suite as one experiment, so Studio shows one row per suite. Cases still report live and run five at a time by default (set `concurrency` to change it). A case finishes only when its evaluators have graded it. Failures name the evaluators that failed and link the run, and timeouts cancel the remaining work. Experiment runs now include an `outcome` field (`pending`, `passed`, `failed`, `errored` or `ungraded`).
- 4c45867: Evaluations read more clearly. An example that expects its run to fail is decided by the failure match alone: model judges and callback evaluators no longer score it, and a callback no longer receives `expectedError`. A failed exact comparison stores each field that differed with its expected and actual value, and when two lists differ in length the report lines their items up, so one added or dropped item reads as that item. A model judge given a scan or an image it cannot read is not asked: its score reads "not scored" with the file, and it never fails the example (one that no other evaluator scored fails, saying nothing checked it). Workflows converted from YAML no longer pass an expected failure to a custom script. `experiments get` lists examples by name, keeps the evaluator averages of the whole experiment with `--failed` (and says it shows the failed examples), names the example on every evaluator line, and prints expected and actual values and judge reasons. The CSV export adds `failedBy` and a score and reason column per evaluator. `runs list --example <name>` also finds the runs of a draft eval of that example.
- 4c45867: `llmJudge` now shows image inputs (PNG, JPEG, GIF, WebP) to a judge model that reads images. When the judge model does not read images, the example's judge result is "not scored" instead of a silent pass, and `eigenpal experiments` says how many examples each judge did not score and why. A new `input: false` option on `llmJudge` keeps the run input away from the judge. Errored runs now read "counted as 0" in experiment summaries, and `eigenpal datasets check` names a field inside a list as `issues[].quote` in its `judgedOnly` advice.

  `eigenpal dev` now syncs each automation's `dataset/` folder to its draft the way `eigenpal eval` sends it, so the draft's examples show up in Studio. When the dataset cannot be synced, `dev` lists the automation as `dataset did not sync` with the reason (JSON state `dataset_not_synced`, events `dataset_failed` and `dataset_synced`) instead of `ready`. While a sync keeps failing, `dev` sends the same folder again only after a growing delay (15 seconds, doubling, at most 10 minutes) or as soon as the folder or the draft changes.

- 4c45867: `eigenpal experiments list` reports an experiment whose runs all errored as `failed` and counts errored runs as failed examples; `experiments get` says that a failed run got no evaluator. `llmJudge` takes `judgedOnly: ['field']` for free-text fields only the judge grades, so expected.json may leave them out and `eigenpal check` does not warn about them, and judge selectors and custom scores receive the example's `input`. Experiments report `erroredCount`.
- 4c45867: Unit tests can load workflows and agents that import project files (`./offer-letter.docx`, `./style.md`, a skill's `SKILL.md`): each import is the same reference the build gives it, and an import `with { type: 'text' }` is the file's text. `loadProject()` handles this under Vitest, Node (22.18 or later) and Bun. For a Vitest test that imports a workflow or agent file directly, add `eigenpalFiles()` from `@eigenpal/automations/vitest` to the Vitest config (projects from `eigenpal init` have it); under Node or Bun, preload `@eigenpal/automations/register`.
- 4c45867: `eigenpal check` refuses imported project files a run could not read (a path in a hidden folder or longer than 256 characters), more than 200 imported files or 100 MB of them in one project, a skill folder with more than 128 files, and a `SKILL.md` imported by a workflow (only agents take skills). The types of imported files (`@eigenpal/automations/files`) are no longer added when a project has no tsconfig.json; list them in your tsconfig.json.
- 4c45867: `eigenpal init` in a clone of a GitHub or GitLab repository writes the starter project next to what the repository holds (keeping its README.md and .gitignore, refusing to replace any other file) and creates nothing on EigenPal, so no sign-in is needed. Commit, push, and import the repository in Studio.
- 4c45867: `eigenpal init` writes `package-lock.json` before its first push, so the project's first server build installs and goes live; the starter's next steps and README use npm, and its Vitest range installs with the npm that ships with Node 22.
- 4c45867: The default `eigenpal init` starter is now called `payment-review` (it was `typescript`, though every starter is TypeScript). `eigenpal init <name>` still uses it; `--template typescript` is no longer accepted, use `--template payment-review` or leave `--template` out. Two starters are renamed too: `human-review-confidence-exception` is `review-low-confidence` and `human-review-explicit-critical` is `review-critical-fields` (the old names are refused).
- 4c45867: `.invoke({ agent: reviewer })` with an imported agent is named by the agent's folder everywhere, as `agent: 'reviewer'` is: in the manifest, the canvas, the run and `eigenpal check --connected`. An invoke whose agent or workflow is not one of the project (for example an agent made with `createAgent` inside the workflow file) is now an error in `eigenpal check` and fails the build, instead of going live and failing at run time. `.invoke()` refuses an option it does not take: `execution: 'child'` says to write `mode: 'child'`. The outline of an invoke carries its target's declared output, and an if or branch case carries its condition, so Studio shows both.
- 4c45867: Lightweight agents can inspect uploaded text PDFs and text files through bounded, traced tools without a filesystem sandbox. Workflows can pass files and typed parameters to a child agent and wait for its result. Repository checks require explicit stable workflow and agent identities, while display names and descriptions remain editable. Workflow builders now also support `.build()`.
- 4c45867: `eigenpal automations list --live` no longer lists an automation whose folder was removed from the live build, and `eigenpal automations get <name>@live` answers that it is not live.
- 4c45867: A pull request merged before its EigenPal check finished stops the check's evals, since the release scores the same content. Those stopped experiments are left out of `eigenpal experiments list` and of an example's runs; `eigenpal experiments list --all` (and `runs list --example <name> --all`) lists them. The API takes `includeMerged=true` on `GET /v1/automations/{id}/experiments` and, with `hasExample` or `exampleId`, on `GET /v1/runs`.
- 4c45867: Name development sessions with --name, defaulting to the machine hostname, and print the short session ID for matching the CLI to Studio.
- 4c45867: A new agent runs before it has ever been live: `eigenpal run`, `dev` and `eval` on local source, a workflow draft that calls it, a branch preview and a pull request check run it at that commit. Asking for the live version of such an agent says it is not live yet instead of calling it archived.
- 4c45867: A project (the folder that holds the EigenPal config file) is now self-contained when it builds: `check`, `dev` and the server build refuse an import that resolves outside the project folder, including through a symlink or a `tsconfig` path alias, and name the importing file, line and the path outside. npm packages installed in the project are fine; publish shared code as an npm package. A project inside another project is refused too.
- 4c45867: `projects create` on a protected main merges its pull request with a merge commit where the repository allows one, and brings your branch in line with main afterwards, so the first `eigenpal release` no longer conflicts with the scaffold. `projects create --dry-run` lists what the commit that goes live holds and names uncommitted or untracked work it leaves out. `release --dry-run` warns when main does not merge cleanly into your branch, says plainly that the release goes live before any eval scores it (and how to see scores first), calls a squash commit a squash commit, and marks new automations as new. `releases get` shows the eval scores recorded when the release went live. `status` right after `projects create` says the first build is on its way.

  A release that lands a commit changing only datasets now builds it instead of waiting forever. While it waits, `release` names the commit it waits for, and the server stops after 45 minutes with a `not_live` error that names the commit that was not built.

- 4c45867: `eigenpal release` merges the release request on projects connected through EigenPal's GitHub App, instead of stopping with "the access token has no write access". A request a person merged a moment ago is numbered at once. After releasing into the last environment, `next` no longer suggests a `promote` that cannot run; `status` no longer says "Live in live"; `releases get` and `releases list` name who made a release as Studio does, and a release lists the automations it removes (`removed`).
- 4c45867: `eigenpal release` now builds the branch before it merges, like a deploy build: the project must compile, type-check and pass the `eigenpal check` rules. While it builds the command says so, then "Build passed: merging". A branch that does not build is never merged: the release stops with `build_failed` (exit 1) and the first error with its file and line, the request stays open and what is live does not change. A commit that built already is not built again, and releases still do not wait for evals.
- 4c45867: `eigenpal release` merges the release request when EigenPal's GitHub App may merge it, instead of answering "main is protected" on an unprotected branch. When merging really is refused, the error names the rule or quotes the Git host's reason, and `--dry-run` warns about it up front (`plan.blockedBy`). The plan shows the number and tag the release gets and the branch head it lands. Running the same command again after a person merged the request follows the release at once, and a commit that was released already answers that release instead of getting a second number.
- 4c45867: Capture a credential-free repository browser URL when compiling workflows so Studio can link to their source repository.
- 4c45867: Define reusable evaluation datasets with inputs and optional ground truth, then bind them to compatible workflows or agents. Dataset suites use the existing experiment runner, fixture uploads, and versioned scoring rules. Existing case-based suites remain supported.
- 4c45867: Workflow steps run once by default again, as in 0.25: a workflow's `retry` applies only to steps that are safe to replay (`web.read`, `email.send`, `http.request` with GET or HEAD), a step's own `retry` is honoured, and attempts wait with backoff. A workflow invoked inline by name brings its variables, its files and its output defaults. A `forEach` with concurrency stops starting items after one fails. An unpinned workflow of another project run inline is a type error. `eigenpal check` accepts imports written with `.js`. `eigenpal clone` keeps your own AGENTS.md and CLAUDE.md. `auth logout --profile` removes the named profile. `link --replace` repairs a broken link. Evals sign in like `eigenpal run`. Piped output keeps its warnings. Starters without a dataset get no `eval` script. `auth login` uses the same default server as every other command. Ctrl+C in `eigenpal dev` exits 130. The TypeScript client keeps its request timeout when you pass an abort signal.
- 4c45867: `reviews get` names why a field is listed in words (`not selected` instead of `unmatched`), and `reviews list` and `reviews get` show whether a task's run was a draft or preview run and when it started (`runSource`, `runStartedAt`).
- 4c45867: A run whose workflow reads variables that are not set is refused when it is started (409 `variable_missing`), naming the variables and the command that sets them, instead of failing after it waited for a worker. A failed run says why it failed rather than "Run failed while running.". A run waiting on an agent or workflow it started says so in `waitingFor` (with that run and whether it is queued or running), also in `eigenpal experiments get`; run steps carry `waitingOn` and no longer show the wait reason as an error. `eigenpal runs get` adds `commit`, the project commit that ran. `eigenpal check --connected` and `eigenpal automations get` check variables with a project key too.
- 4c45867: `eigenpal run --help` describes the flat project layout: any folder holding a workflow or agent definition is an automation, and nested folders join with `--` in its name.
- 4c45867: `eigenpal runs get --step` can be repeated to show several steps, and in a terminal it shows just those steps (input, output, error, times, models) instead of the whole run. `eigenpal variables set --type string|number|boolean` sets a variable's type, which is checked when it is saved; without `--type`, setting an existing variable again keeps its type instead of turning it into text, and keeps a secret secret instead of making it a plain variable that shows its value (`--no-secret` makes it plain). The run summary no longer says the time outside steps is "the worker preparing the run". Workflows built with this SDK report when an `if` or `.branch()` ends (after the steps of the case it took) and mark a parallel block or branch whose step failed as failed, with that step's error.
- 4c45867: `eigenpal check` loads every workflow's input and output schema with the platform's validator, and a test that mocks a child run of a workflow of the project now checks the child's input as the platform does. `runs logs` ends with how the run ended (`succeeded`, `failed` with its error, or `cancelled`), and agent logs show each tool result and the final answer. `runs get` calls the run's time without its waits `worked`.
- 4c45867: `eigenpal runs get` lists steps in workflow order (a block before its steps, loop items by index), names the run an invoke step started (`childRunId`), and its step time no longer counts a wait for a person or parallel steps twice. `eigenpal runs logs` marks times as UTC, shows a skipped step as skipped with its reason, and names the run an invoke step started. `eigenpal runs list --automation <workflow>` also lists the runs that ran that workflow inside their own.
- 4c45867: `runs list` leaves out the runs another run started (an agent or sub-workflow a step invoked) unless `--automation`, `--experiment` or `--example` narrows it, and shows each run's source. Run records name the run that started them (`parentRunId`) and what started them (`trigger`), and `run` and `runs rerun` show the input the run was given.
- 4c45867: `run` and `runs get` report the time a person held a run at a review as `reviewWaitMs` ("waiting for a review" in the time line) instead of counting it as running, and `waitingFor` says a run is resuming once the run it waited for has ended.
- 4c45867: `eigenpal runs get` and `eigenpal runs list` take a run's source from the server: a draft or branch preview run, and an agent or sub-workflow run one of them started, reports `source: "draft"` or `"preview"` with `version: null`, never a commit hash as its version. A `review` step without a `selection` now asks a person to check the whole record and approve or reject it, without confirming every field one by one; pass a `selection` to require confirmation of chosen fields.
- 4c45867: Runs read the same everywhere. `durationMs` is the time a run worked, without its wait in the queue or at a review (shown apart as `queuedMs` and `reviewWaitMs`). `runs list` has a TRIGGER column, so eval runs never pass for production runs, and shows CREATED, the time it is sorted by. `runs get` lists steps in the order the workflow is written, parallel blocks included. `runs download <run> input/<path>` saves a file the run was started with where its `{"$file": "input/<path>"}` points. `runs cancel` says the run stops within a few seconds, even with a step still running.
- 4c45867: The TypeScript starter accepts `.ts` import paths, as the docs examples write them.
- 4c45867: A design guide for people and coding agents: `eigenpal docs read reference/designing-automations` says where a project and its automations go, when to write an agent instead of a workflow, which step type fits a task, how to use AI steps so results stay stable, and how to prove a change. The agent skill and AUTHORING.md point to it.

## 0.25.4

### Patch Changes

- 7a90341: `eigenpal run workflows.<slug>@^1` and `eigenpal rerun --version ^1` accept workflow version ranges; help and bundled docs explain how versions resolve.

## 0.25.0

### Patch Changes

- c944d17: Bundled docs describe named client certificates (mutual TLS) for SSO, file sources and webhook endpoints.

## 0.24.6

### Patch Changes

- 5206255: The standalone summary agent reads more kinds of case files. Word documents (`.docx`) are split into heading sections with their tables, and a citation scrolls to and highlights the paragraph in a read-only Word viewer. PowerPoint decks (`.pptx`) become one source per slide (text, tables and speaker notes), shown in a slide viewer that opens the cited slide. Outlook (`.msg`) and `.eml` emails bring their attachments along as their own sources, named `email.msg › file.pdf`, while signatures and unsupported files are listed in the email instead. PNG and JPG images are read with the same OCR as PDFs and highlight the cited text. CSV files (UTF-8 or Windows-1250, comma or semicolon) open in the workbook viewer with values kept as written. Legacy `.doc`, `.docm` and `.ppt` files are refused with a message to save them in the current format. Its Word editor moves to DOCX Editor 2.39.0.

## 0.24.4

### Patch Changes

- 5884992: The standalone summary agent's public research supports Linkup (EU-based) next to Exa. By default it uses the provider whose key is in the `eigenpal-summary-agent` Secret: `EXA_API_KEY` first, then the new optional `LINKUP_API_KEY`. The new `summaryAgent.research.provider` Helm value (`exa` or `linkup`) pins one; a pinned `linkup` is off without its key and never falls back to Exa. `summaryAgent.research.linkup.excludeDomains` (a block list of market-report, stock-aggregator and generated company-profile sites by default) and `summaryAgent.research.linkup.fetchTopResults` (full page text for the top 2 results of each search by default) tune Linkup's sources.

## 0.23.22

### Patch Changes

- 06194fb: Bundled docs include the Summary Agent per-model context window settings in the Helm values reference.

## 0.23.19

### Patch Changes

- cb93544: Document GPT-6.2 Astra and Sol for structured extraction and use GPT-6.2 Sol in the judge stability examples.

## 0.23.17

### Patch Changes

- 9698734: Update third-party dependencies to their latest minor and patch releases.

## 0.23.13

### Patch Changes

- 44349f8: Internal cleanup: removed an unused run-request helper. No user-facing change.
- 2a2fb7a: The bundled Prometheus metrics guide now lists the `invalid_secret` webhook failure reason.

## 0.23.10

### Patch Changes

- fedf770: Bundled docs describe the API request log and `EIGENPAL_REQUEST_LOG`.

## 0.23.8

### Patch Changes

- c465c4f: Prometheus metrics: run, human review, and webhook counters and histograms now carry an `internal` label, so alerts can leave out traffic from demo and test organizations listed in `EIGENPAL_INTERNAL_ORG_IDS`.

## 0.23.7

### Minor Changes

- 9469d09: Remove the `workflow step exec` command. It only printed a disabled-command message and exited 2, so there is no replacement behavior to migrate to. Use `eigenpal run` or `eigenpal workflow experiment run` instead.

### Patch Changes

- 101e8a2: Bundled API docs now name the API "EigenPal API" in the OpenAPI specification that `eigenpal docs` serves offline.
- dfcc71e: The bundled workflow reference for coding agents no longer lists the removed reusable-block step. To run another workflow's steps inside the current run, use an Invoke workflow step with `execution: inline`.
- 8645bc7: Send Email steps now honor the retry setting. They retry only when the provider did not accept the message, so a retry cannot send it twice.
- 9469d09: Show the server's error message instead of a bare HTTP status, exit with code 2 for invalid flags, fail with a clear message on 401 or 403 from hosted source export, and share one upload implementation with the SDK.
- 9469d09: Make every run and experiment wait share one exit-code rule: exit 1 when a run or experiment has a failed, cancelled or rejected execution, and exit 2 when the wait times out. An example run that times out now reports a real timeout error instead of a fake `timeout` status.
- 710a5d5: Remove the parse-v2 smoke-test pointer from the bundled docs. The script it referenced was deleted from the repository.
- f8dc232: Refresh the bundled agent reference docs (evaluators, step types, workflow YAML and dataset format) to the current wording, with colons in place of em-dashes in headings and field descriptions.
- a63d4fe: The bundled errors guide now lists `invalid_value` as the only validation issue code. The public API used `invalid` on seven routes before and now uses `invalid_value` everywhere.

## 0.23.6

### Patch Changes

- 1daf6d9: Bundled self-hosting documentation explains every Helm value and environment variable.

## 0.23.4

### Patch Changes

- a679fff: The CLI now retries rate-limited requests a few times, waiting as long as the server asks, and reports a request that is still rate limited as a rate limit with how long to wait, instead of as a validation failure.
- a679fff: `eigenpal workflow step-type get <type>` now accepts `--json`, like the other commands. Its output was already JSON.
- a679fff: `eigenpal workflow push --json` now prints the same shape on create and update, `{ id, name, version, versionId, created }`, so `jq -r .id` always gives the workflow id. `eigenpal workflow list` shows each workflow's name and version again, and its `--json` rows include `name`, `description` and `version`. New `eigenpal workflow get <id-or-slug>` shows one workflow's name, version, folder and your access, with `--json` for the full record. `workflow push --bump` now reads the current version correctly.
- 9cdd671: `eigenpal workflow experiment run --wait` now returns only after every run has finished and been graded, so its pass rate matches `workflow experiment results`. Previously it could return while the last runs were still being scored and report a pass rate that was too low.
- 8456358: The bundled step reference in `eigenpal docs` now covers OCR word confidence in extraction grounding and the `lineageFrom` option on human review.

## 0.23.3

### Patch Changes

- b92b4e8: The bundled self-hosting docs in `eigenpal docs` now describe the install preflight check and how to run it on its own.

## 0.22.6

### Patch Changes

- a12f7d4: Bundled self-hosting documentation describes the per-value Secret references and the optional External Secrets support of the Helm chart.

## 0.22.4

### Patch Changes

- 2e6cab7: Bundled self-hosting documentation now covers OCI chart mirroring and Argo CD multi-source installations with environment values stored in Git.

## 0.22.0

### Patch Changes

- 03fe2fb: Update the bundled deployment references for explicit model registries, required maintenance, scoped sandbox storage credentials and versioned release charts.
- 00a681a: Add the on-prem installation and configuration guides to the bundled documentation, covering deployment settings, environment variables, agent sandboxes, SSO, workflow promotion and operations.

## 0.21.0

### Patch Changes

- 2f63149: The CLI service account guide explains how to preserve key access during rotation and who can revoke admin service account keys.

## 0.20.99

### Patch Changes

- 996d1ef: Run responses expose structured errors with a machine-readable code, message,
  retryability, and the configured business status code and step for workflow
  rejections. Update consumers of the previous string error to read error.message.
  HTTP success remains independent of the processing outcome.

## 0.20.94

### Patch Changes

- 1efa7bb: Document how to select GPT-6.1 Terra for structured extraction, including reasoning settings and token prices.

## 0.20.91

### Patch Changes

- 9580ac0: Refresh CLI dependencies for continued compatibility and maintenance.
- cdfc91d: Refresh CLI and SDK dependencies for continued compatibility and maintenance.

## 0.20.87

### Patch Changes

- 6f24a32: `eigenpal workflow validate` and `push` now warn about step settings that are silently ignored (for example `strategy` on a parse step or `outputSchema` on a script) and suggest the closest supported setting. The "add an enum" hint no longer fires on open-ended fields such as VINs, names, years and ids.

## 0.20.86

### Patch Changes

- ab37b58: Refreshed the bundled skill reference so its schemas match the current validation rules.

## 0.20.74

### Patch Changes

- 374df12: The bundled agent authoring reference now explains that credit checks use actual usage without reservations, including how an agent stops after reaching its model credit limit.

## 0.20.73

### Patch Changes

- 095515e: Bundle the public agent authoring guides, including callback capabilities, shared resources, filesystem options and typed evaluations. Clarify the distinction between the authoring SDK and API clients.

## 0.20.71

### Patch Changes

- 28d79f3: Evaluate individual agent examples with the same versioned evaluation rules and pass decision used by batch runs.

## 0.20.63

### Patch Changes

- 7d9ae17: Use customer-neutral file-source examples in the bundled workflow reference.

## 0.20.63

### Patch Changes

- 105f356: Workflow examples use current model IDs, and evaluation guidance covers reasoning settings and checks when changing models.

## 0.20.53

### Patch Changes

- eabef69: Agent packages now use TypeScript for configuration and schemas. Frozen installs require captured definitions so resumed runs continue using the same version.

## 0.20.49

### Patch Changes

- 430b899: Agent and dataset validation accept explicitly unconstrained schemas while continuing to reject unsupported schema roots.

## 0.20.49

### Patch Changes

- d5c03aa: Create, validate and release agents with typed TypeScript configuration and schemas. Existing agents remain supported, and dataset validation checks the agent's declared schemas.

## 0.20.47

### Patch Changes

- 80dc888: Git authentication keeps working after runtime upgrades when running the CLI from source.

## 0.20.45

### Minor Changes

- 0be0b92: The CLI now follows the chunked Files upload transport, so large on-prem file uploads work without browser-reachable object storage.

## 0.20.45

### Patch Changes

- ded47bf: Clarify how to flag specific dataset review fields and attach field comments with current workflow values. Agent guidance now keeps expected outputs aligned with the full intended workflow output and leaves comparison rules to evaluators.

## 0.20.42

### Patch Changes

- f386a5a: Updated workflow guidance to explain how waiting for child runs frees processing capacity and how to start a child without waiting for its result.

## 0.20.39

### Patch Changes

- 100a4bf: The workflow reference now documents `source` on file-list inputs (`type: array`, `items: { type: file }`), which take one file reference per file.

## 0.20.37

### Patch Changes

- fefb517: The CLI now identifies itself on every API request with a `User-Agent: eigenpal-cli/<version> (<runtime>; <os>)` header and the same `X-Eigenpal-Sdk-*` headers the SDKs send, so CLI traffic and errors can be told apart from SDK and browser traffic. Runs started from the CLI record the CLI version in their trigger metadata.

## 0.20.29

### Patch Changes

- a58599b: The bundled webhooks guide and reference now cover delivery settings, the retry schedule, and how to ask for a retry while your receiver is still storing a run.
- 01f6337: The bundled Prometheus metrics guide now documents webhook delivery metrics and example alert rules.

## 0.20.28

### Minor Changes

- 6f7d5e5: Review document-parser migrations before publishing them with the new parser migration command. Updated workflow templates and agent guidance use automatic parsing by default. Inspect parsing configuration readiness through the CLI and SDKs to check whether your deployment has providers for scanned documents.

## 0.20.27

### Patch Changes

- f92892c: Simplify the bundled Prometheus metrics guide to bearer API key authentication and the metrics reference.

## 0.20.22

### Patch Changes

- c675df3: Evaluation summaries now distinguish execution success from evaluator verdicts. Existing success-count fields remain available, and online validation warnings no longer cause a failed validation exit.

## 0.20.21

### Minor Changes

- 7e2ebe0: Use `eigenpal runs list --tag <tag>` to find runs with an exact tag, such as a request ID.

  Start an ad-hoc workflow or agent run with `eigenpal run <target> --tag <tag>`. Repeat `--tag` for multiple tags.

## 0.20.13

### Patch Changes

- 812c311: Apply security updates to workflow validation dependencies.

## 0.20.11

### Patch Changes

- 112e490: The bundled self-hosting docs now explain that `EIGENPAL_BROWSER_STORAGE_ORIGINS` is read from the app container environment.

## 0.20.11

### Patch Changes

- e187c5e: `eigenpal auth login` now opens the dashboard in your browser without routing the URL through a shell, so an unusual server address can never be interpreted as a command.

## 0.20.9

### Patch Changes

- 9a30b02: Reviews → Datasets: dataset review requests gain a `cancelled` lifecycle status. The CLI accepts `update --status cancelled` (and shows it in `list --status` filters), and the TypeScript/Python SDK status enums include the new value.

## 0.20.5

### Patch Changes

- faf6d1e: `eigenpal auth status` (alias `whoami`) shows the active profile, server URL, and whether the credential validates, with `--json` support for scripting.
- faf6d1e: `--json` output is now safe to pipe: status chatter stays off stderr so `2>&1 | jq` parses, and re-pushing identical YAML with `workflow push --file X --json` reports `{ unchanged: true }` instead of an error.
- faf6d1e: `eigenpal reviews` dataset-review actions and decisions now use `remove` / `removed` instead of `reject` / `rejected`, matching the public API rename.

## 0.20.3

### Minor Changes

- baddbf0: Expected-output files are first-class reviewable units: `pull --out <dir>` downloads per-example expected files (reviewer-corrected when the item has an overlay entry, else the snapshot) alongside `item.json`; `item --action edit-file` uploads corrected bytes (`--file-path` fixes an existing file, `--new-path` uploads a brand-new one, 50MB cap); `item --action file-decision` records per-file approve/reject with notes (`--comment` alone is a note and needs an existing decision); `get`/`items` show per-file decision summaries. Reconcile corrected files into the live dataset by hand — reviewers can err.

## 0.20.0

### Minor Changes

- 0ce2092: `eigenpal workflow dataset review-request` (and the `eigenpal agents dataset` mirror) is the agent-friendly review loop: create a request with reviewer instructions, `--focus` / `--focus-reason` paths, `--ignore` paths reviewers can skip, and per-example `--item-note` / `--field-note` comments; `list`/`get`/`events` expose `progress.complete`, `fieldDecisions`, and `inputDrifted`; `item --action` records approve/reject/comment/edit plus per-field `field-decision` (clear with `--clear` / `--decision null`); `update --status closed` finishes the request. There is no auto-apply — pull and reconcile examples manually. Reject is recommendation-only; nothing is deleted.

## 0.17.5

### Patch Changes

- e3c0246: CLI skill reference documents the new `ai.figure-crops` workflow step for cropping and captioning figures from parsed PDFs.

## 0.16.12

### Patch Changes

- ff1b8c9: `eigenpal runs get` lists slim step rows by default. Pass `--include input,output` or `--step` to fetch full payloads for the steps you care about.

## 0.16.9

### Minor Changes

- cd71a31: The CLI can now manage more of an automation's live lifecycle from the terminal: work pending human reviews by inspecting tasks, confirming fields, approving or rejecting decisions, and downloading attachments; delete workflows and agents; and list, create, rename, or delete workflow folders. Workflow moves now use the public API, and destructive commands require explicit confirmation in interactive and automated environments.

## 0.16.7

### Patch Changes

- 35375db: The CLI now uploads macro-enabled Excel workbooks with the correct media type, so original `.xlsm` workflow inputs work without manual conversion.

## 0.16.4

### Minor Changes

- 1c48a4a: The CLI now uploads large run files with resumable, storage-direct transfers, so multi-GB inputs stream from disk instead of loading into memory or a single request.

### Patch Changes

- 1c48a4a: Dataset import and export now keep a single `/api/v1` prefix when the CLI base URL already includes `/api/v1`, so those commands reach the dataset API instead of a doubled `/v1/v1` path.
- 1c48a4a: The CLI now recognizes `.zip` files when uploading reusable workflow inputs, so archive uploads get the correct content type without extra flags.

## 0.16.2

### Minor Changes

- d46a558: Workflow authoring now includes human-review guidance and ready-to-use templates for confidence-based exception review and explicit approval of critical fields.

## 0.16.1

### Patch Changes

- e0c01f7: CLI archive handling now rejects malformed ZIP64 data safely instead of risking an unbounded processing loop.

## 0.16.0

### Minor Changes

- 4464686: Manage organization email servers with `eigenpal email-servers`: list and inspect `ems_…` servers, create or update Resend and SMTP providers (including an optional SMTP CA PEM), delete servers, and send a live test message with `--to`. Secrets are read from stdin, a file, or a secure prompt — never from command-line flags.

## 0.15.0

### Minor Changes

- a74cdc9: Experiment analysis is now built into the CLI for workflows and agents: summarize pass, fail, error, and score totals; filter failures by evaluator; inspect structured discrepancy paths; and compare actual outputs between batches. Run payloads can be projected with `--select`, and repository-level validation discovers nested workflow projects automatically. Polling commands also expose consistent wait limits and reject flag combinations that cannot produce a reliable verdict. Waiting commands now keep human output concise by default; pass `--json` whenever scripts need the terminal payload.
- a74cdc9: `eigenpal docs` now lists, searches, and reads the complete release-matched platform documentation offline, including detailed evaluator syntax, workflow step guides, CLI reference, and the OpenAPI contract.

### Patch Changes

- a74cdc9: CLI file uploads now send valid content types for Outlook and unknown files, cancellation confirms the asynchronous request clearly, and run comparisons show every repeated workflow step by branch and iteration path.

## 0.14.3

### Patch Changes

- ed3a029: Workflow YAML can configure model-aware reasoning effort on AI steps and LLM judges. Omit the setting to preserve each model's current default.

## 0.14.0

### Minor Changes

- 622e308: CLI evaluator authoring now exposes exact-diff per-field rules for array
  cardinality and order, strict extra fields, numeric tolerance, and optional typed
  single- or composite-field `matchBy` identities. Generated guidance explains
  array and item paths, ordered prefix compatibility, bounded unordered matching,
  grounding metadata exclusion, and migration from legacy evaluator options.
- 622e308: The generated step catalog now documents `ai.parse` `outputFormat: layout`,
  including its PDF-only requirement, compatible native modes, fail-closed native
  behavior, and page-level OCR fallback in hybrid mode. Workflow authors can
  discover and configure layout-preserving parsing without leaving the CLI
  authoring workflow.
- 622e308: The generated step catalog now documents the complete Spreadsheet to JSON
  authoring surface: `.xls` and `.xlsx` input, header and column selection, ranges,
  raw or displayed values, blank handling, optional metadata and diagnostics, CSV
  projection compatibility, and configurable safety limits.

### Patch Changes

- 622e308: CLI authoring guidance now covers the template lifecycle and file uploads,
  workflow creation and updates, dataset and evaluator `--file` usage, and
  discovery of evaluator types, step types, and models. Examples also use the
  correct workflow, agent, and execution IDs and clarify how to invoke runs,
  prepare expected artifacts, and review outputs.
- 622e308: Commands that require confirmation now fail immediately in CI, piped sessions,
  and agent terminals instead of waiting for input that cannot arrive. Help text
  identifies the required `--yes` or `--force` override for destructive and
  replacement actions, while `eigenpal auth login` remains an explicitly
  interactive flow.

## 0.13.2

### Patch Changes

- 7bdeb95: CLI installation no longer downloads packages already included in its self-contained executable, reducing install overhead and improving compatibility with restricted enterprise networks.

## 0.13.1

### Patch Changes

- 56f8c5f: `workflow versions create --file` now resolves local `template:` paths the same way as `workflow push`, and `workflow templates smoke --data` help documents the JSON fixture file path.
- 56f8c5f: `eigenpal workflow push` keeps local Office templates inside the workflow project, including when a path uses `../` or a symlink. Files outside that directory need `--allow-external-templates`. Push validates the workflow and version before uploading, creates new template resources instead of moving shared `tmpl_…` pointers, and fully removes those unpublished uploads if publish does not succeed.
- 56f8c5f: When resolving a workflow by `wf_…` id, connection failures, auth errors, and server outages now surface their normal CLI messages instead of being misreported as "workflow not found."
- 56f8c5f: `eigenpal workflow templates` uploads, inspects, replaces, and deletes workspace DOCX/XLSX templates, and can smoke-fill a local file or a `tmpl_…` id with a JSON fixture. `workflow validate --online` checks live template metadata, and `workflow push` uploads source-controlled `template: ./file.xlsx` paths without writing environment-specific ids back into YAML.
- 56f8c5f: The workflow step catalog now includes `transform.json-to-xlsx`, so `eigenpal workflow step-type` and the bundled skill reference document how to write JSON rows to an Excel workbook.
- 56f8c5f: `eigenpal models list` shows the text, vision, and OCR models your current environment can use. `--json` is the scripting path. Online workflow validation now rejects selected models that are not configured for the tenant, without treating that as a live provider outage.
- 56f8c5f: CLI skill and step guidance now distinguish workspace `tmpl_...` templates from Git agent templates, document the Git-backed template authoring workflow, and cover DOCX and XLSX filling for YAML workflows. XLSX examples use `{placeholder}` / `{table:array.prop}` in the spreadsheet and `tmpl_...` IDs — not `{{placeholder}}` in the file and not file IDs.
- 56f8c5f: `eigenpal runs artifacts inspect` returns structured JSON for XLSX run outputs (sheet names, headers, typed rows) with safe size limits, and `eigenpal runs compare` now diffs spreadsheet artifacts by workbook content instead of ZIP bytes.

## 0.13.0

### Minor Changes

- aaf5a04: `eigenpal workflow versions` can now create, promote, and restore YAML workflow versions through the public API. Tag a candidate from a YAML file or an existing snapshot with an explicit semver, keep it off live traffic with `--no-activate`, then promote that exact version when it qualifies. Restoring still rolls a workflow back by copying a snapshot into a new current version — lists now show that untagged HEAD clearly instead of hiding it.

  `workflow versions list --limit` and `--offset` page that full public list locally. `--json` prints the sliced `{ data, total, limit, offset }` envelope (`total` is the unsliced count), not the raw server payload.

## 0.11.0

### Minor Changes

- ac3c115: The CLI now uses `api.eigenpal.com` as the default cloud API origin and automatically pre-uploads run files that exceed the multipart request limit. Self-hosted users can keep custom API origins and set `EIGENPAL_MULTIPART_MAX_BYTES` to their proxy limit, or `none` to keep all files on multipart.

## 0.10.45

### Patch Changes

- b44c2fb: The workflow authoring reference now covers explicit OCR and Vision AI parse modes, optional figure-caption models, and structured layout output.

## 0.10.26

### Patch Changes

- f72e9e8: The step catalog now documents grounded extraction as the default: extract steps ship per-field confidence and source spans under the `_grounding` output key unless `grounded: false` is set.

## 0.10.24

### Patch Changes

- 6d1913f: Agent example runs now report a real evaluator verdict in the CLI: `eigenpal run agents.<name> --example <name> --wait` waits for the verdict, prints the weighted score and pass/fail result, and `--fail-on-mismatch` exits non-zero when the run fails its evaluators, matching the existing workflow behavior. When no evaluators are configured, the CLI says so instead of silently reporting nothing.
- 6d1913f: `agents secrets` is now one command group with `list`, `set`, `unset`, `import`, and `export` subcommands (`agents secret` remains as an alias). The new `agents secrets list` shows the secret names and descriptions declared in the package without ever printing values. Previously `set` and `unset` lived under a separate singular command and `secrets list` failed with an argument error.
- 6d1913f: `agents sync` retries automatically with a short backoff when the server reports the Git source as temporarily unavailable, so the sync right after `agents release` succeeds without manual retries.
- 6d1913f: `agents dataset validate` now checks the same layout the server accepts on `agents dataset push`: example folders under `examples/`, file inputs referenced from `input.json` with `{ "$file": "input/..." }`, and `expected.json` optional. Previously the local validator demanded a different layout that push would then reject, so no dataset could satisfy both. Validation errors now point at the exact rule that failed, including a hint when example folders sit at the dataset root instead of under `examples/`. When the agent package carries an input schema, each example's full input object is validated against it (required fields, unknown keys, and value types, with `{ "$file": ... }` references accepted for file fields), so inputs that would fail at run start are caught locally. Failure-expected examples (`expected.json` with `$error`) are rejected for agent datasets, since agent runs are evaluated only when they complete.
- 6d1913f: `workflow experiment run --json` now includes the documented `batchId` field, so scripts piping into `jq '.batchId'` get the real experiment id instead of null. `workflow experiment status` now fails with a clear message when the batch has no executions (for example when a bad batch id is passed) instead of reporting a misleading "0/0 terminal" success.
- 6d1913f: `runs trace` now works for workflow runs as well as agent runs. Workflow runs return execution phase and step trace events; previously the command always returned HTTP 404 for workflow run ids.
- 6d1913f: `workflow pull` no longer reports "no published version yet" for workflows that have a current published version. The command now reads the version payload the server actually returns, so freshly pushed workflows pull cleanly.

## 0.10.20

### Minor Changes

- 28f2e84: The bundled workflow reference now documents durable retry policies, inheritance, supported step types, and retry safety limits.

## 0.10.19

### Minor Changes

- b84a877: Workflow YAML reference docs now describe `action.invoke-workflow` as the single composition primitive, including inline and child execution modes.

## 0.10.16

### Patch Changes

- b1f0bca: `eigenpal run <workflow> --example <name>` now actually grades the example
  instead of printing `PASS` whenever the run merely finished. It runs the
  workflow's current published version on the server's stored dataset example, so
  configured evaluators run automatically and the CLI surfaces the real weighted
  score and per-evaluator pass/fail. Workflows with no evaluators fall back to a
  structural diff of the output against the example's stored expected output. The
  summary reports two separate signals: execution health (`ok`/`errored`) and
  accuracy. Add `--fail-on-mismatch` to exit non-zero when a graded example fails.

  Because the run uses the server-side example, push your latest dataset and
  evaluators (`eigenpal workflow dataset push`, `eigenpal workflow evaluators
push`) before running `--example`.

## 0.10.9

### Patch Changes

- 69fe792: The workflow step catalog now lists the new document-separation and multi-way routing steps, plus the grounded-extraction options, so authoring and validating workflows from the CLI stays in step with what the platform supports.

## 0.10.8

### Patch Changes

- df3468e: `eigenpal workflow validate` now tells you when a workflow contains Invoke Workflow steps that local validation cannot fully check. Because those steps reference other workflows that live on the server, the command prints a short note pointing you to `validate --online` (or push) to verify the invoke targets, input types, and cycles. The skill guidance now shows the `--online` step in the validate-then-push flow as well.
- 1010d2e: The evaluator configuration reference now reflects the single workflow-level pass threshold. A per-evaluator `passThreshold` is documented as legacy — pass/fail is decided by the one workflow-level threshold — and that workflow-level threshold no longer shows a fixed default, since it is derived when omitted.

## 0.10.7

### Patch Changes

- 664bbed: `eigenpal --help` now groups `run`, `rerun`, and `runs` under a dedicated "Run" section instead of the catch-all "Other" bucket, so starting a run and reading its output is easy to find from the top-level help. The "Workflows" and "Agents" group descriptions were tightened to match.

## 0.10.5

### Minor Changes

- d3a8b79: Workflow dataset commands now handle nested file references in example inputs, so local dataset archives can round-trip file-backed examples through the CLI without flattening the input shape.

### Patch Changes

- 9343b8c: Add `eigenpal workflow schema <workflow>` to print a workflow's inferred output schema — the fields and files it returns, typed from its own steps — as JSON Schema, or as a TypeScript or Python type with `--format`.
- 9343b8c: `workflow validate` gains an `--online` flag that checks cross-workflow `action.invoke-workflow` references against the server (target existence, input type-match, missing/unknown input keys, undeclared output, and invoke cycles). Local validation can only check a workflow's own shape, so these reference errors previously surfaced only at push; run `eigenpal workflow validate --online` to catch them beforehand.

## 0.10.2

### Patch Changes

- ca9ae4f: Workflow inputs can declare an external file `source` (single-tenant on-prem). A `type: file` input with `source: <name>` (e.g. `documents-s3`) is provided as a plain string id at run time; the worker resolves it to a file artifact via the configured source before the workflow executes.

## 0.9.0

### Minor Changes

- c35d5d4: Clean up the public runs and evaluation API surface: move workflow eval operations onto automations, expose run scores/artifacts through the unified runs API, and update CLI/SDK helpers to use the canonical routes.

  Breaking: `runs.evalResults` and `GET /api/v1/runs/{id}/eval-results` are replaced by `runs.scores` and `GET /api/v1/runs/{id}/scores`.

### Patch Changes

- c35d5d4: Clarify `--max-wait` help text so timeout exit behavior reads naturally.

## 0.8.0

### Minor Changes

- d620a00: Expose the clean public automation API around automations, runs, files/artifacts, datasets, evaluators, experiments, evaluation results, and run promotion. This intentionally breaks the pre-v1 SDK/CLI surface that exposed workflow- and agent-specific top-level resources outside the explicit legacy compatibility routes.

  > [!WARNING]
  > **Breaking change (pre-v1).** The workflow- and agent-specific top-level
  > resources have been removed in favor of a single automation-centric surface.
  > These packages are still 0.x, so this breaking redesign ships as a `minor`
  > bump. Update your integration before upgrading.

  #### Removed
  - Top-level workflow resources, e.g. `client.workflows.*`, including
    `client.workflows.executions.runAndWait(...)` and the rest of the
    `client.workflows.executions.*` tree.
  - Top-level agent resources, e.g. `client.agents.*` (runs, reviews, traces,
    files, expected artifacts).
  - Top-level source/git resources, e.g. `client.sources.*`.

  #### New equivalents
  - **Start a run:** use `client.run('workflows.<slug>', input, options)` (and
    `client.run('agents.<slug>', ...)`). In the TypeScript SDK, `run-and-wait`
    is `client.run(target, input, { waitForCompletion })`; in the Python SDK use
    `client.run_and_wait(target, input=...)`.
  - **Browse automations** (workflows + agents): `client.automations.list()`,
    `client.automations.get(id)`, `client.automations.versions(id)`,
    `client.automations.triggers(id)`, plus
    `client.automations.dataset|examples|evaluators|experiments.*`.
  - **Inspect & control runs:** `client.runs.list()`, `client.runs.get(id)`,
    `client.runs.cancel(id)`, `client.runs.rerun(id)`, `client.runs.promote(id)`,
    `client.runs.usage(id)`, `client.runs.steps(id)`, `client.runs.events(id)`,
    and `client.runs.artifacts|eval_results|reviews|trace.*`.
  - **Manage reusable files:** `client.files.upload(...)`, `client.files.get(id)`,
    `client.files.download(id)`, `client.files.delete(id)`.

  #### Migration
  - `client.workflows.executions.runAndWait('<slug>', input)` →
    `client.run('workflows.<slug>', input, { waitForCompletion })` (TS) /
    `client.run_and_wait('workflows.<slug>', input=...)` (Python).
  - `client.workflows.executions.create('<slug>', input)` →
    `client.run('workflows.<slug>', input)`.
  - `client.agents.runs.create('<slug>', input)` →
    `client.run('agents.<slug>', input)`.
  - `client.workflows.get('<slug>')` / `client.agents.get('<slug>')` →
    `client.automations.get('workflows.<slug>')` /
    `client.automations.get('agents.<slug>')`.
  - Listing/inspecting executions previously under
    `client.workflows.executions.*` / `client.agents.runs.*` →
    `client.runs.*` (e.g. `client.runs.list()`, `client.runs.get(id)`).
  - `eigenpal runs promote` now accepts only `--name` (optional). Use
    `eigenpal runs reviews update` to set corrected JSON before promoting.
    Review and corrected-file commands work for both workflow and agent runs.

  #### DX fixes
  - `client.runs.*` read methods are now typed against the generated OpenAPI
    models; use `isRunFinished()` to narrow `run()` / `rerun()` responses before
    accessing `output`.
  - `eigenpal agents dataset push --file` accepts a `.zip` archive (matching
    `pull` output) as well as a directory.

### Patch Changes

- e2e88d7: Drop the deprecated `git` passthrough and the `completion` helper from the generated CLI reference docs and bundled skill reference. Both commands remain fully functional and discoverable via `--help`.
- e67f2f3: Fix staging QA CLI gaps: resolve profiles by tenant display name (e.g. `EIGENPAL_PROFILE="Timur's org"`) and cap workflow experiment example pagination at the API `limit=100` maximum.

## 0.7.0

### Minor Changes

- 963fd6c: Unify run detail on `GET /api/v1/runs/{id}`: return the canonical Run object directly (no `{ run: ... }` envelope) and merge expanded fields in-place via documented `expand` tokens. Remove the session-only `expand=internal` dashboard escape hatch; SDKs and CLI now use explicit expand lists.

### Patch Changes

- 963fd6c: Update runs commands for the grouped run API shape and four expand tokens.

## 0.6.16

### Patch Changes

- 75dd64c: Internal refactor: move the skill tool registry into its own module so other tooling can import it. No change to any command, flag, argument, or output.

## 0.6.15

### Minor Changes

- ca87265: Unify workflow and agent run starts behind the canonical `/api/v1/run/{target}` endpoint, root `eigenpal run` / `eigenpal rerun` commands, and root SDK `client.run()` / `client.rerun()` methods.

  The old nested CLI commands and SDK resource methods for starting workflow or agent runs have been removed.

### Patch Changes

- 5ea0bb5: `workflow dataset pull` gains `--example-id <id>` (repeatable) to export a single example or a selected subset of a dataset, instead of always pulling the whole dataset. The subset ZIP uses the same archive layout as a full pull, so it re-imports into any dataset via `dataset push --mode append`. Requesting an example id that does not exist for the workflow exits non-zero.

## 0.6.10

### Patch Changes

- 99ca1b4: Unify agent and workflow run commands and SDK helpers on the shared `/api/v1/runs` API, including the public `client.runs` facade and regenerated SDK reference docs.

## 0.6.6

### Patch Changes

- 245f347: Clean up the agent CLI surface by removing obsolete compatibility commands, moving reruns to `agents rerun`, and replacing run pulls with canonical artifact fetching.
- 5ab00ee: Tighten permissions on `~/.config/eigenpal/credentials.json` and its parent directory to owner-only (0600 / 0700). Previously the file was written 0600 but the parent directory inherited the user's umask (typically 0755), allowing other local users to list the directory and stat the file. The CLI now also re-tightens permissions on every write, so installs created with older versions are corrected on the next `auth login` / `auth use`.

## 0.6.4

### Patch Changes

- c3486a5: Fix agent git cutover QA findings: dashboard runs now navigate to the created run, inbound email aliases preserve mixed-case organization qualifiers, sandbox source materializes under `/workspace/agent`, run artifact downloads use direct paths like `/files/eigenpal.lock`, wait-for-completion responses include source provenance, and CLI wait/watch commands exit nonzero for failed or cancelled runs.

## 0.6.2

### Patch Changes

- d2202b6: List all agent runs for unqualified targets, and reserve source-ref filtering for explicit `@ref` targets.

## 0.6.0

### Minor Changes

- 2aeeaf2: Add native source `git save` and branch-aware `git release` flows for Git-backed builder workspaces.

### Patch Changes

- 2aeeaf2: Complete the agent Git cutover with pluralized agent CLI commands, source-ref run support, lockfile metadata, and regenerated SDK/docs surfaces.
- 2aeeaf2: Expose Git-backed agent source refs and public source automation APIs consistently across CLI docs and SDK facades.

## 0.5.12

### Minor Changes

- d3b0768: Add `control.fail` and `ai.classify` step types, plus the `expected/error.json` dataset assertion format.
  - `control.fail` terminates a workflow with a typed status code + message envelope. Optional `condition` template gates the fail. Compose with `ai.classify` to reject documents that match an undesired label.
  - `ai.classify` runs single-label closed-set classification through the existing extract LLM pipeline. Output is `{ label, confidence, reason }`, where `label` is constrained to the configured names.
  - `examples/<name>/expected/error.json` (mutually exclusive with `output.json`) lets eval examples assert that a workflow should fail with a specific `{ code, messageContains, step }`. The exact-diff evaluator scores 1 on match, 0 otherwise.
  - `eigenpal workflow validate` now catches `expected/error.json` shape issues and per-step config violations (e.g. `ai.classify` with fewer than two labels) at push time instead of deferring to runtime.

  Skill reference docs (`step-types.md`, `dataset-format.md`, `evaluators.md`, `workflow-yaml.md`) updated.

### Patch Changes

- 99cad97: Skill reference (auto-generated from `WorkflowDefinitionSchema`) now documents the new `values` row for enum inputs, alongside the existing `items` row used by array inputs. Output-only doc refresh — no CLI behavior change.
- d70f697: Document the `control.parallel`, `control.parallel_map`, `control.foreach`, `control.if`, and `control.block` step types in the bundled skill reference. The auto-generated catalog cannot render nested step shapes, so the YAML form, output access paths (e.g. `steps.<parallel>.output.<branch>.<inner>.<field>`), and scoping rules now live as hand-written prose. Also documents the multi-step iteration hazard: only the LAST inner step's output is keyed into each `items[i]` for `parallel_map` / `foreach` — end the body with a `transform.script` if you need to preserve intermediate fields.
- ed2cde6: Fix `eigenpal workflow pull` writing a 0-byte file. The v1 single-workflow endpoint now returns the current YAML at the top level (`yamlContent`) via a new `WorkflowDetail` response shape, and the CLI throws a clear error instead of silently writing empty output when no version has been published. Also fixes adjacent regressions caused by the same picker: `workflow list` now shows the workflow name and version columns (previously always `-`), `workflow push --bump` reads the server's current version correctly, the "did you mean?" suggestion on a slug typo lists candidates again, and `workflow execution list` shows a duration column computed from the run start/end timestamps.

## 0.5.11

### Patch Changes

- 2958f4d: Fix Git-backed source smoke-test polish: hidden `git show` and `git sync` now accept bare agent slugs, and workflow scaffolds use the current `triggerMethods` YAML shape.

## 0.5.10

### Patch Changes

- aee7e0c: Add hidden Git source commands for editing trigger policy and encrypted secrets.

## 0.5.9

### Major Changes

- fadb59b: CLI command tree reorganized around the data model. Top-level surface is now
  `workflow`, `agent` (reserved), and `skill`; everything that operates on a
  workflow lives under `workflow`, grouped by sub-entity.

  Renames (clean break — no aliases):
  - `eigenpal exec <slug>` → `eigenpal workflow execution run <slug>`
  - `eigenpal clear` → `eigenpal workflow clear`
  - `eigenpal install-skill` → `eigenpal skill` (same interactive multiselect UX)
  - `eigenpal execution {get,list,watch,compare}` → `eigenpal workflow execution {…}`
  - `eigenpal workflow set-definition` → `eigenpal workflow push`
  - `eigenpal workflow get-definition` → `eigenpal workflow pull`
  - `eigenpal workflow set-evaluators` / `get-evaluators` → `workflow evaluators {push,pull}`
  - `eigenpal workflow set-dataset` / `get-dataset` / `list-examples` → `workflow dataset {push,pull,list}`
  - `eigenpal workflow run-experiment` / `get-experiment-status` / `get-experiment-results` /
    `get-eval-results` / `list-executions` → `workflow experiment {run,status,results,eval-results,list}`
  - `eigenpal workflow list-versions` / `restore-version` → `workflow version {list,restore}`
  - `eigenpal workflow list-step-types` / `get-step-type` → `workflow step-type {list,get}`
  - `eigenpal workflow get-execution` → `workflow execution get`
  - `eigenpal workflow get-active-tenant` → `workflow active-tenant`

  Removed:
  - `eigenpal generate-meta` — deleted. The IDs it generated were never read by
    any other CLI command; the server re-mints IDs on every push.

  Added:
  - `eigenpal agent` — reserved placeholder namespace. Prints a "Coming soon"
    message; agentic-process operations will land here in a future release.

### Minor Changes

- c15ce88: Add the `eigenpal agent` command tree for managing agents, triggers, datasets, executions, experiments, and sessions from the terminal.
- c82a215: `eigenpal auth login` now shows an interactive server picker when no `--base-url` flag or `EIGENPAL_BASE_URL` env is set:
  - **Cloud** (`https://studio.eigenpal.com`) is the default highlighted option.
  - Any on-prem URLs already in your credentials file are surfaced as separate options labelled with the profile names that use them — re-login against an existing on-prem deployment without retyping the URL.
  - **Custom URL…** prompts for a URL with strict validation.

  URL handling is now bulletproof in all three input paths (flag, env, picker):
  - Trims leading/trailing whitespace, strips trailing slashes.
  - Auto-prepends `https://` when you paste a bare hostname (e.g. `eigenpal.example.com` → `https://eigenpal.example.com`).
  - Rejects non-http(s) schemes (`file://`, `ws://`, etc.) with a clear error.
  - Rejects URLs with paths, query strings, or hash fragments — baseUrl is an origin, not a route.
  - Warns when authenticating over `http://` against a non-loopback host (credentials sent unencrypted).

  Behavior with `--base-url` or `EIGENPAL_BASE_URL` set is unchanged — explicit overrides skip the picker, and an active profile's stored baseUrl is still inherited by all non-login commands.

- c330c2a: CLI: bug fixes + new tooling.
  - `success()` / `info()` / `dim()` now write to stderr, not stdout. `cmd | jq` no longer mixes status lines with JSON output. (`error()` and `warn()` already correctly used stderr.)
  - `workflow execution watch <bad-id>` no longer treats 404 as a transient network blip; the loop exits immediately so the caller sees the structured `Execution not found` error and a non-zero exit instead of polling for 30 minutes.
  - `eigenpal status` exits non-zero when authentication fails, so scripts can `eigenpal status && deploy`.
  - New `eigenpal completion <bash|zsh|fish>` command — emits a shell-completion script for the live command tree. Install via `eigenpal completion bash > /usr/local/etc/bash_completion.d/eigenpal` (or your shell's equivalent).
  - New global `--quiet` / `-q` flag — suppresses `success()` / `info()` / `dim()` lines while keeping `error()` and `warn()` (and JSON output) intact.
  - New `addJsonFlagMutation()` helper alongside `addJsonFlag()`. Mutating commands that do not have a curated table view now use it so `--verbose` no longer appears in `--help` where it is a no-op. (Wire-up in mutating handlers happens in a follow-up commit on this branch.)

- b2c4308: CLI: per-example dataset CRUD.

  Three new subcommands under `workflow dataset` mean you no longer have to re-zip and re-push the whole folder when you only want to flip one row:
  - `workflow dataset create-example <wfId> --name <n> [--input-json | --input-file] [--expected-json | --expected-file] [--annotation]` — add one example.
  - `workflow dataset update-example <wfId> <exampleId> [--name] [--input-*] [--expected-*] [--annotation] [--row-order]` — partial PATCH; flags you omit are left alone, `--annotation ""` clears.
  - `workflow dataset delete-example <wfId> <exampleId> [--yes]` — `--yes` required for non-TTY shells.

  `--input-file` / `--expected-file` accept a path or `-` for stdin. Inline `--*-json` and the `-file` variant are mutually exclusive.

  Server: the `POST /api/workflows/:id/eval-examples` create schema now accepts the `name` and `annotation` fields the dashboard already exposed via the dashboard's PATCH path. No new endpoints — the v1 mirrors at `/api/v1/eval-examples/[id]` and `/api/v1/workflows/[id]/eval-examples` were already in place.

  Skill recipes restored: `SKILL.md` and `reference/dataset-format.md` document the three flows (capture corrected output as new GT, add one example, delete one bad row).

- d41ee8b: CLI: drop the `--wait` flag from `workflow execution run`. The local-folder runner already waits for every example to reach a terminal state, so the flag was a documented no-op kept "for symmetry with `experiment run --wait`." That symmetry is not worth a dead flag in the user-facing help screen — `experiment run --wait` is meaningful (it polls batch status), `execution run --wait` never was.

  Behavior is unchanged. Scripts that passed `--wait` will now see an unknown-option error from Commander; remove the flag.

- d41ee8b: CLI: drop `--jq` and `--output-path` from `workflow execution get`. Pipe `--json` through real `jq` instead.

  Rationale: our `--jq` was dotted-path only (`drillJsonPath`), not real jq syntax. Calling it `--jq` was misleading — `gh --jq '.foo[] | select(.bar)'` works; ours never could. Real `jq` is universally installed on dev machines and supports the full filter language.

  Migration:

  | Before                                                                          | After                                                                               |
  | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
  | `eigenpal workflow execution get exec_… --jq 'output.data'`                     | `eigenpal workflow execution get exec_… --json \| jq '.output.data'`                |
  | `eigenpal workflow execution get exec_… --output-path 'stepExecutions.0.error'` | `eigenpal workflow execution get exec_… --json \| jq -r '.stepExecutions[0].error'` |

  Updated SKILL.md and reference docs to use the canonical `--json | jq` pattern.

- c330c2a: CLI: small DX bundle + 5 audit follow-up fixes.
  - `eigenpal status` (and every other CLI call) now detects HTML-on-the-wire and throws a structured `HtmlResponseError` ("API not reachable at <url> — got HTML response (likely wrong base URL or API not running)") instead of dumping the 100 KB Next.js 404 body.
  - `workflow push --bump <patch|minor|major>` reads the server's current version and computes the next semver, splicing it into the YAML before sending. Pair with `--workflow-id`. Conflicts with a top-level `version:` in the YAML are rejected.
  - `workflow push --set-version <X.Y.Z>` for explicit overrides. (Named `--set-version` to avoid the global `-v, --version` flag.)
  - `workflow evaluator-type {list, get}` — parallel namespace to `step-type` for evaluator schemas (`exact-diff`, `llm-judge`, `custom-script`). Returns JSON Schema instead of 404.
  - `eigenpal init [name]` now works with no name — scaffolds into the current directory using the cwd basename as the workflow slug. Pair with `eigenpal workflow execution run <slug>` in the same dir; `execution run` discovers both flat (`./workflow.yaml` + `./dataset/examples/<name>/`) and nested (`./eigenpal/workflows/<slug>/...`) layouts.
  - `format-error` now appends `Run \`eigenpal auth login\` or set EIGENPAL_API_KEY.`to every 401, and includes the URL we tried +`EIGENPAL_BASE_URL`/`--base-url` hint on connection failures.
  - `execution get --jq <jsonpath>` is the new canonical name for what was `--output-path`. `--output-path` keeps working as a hidden alias; help text shows `--jq` only (matches `gh --jq` / `kubectl --jsonpath`).
  - `workflow push` without `--file` in TTY now prompts for the path; non-TTY (CI) still errors with the existing "Missing --file" message.
  - `transform.script` reference docs include a callout about TDZ on shadowed input names (`const located = located || []` triggers `ReferenceError`).
  - Dropped the half-promise comment in `addJsonFlag` about future `--fields` projection — the canonical answer is `jq` on the raw payload.

- c330c2a: CLI: execution + auth polish.
  - **`workflow execution run`** gains `--wait` and `--json`. The local-folder
    runner already polled every example to terminal, so `--wait` is currently a
    no-op accepted for symmetry with `experiment run --wait`. `--json` emits a
    single `{ workflowSlug, passed, failed, total }` summary on stdout (human
    progress lines + the "Results:" footer still go to stderr). Exits 1 when any
    example fails, same as before.
  - **`workflow execution watch`**: rename `--max-minutes <n>` → `--max-wait
<seconds>` (default 1800 = 30 min). Matches the units used by
    `experiment status --watch --max-wait`. Detach behavior unchanged: still
    exits 2 on timeout so callers distinguish "still running" from "completed".
  - **`workflow execution run`** + **`auth login`** now ship inline `Examples:`
    blocks via `addHelpText('after')`. Mirrors `gh repo create --help` style.

- d41ee8b: CLI: `workflow execution cancel <executionId>` — request cancellation of a
  running, queued, or just-created execution.

  Idempotent against the `POST /api/v1/executions/:executionId/cancel`
  endpoint. created/pending transitions straight to `cancelled`;
  running/waiting stamps `cancellationRequestedAt` for the worker to observe;
  already-terminal (completed / failed / cancelled) is a no-op exit-0 with an
  info line.

  Single-row destructive op — TTY proceeds silently (matches `gh run cancel`),
  non-TTY shells (CI, pipes) require `--yes`. Pass `--json` to print the raw
  server payload for scripting; 404 → error line + exit 1.

- d41ee8b: CLI: `workflow experiment compare <batchIdA> <batchIdB>`.

  Side-by-side eval-score diff between two experiment batches — no more exporting both result sets to a spreadsheet to spot regressions.

  ```
  eigenpal workflow experiment compare evb_old evb_new --workflow-id wf_abc
  ```

  One row per `(example, evaluator)` pair shared by both batches with `A`, `B`, and `Δ` columns. Regressions (Δ below threshold) are flagged with ⚠ and tinted; improvements show in green. Footer aggregates `regressions / improvements / mean Δ / examples shared / only-in-{A,B}` so you can tell at a glance whether the new batch is a net win.
  - `--sort delta-asc | delta-desc | name` — default is `|Δ|` descending so the biggest movers (in either direction) surface at the top.
  - `--regression-threshold <n>` — default `0.05`. Tighten to `0.10` if your evaluators are noisy.
  - `--json` — emits the full diff structure (`{ batchA, batchB, rows, summary }`) for piping into `jq`.
  - `--workflow-id <id>` — required; eval-results is workflow-scoped.

  Non-overlapping examples are listed in dedicated `only in A` / `only in B` blocks before the table so |Δ| sort stays meaningful.

- 9dc84b9: CLI: agent-friendly experiment polling, watching, and comparison.

  Four small additions so agents (and humans writing monitoring scripts) do not have to roll their own bash pollers, JSON parsers, or aggregators on top of `experiment status`.
  - **`experiment status --json` now includes a top-level `summary` rollup** — `{ total, terminal, complete, completedCount, failedCount, cancelledCount, rejectedCount, runningCount, pendingCount }`. Polling scripts can read `.summary.complete` / `.summary.failedCount` directly instead of folding `executions[].status` themselves. `executions[]` stays as-is for backwards compat.
  - **`experiment status --short`** — single-line, awk-friendly stdout summary (e.g. `6/6 done failed=0 cancelled=0 rejected=0`). Mutually exclusive with `--watch`. Drops the failure detail block + closing tip so monitoring loops stay clean.
  - **New `experiment watch <workflow-id> <batchId>`** — polls until terminal, then auto-pulls eval results to `./results-<batchId>.<format>` in one command. Replaces the old "monitor + status + pull + score" recipe. Flags: `--interval`, `--max-wait`, `--format csv|json`, `--pull-on-complete <path>` to override destination, `--no-pull` to opt out. Exit codes match `experiment status --watch` (0 clean, 1 any failure, 2 deadline).
  - **`experiment compare` adds a per-evaluator aggregate** — a "Per-evaluator deltas" table renders above the existing per-row table with rows, mean Δ, regressions, and improvements per evaluator (sorted by |meanΔ| desc). `--json` exposes it at `summary.byEvaluator[]`.

  Updated SKILL.md so the canonical "run an experiment + collect results" recipe uses `experiment watch` and adds a "monitoring scripts" section that calls out `--short` and `summary.complete`.

- 3da0612: CLI: pretty default rendering for `list`, `get`, and mutating commands; `--json` toggle for piping.
  - `workflow definition/dataset/experiment/version/step-type list` and `workflow execution list` render aligned ASCII tables. `--json` restores the legacy raw payload.
  - `workflow execution get` (no other flags) prints the vertical step list via `renderFrame` instead of dumping 1000+ lines of JSON. `--json` for the full payload; `--output-path` / `--step` / `--include` continue to print filtered JSON.
  - `workflow experiment status` (without `--watch`) prints a one-line summary plus the per-example failure block. `--json` for raw payload.
  - `workflow definition push`, `workflow evaluators push`, `workflow experiment run`, and `workflow version restore` print one-line `success(...)` summaries instead of dumping the response. `--json` recovers legacy output.

  No breaking changes: every legacy JSON shape is still available behind `--json`. Status hints route to stderr so `<command> | jq` keeps working.

- d41ee8b: **Breaking:** `workflow step exec` is now generic over step type. The two
  hardcoded subcommands (`workflow step exec transform.script` and
  `workflow step exec ai.extract`) become `workflow step exec <type>` with a
  unified flag set, mirroring the kubectl-style noun/verb pattern.
  - `<type>` accepts ANY step type registered in `STEP_SCHEMAS` (`@eigenpal/types`).
    Unknown types exit 2 with a message pointing to `workflow step-type list`;
    registered-but-unsupported types (everything except `transform.script` and
    `ai.extract` today) exit 2 with a "not yet supported locally" message instead
    of the previous "command not found" Commander error.
  - Flag set:
    - `--config-json <json>` — full step config as a JSON literal.
    - `--config-file <path|->` — full step config from JSON file or stdin.
    - `--inputs k=v` — repeatable; `v` may be `@path-to-file` (auto-JSON-parsed
      when applicable) or a literal string. For `transform.script` these merge
      into the config `inputs` map (flag wins); for `ai.extract` `input=…`
      supplies the document text.
    - `--output-schema <path>` — defaults to the step type's built-in
      `outputSchema` from `STEP_SCHEMAS` when omitted.
  - The previous per-type flags (`--code`, `--inputs-json`, `--input`,
    `--prompt`, `--schema`, `--provider`, `--model`, `--base-url`) are gone —
    pass them inside `--config-json`/`--config-file` instead. `--timeout-ms`
    and `--memory-mb` survive as `transform.script`-specific resource overrides.
  - Errors thrown by the handler now route through the same structured-envelope
    rendering used elsewhere in `workflow/*` commands (aligned `field` column +
    `hint` line for `{ issues, hint }` payloads), with a graceful fallback to
    `formatCliError` for plain errors. Schema violations and unknown-type errors
    keep their dedicated exit codes (2).

- c330c2a: CLI: workflow surface restructure — DX polish for the `workflow` namespace.

  Breaking-but-deliberate changes that mirror `gh` / `vercel` conventions:
  - **`dataset {create,update,delete}-example` → `dataset example {create,update,delete}`.** Verbs now live UNDER the `example` noun (matches `gh issue create`, `vercel project add`). No aliases — old form is removed.
  - **New `dataset example get <wfId> <exampleId>`** — single-row read with pretty `Inputs / Expected / Metadata` sections and `--json` for the full payload (`triggerInput`, `expectedOutput`, `annotation`, `rowOrder`, timestamps). Closes the gap between `dataset list` (table subset) and the previous "edit-blind" CRUD verbs.
  - **`dataset push --mode` defaults to `append`.** Was previously a required flag. Destructive `replace` keeps its `--yes` requirement for non-TTY plus typed-slug TTY confirmation.
  - **`experiment run`**: `--poll-interval-s` renamed to `--interval` (seconds), matching `experiment status --watch`'s flag. `--wait` no longer exits 1 when `passRate` is undefined (workflow with no graded examples). Now: graded + non-1.0 → exit 1; ungraded → exit 0.
  - **Mutating commands stop advertising `--verbose`.** `workflow push`, `evaluators push`, `dataset push`, `experiment run`, `versions restore`, and the new `dataset example {create,update,delete,get}` use `addJsonFlagMutation` (only `--json`). `--verbose` was a no-op on these — removing it from `--help` to stop lying.
  - **Command descriptions shortened.** First sentence stays as the description; rich behavioral notes (return types, NOTE warnings) move to `addHelpText('after')` blocks. Examples added to `workflow push`, `dataset push`, `experiment run`, and `dataset example create`.

  Skill (`SKILL.md` + `reference/dataset-format.md`) updated to use the new
  `dataset example {create,update,delete,get}` shape; recipes mention
  `example get` for single-row inspection.

- d41ee8b: CLI: `workflow step exec transform.script` and `workflow step exec ai.extract` for local single-step iteration.

  Two new commands under a fresh `workflow step exec` namespace let you run one step locally — no server, no queue, no worker — so the script/prompt edit loop is sub-second instead of sub-minute:
  - `workflow step exec transform.script --code <path|-> [--inputs k=v...] [--inputs-json <path|->] [--output-schema <path>] [--timeout-ms 5000] [--memory-mb 10]` — runs JS in QuickJS with the same TDZ + strict-mode + deep-frozen-input semantics the worker uses, so a script that crashes locally crashes the same way in production.
  - `workflow step exec ai.extract --input <path|-> --prompt <path|-> [--schema <path>] [--provider openai] [--model gpt-4o-mini] [--base-url <url>]` — one LLM call, structured output when `--schema` is provided, raw assistant text when omitted. Reads provider/model from `WORKER_LLM_*` env vars (or `OPENAI_API_KEY` for the openai default).

  Both commands write the step output as JSON to stdout. Schema validation failures exit 2 with `{ code: 'output_schema_violation', issues: [{ field, message }] }` on stderr — agent-readable so the iteration loop is autonomous.

  `@` path syntax (`--code @file.js`, `--inputs items=@arr.json`) matches `curl -d @file` / `gh --body-file -`. Bare paths and `-` (stdin) work too.

- 4137eb8: custom-script evaluator: the YAML now carries the entire
  `function scoreScript(expected, actual) { ... }` declaration in a single
  `function` field. Previous formats (`code`, then `body`) wrapped the
  text implicitly; the new shape stores the function declaration verbatim
  so the YAML matches the dashboard editor 1-for-1.

  `workflow validate` and `workflow evaluators validate` flag YAML where
  the function fails to parse, the signature does not match
  `function scoreScript(expected, actual)` exactly, or the body contains
  neither `return` nor `throw` — same checks the dashboard runs at form
  save. The function must return a number in [0, 1]; throws are caught
  and scored as 0.

  Existing evaluator YAML must be ported by hand: rename `body` (or
  `code`) to `function`, and add the `function scoreScript(expected,
actual) {... }` declaration around your statements. Parameter order is
  load-bearing — swapping `expected` and `actual` would silently invert
  every score.

- 3da0612: All list commands now support `--limit` / `--offset` pagination consistently.
  - CLI: `workflow execution list`, `workflow version list`, and `workflow step-type list` previously had no `--offset` (or no pagination at all). All six list commands now accept `--limit`/`--offset` with defaults of 50/0.
  - Server: `GET /api/workflows/:id/versions` now reads `?limit=` and `?offset=` query params (defaults 50/0; max limit 100). The `listVersions` repo method gained an optional `{ limit, offset }` argument.
  - `step-type list` paginates locally over the static catalog so the UX is uniform; `total` reflects the full filtered set so callers can see how many rows are hidden by the page window.

- 3da0612: API: list endpoints now consistently return `{ data, total }`.
  - `GET /api/workflows/:id/experiments` previously returned `{ experiments }` — now returns `{ data, total }`.
  - `GET /api/workflows/:id/versions` previously returned a bare array — now returns `{ data, total }`.

  This is a breaking change for direct API consumers. The CLI, frontend, and `listWorkflowVersions` contract are all updated. CLI's `renderListResult` helper is simpler (single envelope, no per-endpoint `dataKey` workaround).

- d41ee8b: Add workflow-agnostic eval-results export endpoint
  (`GET /api/v1/eval-results/export?batchId=...&format=csv|json`) that
  resolves the owning workflow from the batch id server-side. The CLI's
  `workflow experiment compare batchA batchB` no longer requires
  `--workflow-id` — the flag is dropped (breaking change) and both batches
  are resolved through the new endpoint instead. The legacy workflow-scoped
  route stays in place for back-compat.

  Document the CLI exit-code contract (0 = success, 1 = runtime error,
  2 = misuse / recoverable failure) in `packages/cli/CLAUDE.md`.

- 4b1f81c: `transform.script` now accepts a full function declaration via
  `with.function:`, mirroring the custom-script evaluator. Parameter
  names and order must equal `Object.keys(inputs)`:

  ```yaml
  - type: transform.script
    with:
      inputs:
        items: '{{ steps.x.output }}'
        taxRate: '{{ input.rate }}'
      function: |
        function script(items, taxRate) {
          return items.length * taxRate;
        }
  ```

  Authoring is now Monaco-backed in the dashboard, with input keys
  surfaced as typed declarations so `items.` autocompletes against the
  upstream step's output schema.

  The legacy `with.code:` shape (a bare statement body, with input keys
  leaking in as globals) still loads — the worker auto-wraps it via
  `wrapBodyAsScriptFunction` at handler entry, and the dashboard
  migrates `code:` to `function:` on the next save. New workflows
  should use `function:`. The schema rejects:
  - function names other than `script`
  - parameter lists that do not match `Object.keys(inputs)` in order
  - `async` / `import()` / `require()` (sandbox-incompatible)
  - bodies with no `return` or `throw`

- 3da0612: CLI: cleaner workflow command tree + matching `--json` shape.

  **Tree restructure** — the `workflow definition` namespace is gone. Its three verbs are core operations on the workflow itself, so they move up one level:

  | Before                         | After                                    |
  | ------------------------------ | ---------------------------------------- |
  | `workflow definition list`     | `workflow list`                          |
  | `workflow definition push`     | `workflow push`                          |
  | `workflow definition pull`     | `workflow pull`                          |
  | `workflow definition validate` | dropped (use `workflow validate [path]`) |
  | `workflow version list`        | `workflow versions list` (plural)        |
  | `workflow version restore`     | `workflow versions restore`              |

  `evaluators`, `dataset`, `experiment`, `execution`, and `step-type` keep their nested structure.

  **`--json` returns the table's columns, not the server envelope.** Previously `--json` dumped `{ data: [{...full server rows}], total }`. Now it emits an array containing exactly the fields the table renders (e.g. `[{id, name, version, updatedAt}]` for `workflow list`). `total` still goes to stderr in both modes.

  **`--verbose`** opts into full rows: `--json --verbose` emits the full server rows for the rare cases you need fields the table does not surface.

  `workflow list --json | jq '.[0].id'` — the natural shape for piping.

### Patch Changes

- 5909b21: Add execution-scoped agent feedback filters and expected artifact management to the API, CLI, and SDKs.
- c15ce88: Rename agent API calls to `/v1/agents` and scope execution helpers under their owning workflow or agent.
- 71361fd: `auth login`: simplified flow. Removed the dead localhost-callback server (the
  dashboard never POSTed to it — every login fell through to copy-paste anyway).
  The browser now opens to `/developers/api-keys?from=cli` with a clearer prompt
  ("Create a new key, copy it, paste below"), and the API key prompt **hides
  input** as you type or paste — same as `gh auth login`, `stripe login`, etc.
- d41ee8b: CLI: two cleanups for the audit follow-ups.
  - **`init agent` and bare `agent` now exit 2** instead of 0 when invoked. Both subcommands are reserved-but-unimplemented placeholders, and exiting 0 made it possible for a CI script that misrouted into one of them to silently no-op. POSIX exit 2 ("command exists but is not usable as invoked") makes the misroute fail loudly. The human-readable "coming soon" stderr message is unchanged.
  - **New `--no-color` global flag.** Disables ANSI colors in all output, matching the convention shared by `gh`, `kubectl`, `npm`, and `terraform`. Equivalent to setting `NO_COLOR=1` in the environment, but takes effect for the current invocation only. Implemented as a lazy picocolors wrapper so the flip propagates to every helper in `lib/ui.ts` (and every downstream caller of `pc`) regardless of when in the command lifecycle the flag is parsed.

- 809f3d4: `auth list`: the org name is now the primary label (bold, immediately after
  the marker), the profile slug is dimmed beside it (still the value you feed
  to `auth use <name>` or `EIGENPAL_PROFILE=<name>`), and the base URL trails
  on the right. The redundant `(tenantId)` column was dropped — the profile
  slug already disambiguates. `auth use` (interactive picker) now prints the
  non-interactive form on success so you learn the slug you picked.
- 49a8f94: Fixed a stray `undefined` in the `eigenpal auth login` outro. The success message used `dim(...)` (a stderr printer that returns `void`) inside a template literal where `ui.dim(...)` (the inline string formatter) was meant. The dim "Saved profile X — switch with" hint now renders correctly instead of literal `undefined`.
- 16c6e83: Updated `@eigenpal/cli` author from `Eigenpal <hello@eigenpal.com>` to `Jedr Blaszyk <jedr@eigenpal.com>`. Surfaces on the npm package page and in `npm view @eigenpal/cli`.
- b1d2d77: CLI: default `baseUrl` is now `https://studio.eigenpal.com` instead of `http://localhost:3000`.

  Affects only the fallback when nothing else is set — the priority chain is `--base-url > EIGENPAL_BASE_URL > active profile > default`. Users who ran `eigenpal auth login` against any environment already have a `baseUrl` in their profile and are unaffected. CI scripts that set `EIGENPAL_API_KEY` but relied on the implicit `localhost:3000` will now hit production; set `EIGENPAL_BASE_URL=http://localhost:3000` if you want the old behavior.

  Aligns with the gh / vercel / kubectl convention of falling back to the public service rather than localhost.

  Also scrubs internal references from CLI source ahead of open-sourcing — generic placeholder names in docstrings and test fixtures, internal-tracker IDs stripped from comments, and one user-facing error message updated to point at the public issue tracker.

- 75caaec: `eigenpal workflow push` and `eigenpal workflow validate` now surface non-fatal **schema-quality warnings** when an output schema is loose enough to hurt downstream typing: categorical fields like `category`/`status`/`kind` declared as plain strings (no `enum`), `transform.script` functions returning `any`/`unknown`, untyped objects (`type: object` with no `properties`), and untyped arrays (`type: array` with no `items`). Warnings print to stderr and never block the push.

  Updated the bundled CLI skill (`workflow-yaml.md`) with a "Be specific with types" section teaching `enum` fields, per-value meanings inline in `description`, and how `transform.script` TS literal unions auto-produce JSON Schema enums.

- be693a3: `EIGENPAL_API_KEY` is now a complete profile bypass — when set, the active profile's `baseUrl` is also ignored (previously the env key was paired with the profile's URL, which is always wrong because an API key is provisioned for one server).

  In CI:
  - **Cloud:** set `EIGENPAL_API_KEY=eig_live_…` and you get `https://studio.eigenpal.com`.
  - **On-prem:** set both `EIGENPAL_API_KEY=…` and `EIGENPAL_BASE_URL=https://eigenpal.example.com`.

  Interactive profiles are unchanged: when you log in via `eigenpal auth login`, the profile stores both apiKey and baseUrl, and every subsequent command derives baseUrl from that profile. Set `EIGENPAL_PROFILE=<name>` to switch profiles per-shell without modifying state.

- 542fe0e: CLI: surface evaluator entry-level fields (`name`, `description`, `weight`) so agents and humans can discover the optional `description` field on every evaluator.
  - `workflow evaluator-type get <type>` now emits `entrySchema` alongside `configSchema`. Inspect with `eigenpal workflow evaluator-type get llm-judge | jq '.entrySchema'`.
  - The skill reference now renders a "Common entry fields" table per type and a "Writing descriptions for stakeholders" section explaining the convention: each evaluator's `description` should be a one-sentence, plain-language summary aimed at non-technical reviewers in the dashboard.
  - `init` templates `pdf-extraction` and `text-classification` now ship a `description:` line on their evaluator entries.

- d41ee8b: CLI: fix `eigenpal status` error UX + harden `formatCliError` for real-world connection failures.
  - `eigenpal status` against an unreachable base URL no longer mis-diagnoses the failure as an auth problem. Previously, `EIGENPAL_BASE_URL=http://localhost:9999 eigenpal status` printed "Authentication check failed; try `eigenpal auth login`" — the wrong rabbit hole. The status command now rethrows non-auth errors (connection refused, DNS NXDOMAIN, timeout, HTML responses, 5xx) so `formatCliError` upstream can surface the right hint: `Could not connect to the server at <url> ... Set EIGENPAL_BASE_URL or pass --base-url <url>.` Only real 401/403 responses are treated as auth failures.
  - `formatCliError` now detects connection failures wrapped in any Error shape — bare `Error('ENOTFOUND ...')`, `Error` with `code: 'ECONNREFUSED'`, and `TypeError('fetch failed')` whose `.cause` carries the underlying error. Previously only `TypeError` whose message contained `fetch`/`URL` was recognized, so `getaddrinfo`-style errors fell through to the generic raw-message branch and lost the URL context.

- d41ee8b: CLI: fix `workflow experiment compare --sort` advertised values + thread base URL into error rendering.
  - `workflow experiment compare --sort` now advertises all four valid values (`abs-delta-desc`, `delta-asc`, `delta-desc`, `name`) in `--help` and in the error message you get on a typo. Previously the help/error listed three; the default `abs-delta-desc` was accepted but undocumented.
  - The `action()` decorator that wraps every `workflow ...` handler now resolves the base URL from the parsed opts and forwards it to `printApiError`. Connection failures (`fetch failed`, invalid base URL) now echo the URL the CLI tried to reach — set via `--base-url`, `EIGENPAL_BASE_URL`, the active profile, or the default — so the user can see at a glance whether they pointed at the wrong server.
  - Note: the `--jq` rename / honesty pass for `--output-path` is deferred to a follow-up to avoid a merge conflict with the in-flight `execution cancel` change.

- d41ee8b: CLI: validate `workflow experiment results --format` locally; extract `experiment compare` helpers into a sibling file.
  - `workflow experiment results --format` now rejects bad values up-front via a Commander `InvalidArgumentError` parser-fn (modeled after `intArg`). `--format yaml` previously round-tripped to the server and returned a generic HTTP 400; now the command exits 1 with `error: option '--format <csv|json>' argument 'yaml' is invalid. must be 'csv' or 'json'` before any network I/O happens.
  - Internal refactor: `experiment compare`'s pure helpers (`buildBatchDiff`, `renderBatchDiffHuman`, `normalizeCompareSort`, `formatDelta`, `fetchEvalResults`, `exampleLabelOf`, plus their types) moved out of `commands/workflow/index.ts` into a new sibling `commands/workflow/experiment-compare.ts`. The Commander registration stays in `index.ts`. Tests follow the symbols into `experiment-compare.test.ts`. No user-visible behavior change from the refactor; `index.ts` shrinks by ~310 LOC.

- 2a15fc9: Add hidden Git-backed source inspection commands for early organization repository testing.
- c82a215: Polish on `eigenpal auth login` based on DX review:
  - **Browser fallback** — the prompt's note now repeats the API-keys URL prominently, so when `xdg-open`/`open`/`start` silently fails (headless VMs, WSL without xdg-open, restricted containers) the user has a copyable URL right next to the prompt instead of a dim status line above.
  - **Outro is informative** — distinguishes "Saved profile X" (first login to this tenant) from "Updated profile X" (re-login overwrote prior creds in place) and shows the exact `eigenpal auth use X` command to switch to it later. No more raw `(profile org_xxxx)` dead-end.
  - **Path-rejection error** suggests the corrected origin: instead of "URL must be the server origin only", it now says e.g. "Try https://studio.eigenpal.com instead of '/api/v1'".
  - **Non-TTY error copy** is consistent across CI and pipe-redirect paths — both name the missing piece (interactive terminal) and the workaround (`--base-url` / env var).

- be693a3: `eigenpal auth login` no longer opens your browser as the very first thing it does. The flow now mirrors mature CLIs (`gh auth login`, `vercel login`):
  1. **Pick the server** (existing select prompt).
  2. **Explain the flow** — a clear step-by-step note tells you what is about to happen and surfaces the dashboard URL prominently so you can copy it manually if you prefer.
  3. **Confirm browser launch** — "Open the dashboard in your browser?" (default Yes). Users on headless VMs, WSL without xdg-open, or who already have the dashboard open can answer No and skip the best-effort browser launch entirely.
  4. **Paste the API key** — same as before.

  No surprise side effects, no "wait, why did a browser pop?" moment. The URL is also in the explanation note so a failed `openBrowser` does not strand you.

- c82a215: `package.json` now carries full npm metadata: `license: Apache-2.0`, `keywords`, `repository`, `bugs`, `homepage`, and `author`. The published tarball also bundles `LICENSE` and `CHANGELOG.md` so the npm page renders the license badge instead of "License: none" and surfaces real keywords for search.
- ee32a73: Three fixes around the public CLI mirror and login UX:
  1. **Public mirror keeps history.** `sync_public_cli` no longer wipes `github.com/eigenpal/cli`'s git history on every release. It now clones the existing public repo, replaces the working tree with the new synth output, and pushes one commit per release. Each release adds `release: @eigenpal/cli@X.Y.Z` on top of the previous one. Tags accumulate too.
  2. **CHANGELOG no longer starts from `0.0.0`.** The `Pin CLI version + apply pending changesets` step in `sync_public_cli` was running `bunx changeset version` _before_ pinning the source `0.0.0-placeholder` to the real release tag, so changeset wrote CHANGELOG headings like `## 0.0.1` while the actual published version was e.g. `0.4.2`. Pin first, then run changeset version, then sed-rewrite the topmost heading to match the real release tag.
  3. **Login picker copy + URL cleanup.**
     - Hint `(saved profile)` had double parens because clack auto-wraps hints in parens — was rendering as `((saved profile) from acme)`. Now `saved profile: <names>`.
     - Dropped `?from=cli` from the dashboard URL — the dashboard ignores the param, and a clean URL is easier to copy/paste/visit manually.

- c82a215: Public README cleanup:
  - Removed the duplicated `# @eigenpal/cli` heading and redundant install snippet that was being prepended to the public mirror's README. The bundled CLI README is already self-contained, so the synth header was stacking a second title on top.
  - Reordered sections so users hit "what to install + what is available" first: Install → Commands → Use it → Primitives. Primitives is the conceptual reference; it now sits below the hands-on sections instead of above them.

- ac95906: CLI: `eigenpal skill` now installs into 9 popular AI coding tools instead of 2.

  Previously the picker only listed Claude Code and Cursor. The new set covers:
  `claude`, `cursor`, `codex`, `gemini`, `antigravity`, `opencode`, `pi`,
  `windsurf`, `github-copilot`. Each tool follows the same
  `<root>/skills/eigenpal/SKILL.md` Anthropic-skill convention (paths mirror
  OpenSpec's canonical mapping) so a single skill bundle drops into whichever
  tool you already have installed.

  Detection heuristics were also broadened — each tool now matches against a
  list of sentinel files (e.g. `.claude` or `CLAUDE.md` for Claude Code; the
  several Copilot config paths for GitHub Copilot) instead of a single
  directory. The picker surfaces installed tools first, then detected, then
  the rest.

  Power-user flags are unchanged: `--target` for a custom path, `--tools` for
  a comma-separated id list, `--force` / `--yes` for non-interactive flows.

- 158d513: **Breaking change.** `eigenpal skill` is now a noun namespace with three explicit verbs: `install`, `uninstall`, `list`. The bare `eigenpal skill` invocation exits 2 with a usage error.

  Before:

  ```bash
  eigenpal skill                              # interactive picker (install + toggle-uninstall in one)
  eigenpal skill --tools claude,cursor --yes  # scripted install
  eigenpal skill --tools "" --yes             # uninstall everything
  ```

  After:

  ```bash
  eigenpal skill install                      # interactive picker (toggle-uninstall still works here)
  eigenpal skill install --tools claude,cursor --yes
  eigenpal skill uninstall claude cursor      # explicit removal
  eigenpal skill uninstall --all --yes        # wipe every install (CI / scripts)
  eigenpal skill uninstall                    # picker showing only installed tools
  eigenpal skill list                         # table of installed tools + CLI version + timestamp
  eigenpal skill list --json                  # `{ data, total }` envelope for scripting
  ```

  Mirrors `eigenpal auth login/logout/list/use` — every other CLI surface follows kind → noun → verb; `skill` was the only one-shot exception. Now uniform.

  Migration: scripts using `eigenpal skill` should switch to `eigenpal skill install`. The `--target` / `--tools` / `--force` / `--yes` flags moved to `install` unchanged.

- c330c2a: CLI skill (installed by `eigenpal skill`) updated to cover the recently-added command surface:
  - `SKILL.md` — three new recipes (local single-step iteration via `workflow step exec`, `workflow execution cancel`, `workflow experiment compare` without `--workflow-id`), an "Output convention" section (stdout=data / stderr=status / `--json`) with the 0/1/2 exit-code contract, `workflow push --bump/--set-version` mention, `workflow evaluator-type {list,get}` parallel to `step-type`.
  - New `reference/step-exec.md` — full deep-dive on `workflow step exec` (the iteration killer for agents): supported step types, `--inputs k=v` grammar, `--config-{json,file}`, `--output-schema` with the `{ code: 'output_schema_violation', issues: [...] }` envelope, resource limits, two worked examples.
  - `reference/debugging.md` — added `skipped` status + `skippedReason` + `resolvedConfig` field to the inspection section, full `execution cancel` section (cooperative; honored inside `control.foreach` / `control.parallel` / `control.block`), full `experiment compare` section, connection-vs-auth error distinction.
  - `reference/workflow-yaml.md` — `--bump` / `--set-version` push flags + `evaluator-type` introspection.
  - New `reference/cli/*.md` — autogen flag reference for every command (auth, status, init, agent, completion, skill, workflow), copied from `packages/cli/docs/` by `generate-skill-reference.ts` so agents have offline flag-level reference without `--help` round-trips. CI's `--check` mode catches drift.

  Re-run `eigenpal skill` after upgrading to install the new content.

- c82a215: Removed all `localhost:3000` references from user-visible help text and source comments. The `auth login --help` examples no longer suggest `--base-url http://localhost:3000` — local development is an internal concern, not something CLI users need to think about. Defaults still target `https://studio.eigenpal.com`; advanced users with their own deployments can still override via `--base-url` or `EIGENPAL_BASE_URL`.
- c82a215: `eigenpal --version` now prints `dev` for unpublished local builds instead of the confusing `0.0.0-placeholder`. If you ever see `dev`, the binary on your PATH is a local source build (e.g., `bun cli:install:local`), not the npm-published one — run `which -a eigenpal` to find it.

  CI publish also gained a hard check that fails the release if `dist/cli.js --version` does not match the `release_tag`, so a placeholder version can never reach users via npm.

- 71361fd: `eigenpal --version` (and `-v`) now reports the actual published package version instead of a hardcoded `0.0.1`. For local dev (`eigenpal-dev`) the placeholder value (`0.0.0-placeholder`) makes it obvious the bundle came from a workspace build, not npm.
- 71361fd: Dataset folder format made symmetric — `expected/` mirrors `input/` exactly:
  - `input/arguments.json` (scalar args) ↔ `expected/output.json` (raw data ground truth, **no envelope wrapper**)
  - `input/<argName>/<file>` (input file binary) ↔ `expected/<docKey>/<file>` (expected file output binary)

  `expected/output.json` is now the raw user JSON, mirroring the workflow's `output:` shape 1:1. Drop the `{ data, expectedDocuments }` envelope requirement at the dataset boundary; the server still stores the envelope shape internally but the translation happens at import/export time, matching input file uploads. This is a pre-launch breaking change to the dataset folder layout — re-export your datasets to pick up the cleaner shape.

  Server import walks `expected/<docKey>/` folders, uploads binaries via the workflow eval expected storage template, builds the `expectedDocuments` map server-side. Server export reverses: writes `expectedOutput.data` as raw `output.json`, emits each `expectedDocuments[docKey]` entry as a binary under `expected/<docKey>/<filename>`. Round-trip clean.

  CLI `validate dataset` accepts any JSON object as `output.json` (drops the envelope check), and validates `expected/<docKey>/` folder names match the same `[a-z0-9][a-z0-9-_]*` pattern as input arg folders. `reference/dataset-format.md` documents the new symmetric layout with a worked example.

- c330c2a: DX review — close 8 sharp edges that surfaced during long debugging loops:
  - `execution get --output-path` no longer prints the literal string `"undefined"` and exits 0 on a missed path. Now exits 2 with a structured error listing the top-level keys + step names actually present. (#3)
  - `workflow set-dataset --file <folder>` now works directly — the CLI zips the folder in memory before upload (matches the skill's recipes which always said `--file ./dataset/`). Pre-zipped archives still work. (#5)
  - Skill recipes (`SKILL.md`, `reference/dataset-format.md`) no longer reference unregistered commands (`workflow create-example/update-example/delete-example`). Replaced with the working `set-dataset --mode replace` recipe; per-example CRUD will land later. (#6)
  - `requireApiKey` now renders through the `lib/ui.ts` envelope (red `✗` icon, dimmed hint lines) instead of raw `console.error`. Matches the rest of the CLI's error visual. (#8)
  - `eigenpal exec` prints `→ <example>: <executionId>` to stderr immediately when the execute API returns. If polling or artifact-write fails, the user still has a handle to recover with `execution get <id>`. (#12)
  - `workflow get-experiment-results`, `get-eval-results`, `get-dataset` accept `--out` as optional. When omitted, the binary streams to stdout — pipe to `jq`, `> file.csv`, etc. Status line moved to stderr so stdout stays clean. (#15)
  - `auth list` shows the canonical `org_…` tenant id alongside the display name, so two profiles for the same tenantName are distinguishable. (#19)
  - `execution watch` exits 2 (timeout) on 30-min auto-detach instead of 0, so CI / agents distinguish "still running" from "completed". (#21)

  Adds `fflate` to `@eigenpal/cli` deps for the in-memory dataset folder zipping.

- 71361fd: **Breaking (pre-launch):** `expected/output.json` in dataset folders must follow the system-wide envelope `{ data?: object, expectedDocuments?: object }` — the same shape `eval_examples.expectedOutput` uses everywhere else. Put the workflow output you want to compare under `data`. Raw top-level objects (e.g. `{ header, covenants }`) are now rejected with `code: invalid_expected_output`.

  `eigenpal validate dataset` enforces this locally; the import endpoint enforces it server-side. Replaces the previous import-time auto-wrap (which silently mutated user input).

- 71361fd: `workflow get-experiment-status --watch` now prints a per-example failure summary on stderr when the batch finishes with any failed/cancelled execution: example name, top-level error (truncated), and the exact `eigenpal execution get <exec-id>` command to drill into step-by-step detail. Removes the need for the agent to grep through a 1000-line JSON dump to find which example broke and why. `reference/debugging.md` documents the discovery path.
- 71361fd: `eigenpal workflow get-experiment-status --watch` now polls until every execution in the batch reaches a terminal state (`completed` / `failed` / `cancelled`), then exits non-zero if any execution failed or was cancelled. Removes the need for agent-side polling loops that didn't notice all-terminal-already and kept ticking. Renders a one-line `N/M terminal (counts)` progress summary on stderr (in-place rewrite when stderr is a TTY), dumps the full JSON on stdout when done. `--interval <s>` and `--max-wait <s>` are configurable; defaults are 5s/30min.
- c3bc4e9: Fix Git-backed source release and status edge cases.
- 04e4018: Harden hidden Git materialization commands for package-ref installs, frozen lockfile replay, dependency materialization, and source authoring smoke flows.
- 71361fd: `install-skill`: multi-tool support via interactive multiselect.
  - Opens a `@clack/prompts` multiselect picker over supported agent tools
    (Claude Code, Cursor). Toggle on to install, toggle off to uninstall —
    one command covers both directions, so the separate `uninstall-skill`
    command is removed.
  - Picker pre-selects tools that already have an Eigenpal install or
    whose project directory exists in the cwd.
  - Non-interactive: pass `--tools <ids>` (comma-separated) to skip the
    picker; tools not listed get uninstalled. `--yes` keeps the currently
    installed set.
  - Help description and CLI grouping no longer hard-code Claude Code.

- f13cd4d: Release commits on the public CLI mirror (`github.com/eigenpal/cli`) are now authored by the **EigenPal Release Pal** GitHub App instead of an anonymous bot identity. The App has its own logo and renders as `eigenpal-release-pal[bot]` next to each commit, with the human who triggered the release shown as co-author. No user-visible CLI behavior change — the install path and tarball contents are identical.
- 71361fd: Review + simplification pass on the recent eval/dataset/error work:

  **Bug fixes** surfaced by code review:
  - `workflow get-experiment-status --watch` exited 0 when the first poll raced before the server enqueued executions (`0/0 terminal` was vacuously "done"). Now requires `total > 0` to consider the batch terminal.
  - `workflow set-dataset` exited 0 on an unrecognized terminal NDJSON phase (truncated stream or future server-side phase). Now exits 1 with a clear `Import response had unexpected terminal phase` message.
  - Dataset import silently dropped extra files when a folder under `input/<argName>/` had multiple binaries but the workflow input was declared `type: file` (single). Now rejects up front with `code: single_file_input_overpopulated` and a hint to either trim the folder or change the input to the array form.
  - Misleading import error: entries under `expected/` that didn't fit the `<docKey>/<file>` pattern got an error message saying "entry under input/..." with an `input/` example. Message now branches on the actual parent.
  - `validate dataset` could crash on broken symlinks / FIFOs. `statSync` now wrapped in try/catch with a structured "unreadable filesystem entry" issue.

  **Simplifications** (net −21 LOC after both passes):
  - Extracted a `uploadFolder` helper inside `uploadAllExampleBinaries` — the input and expected file-upload loops share a single body.
  - `set-dataset` extracted `postMultipart` and `parseNdjsonEvents` helpers.
  - Removed the unused `validateOrThrow` shim and the documentary `extractExpectedData` / `extractActualData` aliases.
  - `eval/route.ts`: extracted shared `fromBodyExample` mapper and `loadArtifact` helper.

  **Skill docs** (the agent's pain point): `reference/dataset-format.md` + `reference/workflow-yaml.md` now spell out the workflow-YAML-input → `triggerInput` shape mapping in a table — `type: file` materializes as `{fileId}` (template `{{ input.<name> }}`), `type: array, items: { type: file }` materializes as `[{fileId}, ...]` (template `{{ input.<name>[0] }}`). Removes the ambiguity that led to incorrect `[0]` indexing on single-file inputs.

- 71361fd: Polish + simplify CLI UX.
  - `install-skill`: project-level only (`./.claude/skills/eigenpal/`). The
    `--scope user|project` flag and the user-level (`~/.claude/skills/`)
    install path are removed — workflow projects are the unit of work, the
    skill belongs alongside them.
  - Switch interactive prompts to `@inquirer/prompts`: arrow-key selection
    for `init` template picker and the `install-skill` 3-way conflict
    resolver, hidden-input `password` for `auth login`, proper
    yes/no `confirm` for `uninstall-skill`.
  - Color output via `picocolors`: green checkmarks for success, red for
    errors, cyan for info hints, dim for secondary detail. Honors
    `NO_COLOR` and non-TTY stdout automatically.

- 71361fd: Add a "Common recipes" section to the bundled skill (`SKILL.md`) covering the typical end-to-end command sequences agents need: scaffolding a workflow, validating + pushing workflow YAML, validating + pushing evaluators, building + uploading a dataset (and editing examples server-side), running an experiment + collecting results, and debugging a failing execution.
- 71361fd: Generate the skill reference (step types, evaluators, workflow YAML) from the canonical Zod schemas in `@eigenpal/types` on every build, with a CI gate that blocks PRs whose schema changes do not ship the regenerated docs.
- 71361fd: Tighten error-message quality across the dataset/eval/execute pipeline so the CLI surfaces actionable feedback instead of opaque dumps.
  - `eigenpal workflow set-dataset` now decodes the import endpoint's NDJSON terminal event: `aborted` renders the structured `issues[]` with an aligned field column and exits non-zero; `done` warns loudly when `expectedSet < created` so missing `expected/output.json` files do not slip through silently. Adds smart hints for `invalid_expected_output` and `argument_name_collision` codes.
  - `POST /api/v1/execute` replaced its legacy `{ error, details }` payload with the structured envelope (`{ issues, hint, requestId, docsUrl }`) the CLI's `printApiError` already consumes.
  - `exact-diff` evaluator no longer falls back to "compare whole envelope when `.data` is missing." That fallback silently absorbed the import shape bugs we fixed; it now requires `.data` on both sides (matching the system-wide `WorkflowResult` and `ExpectedOutputSchema` contracts) so any future shape regression fails loudly.
  - Exports `printIssues` from the CLI's `validate` command so other commands reuse the same field-aligned issue formatter.

- 71361fd: Structured validation errors with introspection hints. `workflow set-definition`
  (and version creation) used to fail with an opaque `"Invalid workflow definition"`
  that left agents stuck. Now the response carries the canonical `{ issues, hint,
docsUrl, requestId }` envelope:
  - Each issue has a dotted field path (`steps.2.config.passThreshold`) and a
    human message — the agent can target the exact YAML line.
  - The hint points at `eigenpal workflow get-step-type <type>` when the failure
    is scoped to a single step type, or `eigenpal workflow list-step-types` for
    general schema browsing. Both commands read the authoritative catalog from
    `@eigenpal/types` — no docs scraping, no guessing.
  - YAML syntax errors include line/column when available.

  CLI renders the envelope with an aligned field column, the hint inline, and
  the request id for correlation. Legacy `{ error, details }` responses still
  render best-effort.
