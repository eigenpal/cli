/**
 * Hand-written CLI guides: the questions the command pages do not answer on
 * their own. `renderDocsPages` adds them next to the generated pages, so
 * they land in the skill reference (packages/cli/src/skill/reference/cli) and `eigenpal docs`.
 * Every command here must exist (scripts/docs-commands.test.ts checks).
 */
import { CLONE_RULE } from '../lib/clone-rule';

export interface Guide {
  name: string;
  title: string;
  markdown: string;
}

export const GUIDES: Guide[] = [
  {
    name: 'change-an-automation',
    title: 'Change an automation without touching live',
    markdown: `# Change an automation without touching live

An automation is a folder in the project's Git repository. Nothing live changes until you release, so you can
edit, check and run as often as you like.

1. Get the source once: ${CLONE_RULE}
   It installs the dependencies; \`cd\` to \`path\`. Outside a clone the record commands (\`automations\`,
   \`runs\`, \`releases\`, \`variables\`) still work with \`--project <slug>\`, but \`check\` and draft runs need the
   folder.
2. Work on a branch with a name nobody else uses: \`git switch -c raise-approval-limit\`. If \`git push\` is
   rejected because the branch already exists on the remote with other commits, pick another name; do not pull
   someone else's branch into yours. A push to the branch the project tracks (see \`eigenpal status\`) goes live
   in this environment without a release, so never push there yourself; a push to another branch does not.
   Only a new project's first commit reaches it directly (\`eigenpal projects create\` pushes it, and it goes live).
3. Edit the automation's \`workflow.ts\` (or an agent's \`agent.ts\`). \`eigenpal automations get <automation>\`
   shows its inputs, output and the variables it reads.
4. \`eigenpal check <automation>\` checks it the way the server build will.
5. \`eigenpal run <automation> --input name=value\` runs your local source as a draft and waits for the result;
   nothing live changes. Take the input names from \`automations get\`. \`--example <name>\` takes the input of a
   dataset example, and \`eigenpal eval <automation>\` grades your source on every dataset example.
6. Commit and push the branch. When it is ready, \`eigenpal release patch\` (or \`minor\`, \`major\`) puts it on the
   tracked branch, waits until it is live and tags it (\`--dry-run\` shows the plan first). \`eigenpal promote\` then opens the request into the next
   environment.

To run what is live instead of your source, name it \`<automation>@live\` in \`run\` or \`eval\` (\`@1.4.0\` or \`@^1\` for a release).
`,
  },
  {
    name: 'add-an-automation',
    title: 'Add an automation',
    markdown: `# Add an automation

There is no create command: an automation is a folder with a \`workflow.ts\` (or an agent folder with an
\`agent.ts\`) in a clone of the project. Its name is the folder's name; the folders above it are where it shows.

1. In a clone (\`eigenpal clone <project>\`), make the folder, for example \`invoices/invoice-total-check/\`.
2. Write \`invoices/invoice-total-check/workflow.ts\`:

\`\`\`ts
import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';

export default createWorkflow({
  description: 'Check that the line items add up to the invoice total.',
  inputSchema: z.object({ total: z.number(), lines: z.array(z.number()) }),
  outputSchema: z.object({ ok: z.boolean(), difference: z.number() }),
})
  .step({
    id: 'compare',
    type: 'code',
    execute: ({ input }) => {
      // In whole cents, so float error never decides; a difference of up to one cent passes (inclusive).
      const cents = (value: number) => Math.round(value * 100);
      const difference = cents(input.total) - input.lines.reduce((sum, line) => sum + cents(line), 0);
      return { ok: Math.abs(difference) <= 1, difference: difference / 100 };
    },
  })
  .output(({ steps }) => steps.compare);
\`\`\`

3. \`eigenpal check invoice-total-check\` checks it the way the server build will. \`eigenpal automations list\`
   shows it as \`new\`.
4. \`eigenpal run invoice-total-check --input @case.json\` runs it as a draft; nothing live changes.
5. Keep the runs that came out right as dataset examples: \`eigenpal datasets add --from-run <run>\`, then
   \`eigenpal eval invoice-total-check\`.
6. Commit and push a branch, then \`eigenpal release patch\` when it is ready (see \`eigenpal docs read
   cli/release-and-promote\`).

Variables a step reads (\`env: ['ERP_TOKEN']\` on the step) are set with \`eigenpal variables set\`; a project
value wins over an organization value of the same name.

## Check what the installation supports

Use \`eigenpal status\` to see the modules available to your organization. Run
\`eigenpal check --connected\` to check your definitions against that list. For example, an extractor
can use a private parser with Extract alone. Publishing the parser separately also requires Parse.
An agent with a \`reviewQueue\` needs Verification even though it has no workflow steps.

A \`module_disabled\` error names the affected file and required module. A \`modules_unchecked\` warning
means the server did not provide a usable list. Project settings and access are separate checks.

## Rules for the source

\`\`\`ts
import { createWorkflow, file } from '@eigenpal/automations';
import { z } from 'zod';

const Invoice = z.object({ vendor: z.string(), total: z.number() });

export default createWorkflow({ inputSchema: z.object({ file: file() }) })
  .step({ id: 'parse', type: 'ai.parse', input: ({ input }) => ({ file: input.file }) })
  .step({ id: 'extract', type: 'ai.extract', input: ({ steps }) => ({ text: steps.parse.text, schema: Invoice }) })
  .output(({ steps }) => steps.extract);
\`\`\`

- Any folder holding a \`workflow.ts\` is a workflow and any folder holding an \`agent.ts\` an agent, at any depth (like
  Next.js routes). A \`parser.ts\` made with \`createParser\` is a parser, an \`extractor.ts\` made with \`createExtractor\`
  an extractor (both take \`files\` and run, evaluate and release like a workflow), and a \`queue.ts\` made with
  \`createQueue\` a verification queue, which never runs. Any other file of those three names is a plain helper. The folder name is its name (\`invoices/acme/workflow.ts\` is \`acme\`; the path \`invoices/acme\`
  works too). Names are unique in a project. The full guide is \`node_modules/@eigenpal/automations/AUTHORING.md\`.
- Step ids are plain names; \`steps.<id>\` is the step's output. Selectors (\`input:\`, \`when:\`, \`items:\`, \`.output()\`)
  only compute; network calls, time and randomness go in a \`code\` step (\`execute\`).
- Step types: \`code\`, \`review\`, \`wait\`, \`fail\`; \`ai.parse\`, \`ai.extract\`, \`ai.classify\`, \`ai.labelPages\`,
  \`ai.split\`, \`ai.segment\`, \`ai.inspect\`, \`ai.searchFiles\`, \`ai.describeFigures\`; \`file.fillTemplate\`,
  \`file.embedText\`, \`file.crop\`, \`file.readSheet\`, \`file.writeSheet\`, \`file.listArchive\`, \`file.extractArchive\`,
  \`file.merge\`; \`http.request\`, \`email.send\`, \`web.read\`. Settings of each: \`eigenpal docs read reference/step-types\`.
- Blocks: \`.if\`, \`.branch({ cases })\`, \`.forEach({ concurrency })\`, \`.parallel({ lanes })\`,
  \`.invoke({ workflow | agent })\`.
- An agent is \`createAgent\` from \`@eigenpal/automations\` in \`agent.ts\`:
  \`export default createAgent({ description, instructions, inputSchema, outputSchema })\`.
  Every field is optional; the folder is its name, as for a workflow. Its instructions are the \`instructions\`
  text in \`createAgent\`, or, when that is left out, an \`AGENT.md\` next to \`agent.ts\` (inline text wins; they
  are never joined). Its reviews go to the queue \`reviewQueue\` names (a \`queue.ts\` folder of the project); the
  agent itself cannot choose one. A workflow calls it with \`.invoke({ id, agent, input })\`.
- Schemas are zod, or \`jsonSchema({...})\` from \`@eigenpal/automations\` for an agent's plain JSON Schema.
- \`timeout\` is the longest a whole run may take, in milliseconds, for both kinds; \`stepTimeout\` is a workflow's
  limit for each step. Both workflows and agents accept \`triggers\`. Studio (\`manual\`) and \`api\` default
  to on. Opt in to \`webhook\` or \`email\`. For mail, set \`email.aliases\` with an address and allowlist,
  then use \`emailInputSchema\` or map fields and files with \`email.inputMapping\`.
- Templates, instructions, documents and skills are plain files anywhere in the project, used by importing
  them. A Word or Excel template: \`import offerLetter from './offer-letter.docx'\`, then \`file.fillTemplate\` with
  \`template: offerLetter\`. Placeholders use one pair of braces: Word \`{field}\`, \`{#items}{name}{/items}\`;
  Excel \`{field}\`, \`{table:items.name}\`. Every AI step and agent takes \`instructions\`: text, text files (.md,
  .txt, .csv) or a list of both, always read (\`instructions: ['Totals only.', style]\`). Agents also take
  \`files: [policy, summary, check]\`, looked up when needed: documents (text, PDF, Word, Excel) and skills
  (\`import check from './check/SKILL.md'\`, the folder comes along; a skill needs \`.withFilesystem()\`).
  tsconfig.json needs \`"types": ["@eigenpal/automations/files"]\`: \`eigenpal docs read sdks/automations/files\`. Models:
  \`eigenpal models list --capability vision\`.
- \`eigenpal check --fix\` writes \`eigenpal-env.d.ts\`, the types of the project's variables and automations. It is
  generated: commit it with your change (\`eigenpal dev\` also writes it as automations appear or go).

## Variables and secrets

A step reads a variable it names: \`env: ['ERP_TOKEN']\` on the step, then \`env.ERP_TOKEN\`. A step type made with
\`createStep\` names its variables in its own \`createStep({ env })\` and reads them in its \`execute\`; a step that
uses that type lists none. A filesystem agent
names the ones its shell reads the same way, \`.withFilesystem({ env: ['ERP_TOKEN'] })\`, and gets only those, as
environment variables. Set it on the server:

\`\`\`bash
eigenpal variables set ERP_TOKEN @token.txt --secret
eigenpal variables set APPROVAL_LIMIT 1500 --no-secret
eigenpal variables list
\`\`\`

\`eigenpal check --connected\` reports the ones that are missing. Only released runs read a secret: a draft
(\`eigenpal run\`, \`eval\`, \`dev\`) that needs it is refused until you add \`--drafts\`, which is for a test or
sandbox credential (\`eigenpal docs read concepts/variables\`).

## Document parsing

Use \`ai.parse\` with only \`input\` first: EigenPal keeps native PDF text and recovers scanned and mixed pages through
the allowed OCR, then vision. Text and Office formats parse locally. Do not add workflow-specific fallback branches.
Read \`eigenpal docs read steps/ai/parse\` before changing its policy settings, and test native, scanned and mixed
inputs. For spreadsheet columns that mix dates and identifiers, keep cell metadata (\`includeCellMetadata: true\`)
and pass the whole output to extraction; never guess missing date formats.
`,
  },
  {
    name: 'datasets-and-evaluators',
    title: 'Datasets and evaluators',
    markdown: `# Datasets and evaluators

A dataset example is a folder in the project; an evaluator is code in the automation. \`eigenpal eval <automation>\`
runs every example on your local source and grades each output with the evaluators. Without an evaluator nothing
is checked.

## The folder

\`\`\`text
finance/payment-review/
├── workflow.ts                              (the evaluator: .defineEvaluator, below)
└── dataset/
    └── over-limit-eur/
        ├── input.json
        ├── expected.json
        ├── meta.json
        └── input/document/invoice.pdf
\`\`\`

- Writing \`input.json\` and \`expected.json\` by hand is the way to add an example from a case you have (a text
  input, or a file you were given); \`datasets add --from-run\` is the shortcut when a run already did it.
- Add an example by creating its folder; change ground truth by editing \`expected.json\`; share it with
  \`git commit\` and \`git push\`. Files under \`input/\` and \`expected/\` are plain Git files, or Git LFS when the
  repository's \`.gitattributes\` tracks them (then \`git lfs\` must be installed; \`clone\` and \`link\` turn it on).
- From a run: \`eigenpal datasets add --from-run <run>\` writes the folder (input, output as expected, reviewer
  corrections win, files). Review it, then commit.
- \`eigenpal check\` validates every example: names, \`$file\` references, the input against the input schema (the
  expected output against the output schema is a warning). \`eigenpal check --fix\` writes
  \`eigenpal-env.d.ts\`.
- The format in full: \`eigenpal docs read reference/dataset-format\`.

## Match the input to the automation

\`eigenpal automations get <automation>\` lists the inputs. A file input takes the file under \`input/\`; a text input
takes the text in \`input.json\`. Given a PDF for a text input, put its extracted text in \`input.json\`
(\`pdftotext doc.pdf -\`) and keep the PDF out of the example folder: a file there that \`input.json\` does not name is
the warning \`dataset_file_unreferenced\`. Keep the source PDF somewhere else in the repository, or leave it out.

## Evaluators

An evaluator is two calls, both needed. In \`workflow.ts\` they follow \`.output(...)\`:

\`\`\`ts
import { exactDiff, weightedScore } from '@eigenpal/automations';

  .output(({ steps }) => steps.decide)
  .defineEvaluator('fields', exactDiff({ select: (output) => output }))
  .defineEvalPass(weightedScore({ weights: { fields: 1 }, threshold: 1 }));
\`\`\`

An agent has no \`.output(...)\`: in \`agent.ts\` the same two calls follow \`createAgent({ ... })\`, which needs an
\`outputSchema\` so the evaluator knows the fields:

\`\`\`ts
export default createAgent({ instructions, outputSchema })
  .defineEvaluator('fields', exactDiff({ select: (output) => output }))
  .defineEvalPass(weightedScore({ weights: { fields: 1 }, threshold: 1 }));
\`\`\`

On an extractor they follow \`createExtractor({ ... })\`, and \`output\` is its \`data\`. On a parser they follow
\`createParser({ ... })\`; compare its text: \`select: (output) => ({ text: output.text })\`.

\`exactDiff\` compares the output with \`expected.json\` field by field; its options set tolerances, ignored fields and
array matching. Other evaluators: \`llmJudge({ prompt, select })\`, or a callback that returns a score from 0 to 1.
Every option: \`eigenpal docs read reference/evaluators\`.

## What eval reports

- Each example is \`passed\`, \`failed\`, \`errored\` (its run ended in an error) or \`ungraded\`. \`failed\` lists the
  fields that differ. A failed or errored example exits 1, and so does a cancelled evaluation.
- \`ungraded\` means the example ran and nothing compared it: the automation has no evaluator. When every example is
  ungraded nothing was checked: eval exits 4 with the error \`not_checked\` (never a pass), its message (the first
  line) is "Nothing was checked: <automation> has no evaluator", \`next[0]\` is the exact edit (the two calls,
  where they go and the absolute path of the automation's file), \`next[1]\` the eval to rerun, and \`result\`
  holds the examples that ran (status \`not_checked\`, \`checked: false\`).
- No examples (or, with \`@live\`, none live yet; with \`@<branch>\`, none pushed to that branch): \`not_checked\`
  too ("Nothing was checked: <automation> has no examples", "no live examples" or "no examples at <branch>"),
  exit 4, and \`next[0]\` says where to add one. An agent's \`@<branch>\` eval runs the examples pushed to that
  branch, like a workflow's, also before the agent is ever released.
- \`--example <name>\` narrows the run. Results later: \`eigenpal experiments list\`,
  \`eigenpal experiments get <experiment> --failed\`, \`eigenpal experiments compare <experiment> <other-experiment>\`.

## Proving a rule change

To show that a change does what it should (a limit moved from 1,000 to 1,500, say), make the dataset say so:

1. Add two examples, one on each side of the new rule: \`dataset/under-new-limit/\` (1,400: approved) and
   \`dataset/over-new-limit/\` (1,600: needs review), each with \`input.json\` and the \`expected.json\` the rule asks for.
2. Make sure the automation has an evaluator (above).
3. \`eigenpal eval <automation>\`: both examples pass on your branch. Optionally run the same against what is live
   (\`eigenpal eval <automation>@live\`): the example the old rule decides differently fails there. \`@live\` runs
   only the examples that are live already: commit and release new ones first.
4. Commit the examples with the change, so the next change is checked against them too.

## Ground truth

\`expected.json\` matches the complete intended output one-to-one: the same fields, nesting, arrays, value types and
expected files. The one exception is a free-text field that only an \`llmJudge\` grades: name it in that judge's
\`judgedOnly\` and expected.json may leave it out. Keep the correct values even when the workflow returns something
wrong today. Never replace ground truth with the current output to make an evaluator pass, and never add evaluator-only summaries, flattened
projections or reviewer notes to it. Evaluators own the comparison.

## Asking a person to check ground truth

\`\`\`bash
eigenpal datasets reviews create invoice-extraction --example eur-invoice \\
  --title "EUR invoice totals" \\
  --focus total --focus-reason "OCR misread the total" \\
  --note "eur-invoice:total=The run returns 1250.00; expected 1205.00. Check the source line."
eigenpal datasets reviews get <review> --wait
eigenpal datasets reviews comment <review> eur-invoice --field total --text "Line 4 of the PDF"
eigenpal datasets reviews close <review> --yes
\`\`\`

- A review snapshots the whole dataset shape; never prune \`expected.json\` to narrow it. \`--focus\` flags only the
  uncertain leaf fields (\`items.3.amount\`); a parent path flags every field below it. Focus applies to every
  selected example: make separate requests when examples need different fields checked.
- \`--note\` attaches evidence to an example or one field. A note does not flag a field. Put the actual value in a
  note, never in place of the expected value.
- The reviewer decides in Studio. \`datasets reviews get\` shows each decision and the commit that holds the
  corrections; \`git pull\` brings them in. Reconcile by hand; never approve on the reviewer's behalf.
`,
  },
  {
    name: 'runs-and-reviews',
    title: 'Runs and reviews',
    markdown: `# Runs and reviews

Every run, draft or live, is in the run history of its project.

## Reading runs

\`\`\`bash
eigenpal runs list --automation invoice-extraction --status failed --limit 10
# Status, output, error, step summary, files
eigenpal runs get <run>
# Input, output, error and timings of one step
eigenpal runs get <run> --step extract
# The output of every step
eigenpal runs get <run> --full
# Follow it to its end
eigenpal runs get <run> --wait
eigenpal runs logs <run> --follow
# The raw trace
eigenpal runs logs <run> --out trace.jsonl
eigenpal runs download <run> --out ./review/
eigenpal runs rerun <run>@1.4.0
eigenpal runs compare <run> <other-run> --ignore-dates
eigenpal runs cancel <run> --yes
\`\`\`

- Run status is one of \`queued\`, \`running\`, \`waiting\`, \`succeeded\`, \`failed\`, \`cancelled\`. Ids carry their kind:
  runs \`exec_...\`, experiments \`evb_...\`, review tasks \`hrt_...\`, dataset reviews \`dsr_...\`.
- \`runs list --automation <name>\` lists the runs of that automation, your draft runs included.
- A failed AI step names its \`model\` and \`provider\`; when the provider answered with an error body, \`error.upstream\`
  holds it normalized: \`{ provider, status, type, message }\`.

## Waiting

\`run\`, \`eval\`, \`release\`, \`rollback\` and \`runs rerun\` wait by default; \`runs get\` and \`experiments get\` wait with
\`--wait\`. Without a terminal the result is the only stdout; a wait over 10s writes a \`waiting: ...\` line to stderr
every 30s. A draft is built first: the wait line says \`waiting for a build slot, 3 ahead\` or \`building\`. Then the
run waits for a worker (\`queued\`) and, when every code sandbox is busy, for a sandbox (still \`running\` on the
server, no step started); \`waitingFor\` says which: \`queued: waiting for a worker\`, \`queued: waiting for a
sandbox\`, \`starting\`, \`running its steps\`, or what a waiting run waits for: \`a person\` (a review), \`another run it started\` (an agent or a
workflow it invoked, with that run and whether it is queued or running), \`a timer\`, or \`resuming\` when the run
it waited for has just ended. When the wait runs out the result says it, exits 3 and
\`next\` follows it on. The time splits into \`buildMs\` (building the draft; \`buildQueuedMs\` of it waiting for a
build slot), \`queuedMs\` (the run waiting for a worker and for a sandbox: the same in \`run\` and \`runs get\`),
\`reviewWaitMs\` (people holding the run at a review), \`durationMs\` (running) and, of it, \`stepsMs\` in the steps;
buildMs, queuedMs, reviewWaitMs and durationMs add up. A long wait
means the workers or sandboxes were busy, not that the run is stuck. \`--no-wait\` returns at once with \`next\`.
\`eval\` that runs out names its experiment in \`next\` (\`eigenpal experiments get <experiment> --wait\`).

## Inputs

\`--input <name>=<value>\` once per input (\`@path\` reads a file, a file input takes a path), or the whole input as
\`--input '{"amount": 7200}'\`, \`--input @case.json\` or \`--input -\` (stdin). \`eigenpal automations get <automation>\`
prints the names, types, \`default\` and enum \`values\`. A bad or missing input exits 2 before anything uploads.
\`eigenpal run <automation> --example <name>\` runs the input of one dataset example, ungraded.

## Runs waiting for a person

A run with a review step pauses with status \`waiting\` until a person decides.

\`\`\`bash
eigenpal reviews list --automation payment-review
eigenpal reviews get <task>
eigenpal reviews set <task> total 1205.00
eigenpal reviews download <task> invoice.pdf --out ./review/
eigenpal reviews approve <task> --yes
eigenpal reviews reject <task> --reason "Wrong supplier" --yes
\`\`\`

Approve or reject only when the user asked. \`reviews\` is this queue of paused runs; \`datasets reviews\` is a person
checking dataset examples (\`eigenpal docs read cli/datasets-and-evaluators\`). They are different things.

A review in a queue is decided in Studio by a person with access to that queue. No API key can open it, whatever its
owner may open: \`runs get\` then says that the run waits for \`a review that this key cannot open\`, with
\`review: null\`, and \`reviews list\` leaves it out. The run is not stuck. Tell the user that a reviewer has to decide it.

## Verification queues

A project's \`queue.ts\` defines a queue where people check records: those a review step sends
(\`queue: 'invoice-checks'\`), those of an agent with \`reviewQueue\`, and those you submit. No run has to wait.

\`\`\`bash
eigenpal verification queues list
eigenpal verification submit invoice-checks @record.json --file invoice=./invoice.pdf
# The output of a finished run
eigenpal verification submit-run invoice-checks <run>
# The corrected record is in result.data
eigenpal verification get <task> --wait --timeout 2h
eigenpal verification evidence <task> result --out ./evidence/
\`\`\`

A record is \`{"data": {...}}\`, with optional evidence in \`fields\` by JSON pointer; the output of an extractor fits as
it is. Submitting again with the same \`--idempotency-key\` and record returns the same task. You can pull only what
your own account submitted. Deciding, assigning a task and giving people access to a queue need a person signed in to
Studio, never an API key: open the \`url\` of the queue or the task.
`,
  },
  {
    name: 'release-and-promote',
    title: 'Release and promote',
    markdown: `# Release and promote

A release numbers what is live in an environment. Every workflow and agent of the project gets the number.
The environments of a project and what is live in each are in \`eigenpal status\`.

## Ship a change

1. Edit on a branch, \`eigenpal check\`, commit, \`git push -u origin <branch>\`. Never push to the tracked branch:
   a push there goes live at once, without a release. EigenPal Git refuses it only when your organization's
   release rules do not let you deploy; on GitHub and GitLab only the repository's own branch rules can (\`eigenpal docs read guides/releases\`, "Protect the tracked branch"). A push rejected because the
   branch exists on the server with other commits means the name is taken: switch to a new name, never pull the
   other branch into yours.
2. \`eigenpal release patch --dry-run\` shows the plan: the version, the commits it takes and the request it opens.
   The size is required: \`patch\` for a fix, \`minor\` for a new capability, \`major\` for a breaking change, or an
   exact \`X.Y.Z\`.
3. \`eigenpal release patch --yes\` (only when the user asked) opens the request into the tracked branch, builds the
   branch head (compile, type check, the \`eigenpal check\` rules), merges it once that build passed and the branch
   rules let you, waits until the build is live and tags it. A head that does not build is never merged: the release
   stops with \`build_failed\` and the first error (file and line), the request stays open and what is live does not
   change. The check \`EigenPal / <project>\` (its evals) is shown (\`check\` in the plan and the result), never waited
   for; a pending or failed check does not hold the release. So the build goes live before any eval scores it. On GitHub
   and GitLab the release's evals then score the live build (\`eigenpal releases get <version>\` shows them); on EigenPal
   Git none start by themselves. For scores before it is live,
   run \`eigenpal eval <automation>@<branch>\` on the pushed branch first.
4. Go on with the next change. The release lands your branch with a merge commit where the repository allows one,
   so the branch is in main's history and the next change can go on from it (the next release merges main into it
   first; to take main's commits now, run \`git pull --no-rebase origin main\`). Where the repository allows only
   squash merges, the release says so (\`note\`): the branch's own commits are not in main's history, so start the
   next change from the tracked branch: \`git switch main && git pull && git switch -c <user>/<next>\`.

\`\`\`bash
eigenpal release patch --dry-run
eigenpal release minor --notes "Limit raised to 1,500" --yes
# LIVE says where each release is live
eigenpal releases list
# Commit, build, notes, changed automations, eval scores
eigenpal releases get 1.8.0
\`\`\`

## When release stops

- \`approval_required\` (exit 6): the branch rules leave merging to a person. Do not merge it yourself. Once a person
  merged it (that merge is the approval, whatever the check says), the same \`eigenpal release patch\` on the same
  branch numbers it.
- \`build_failed\` (exit 1): the branch head did not build, so nothing was merged and the request stays open; run
  \`eigenpal check\`, fix it on the same branch, push, release again. Rarely the commit merged on the tracked branch
  fails instead (the message names the tracked branch): fix it on a new branch.
- The tracked branch moved: \`release\` merges it into your branch itself, then lands it (\`waited\` says so;
  \`git pull --no-rebase\` before your next change: plain \`git pull\` stops on "divergent branches" when you
  committed meanwhile). Only a real conflict stops: \`conflict\` (exit 6) with the files; run its
  \`next\`: \`git pull --no-rebase origin <tracked>\`, resolve, commit, \`git push\`, the same \`eigenpal release\` again.
- Two counts, two names: \`status\` says how far your branch is \`behindLive\` (commits live in this environment that
  your branch lacks, counted in this project's folder); the release plan says how far it is \`behindTracked\`
  (commits on the tracked branch your branch lacks, any folder). \`release\` merges those itself.

## Promote and roll back

\`\`\`bash
eigenpal promote 1.8.0 --to <environment> --dry-run
eigenpal promote 1.8.0 --to <environment> --yes
eigenpal rollback --env <environment> --dry-run
\`\`\`

- \`promote\` runs from the first environment, with no sign-in to the target: it opens the request there and ends
  (exit 0, \`note\` gives its check). The plan names the jump (\`jump\`: the version live there now, the new one and
  the releases in between) and the older open request it closes (\`closes\`). Merging that request is the approval,
  a person's step: your part ends there. \`--wait\` follows it until live (exit 3 if nobody merged in time).
- \`rollback\` makes the previous live build live again in one environment.
- \`@live\` means what is live, not the newest release.
`,
  },
];
