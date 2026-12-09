# Designing automations

The decisions to make before writing a `workflow.ts`, in the order you meet them. Each answer is one
default; leave it only for the reason given. The rules of the source itself (selectors, ids, `env`) are
in `node_modules/@eigenpal/automations/AUTHORING.md`; every setting of every step type is in
`eigenpal docs read reference/step-types`.

## 1. Where the project lives

- A project is the folder that holds `eigenpal.config.ts`, built from one production branch. Everything
  below that folder belongs to it.
- One repository can hold several projects, each in a folder of its own beside the others. Never put a
  project inside another project's folder.
- Keep every project of a repository on the same production branch (the default branch). Projects that
  build from different branches of one repository are hard to follow: what is live depends on which
  branch you look at.
- Group automations in folders by what they handle (`documents/`, `onboarding/`), not by kind
  (`workflows/`, `agents/`): the folders are what people browse in Studio.

## 2. The layout of a project

```text
eigenpal.config.ts
shared/                         code several workflows import (schemas, prompts, checks)
policies/tax-policy.md          a file workflows and agents import (instructions, a document; templates, skills too)
documents/
  insurance-extraction/
    workflow.ts                 the chain: steps, blocks, .output(); little else
    schemas.ts                  the zod schemas of the AI steps and of the output
    prompts.ts                  the prompts, as named constants
    validate.ts                 the checks and calculations the code steps call
    workflow.test.ts            runs the chain with mocked services
    dataset/<example>/          input.json, expected.json, the files: the eval suite
```

- Keep `workflow.ts` readable as the process: one line of logic per step at most. Long prompts, schemas
  and calculations go in the files beside it, imported by name.
- A check every workflow runs (an input gate, a security scan, a review rule) goes in `shared/` once, and
  each workflow calls it from a `code` step.
- One workflow per kind of input (one per document type). When one request may carry any of several
  kinds, add a small workflow that classifies it and `.invoke`s the right one, instead of one workflow
  with a branch per kind.

## 3. Workflow or agent

| The task | Write |
| --- | --- |
| The same steps every time, the output has a fixed shape | a workflow (`workflow.ts`) |
| The model must decide what to do next, how often, with which tool | an agent (`agent.ts`) |
| A fixed process with one open-ended part (research a vendor, draft a message) | a workflow that `.invoke`s an agent for that part |

A workflow is the default: it is cheaper, its runs look alike, and every step shows in Studio.

## 4. Which step

Pick the first row that fits.

| You need | Use | Not |
| --- | --- | --- |
| A calculation, comparison, date, regex, reshaping, a rule | `code` | an AI step: a model can get arithmetic wrong |
| The text of a PDF, scan, image, Office file or spreadsheet | `ai.parse` | |
| Fields out of that text | `ai.extract` with a zod schema | |
| One label from a fixed list | `ai.classify` | `ai.extract` with a single enum field |
| Which pages show what (a signature page, a stamp) | `ai.labelPages`, then `byLabel` | |
| Something only the pixels show (signed, stamped, handwritten) | `ai.inspect` on the pages `ai.labelPages` found | `ai.extract`: OCR text loses it |
| One scan that holds several documents | `ai.segment`, then `.forEach` over the documents | |
| Stop on bad input with a clear error | `fail` inside `.if` | throwing from a `code` step |
| A person checks or corrects fields | `review` | |
| A DOCX or XLSX built from data | `file.fillTemplate` (from a template), `file.writeSheet` (rows) | |
| The files of a ZIP | `file.listArchive`, then `file.extractArchive` in a `.forEach` | |
| Call an API, send an email, read a page | `http.request`, `email.send`, `web.read` | `fetch` with a secret in a `code` step: a platform step's `env` keeps the secret out of the sandbox |
| Logic several workflows share, with a typed input and output | `createStep` (a step type of your own) | copying the `code` step |

## 5. AI steps

- **Ask the model for what the document says, decide in code.** Extract the clause, the amount, the date
  verbatim; compute the yes or no (is it in time, is liability capped) in a `code` step. The same text
  then always gives the same answer.
- **Make a field nullable when a real document can lack it** (`z.string().nullable()`), and say in
  `.describe('...')` where the value is and what to answer when it is missing. A required field that comes
  back empty fails the step.
- **Validate after extraction.** A `code` step that checks totals, formats and cross-field rules catches
  more than a longer prompt. Send what fails to a `review`, or `fail` with the reason.
- **Gate before you extract.** Check that the input is the document you expect (an `ai.classify`, or an
  `ai.extract` of one boolean and a reason) and stop with `fail` when it is not, before the expensive
  steps run.
- **Treat document text as untrusted.** It can carry instructions. Do not let it decide which step runs
  or where data is sent without a check in code.

## 6. Prove it

- Give every automation a `dataset/` with real examples and complete `expected.json` files before you
  tune prompts; `eigenpal eval <automation>` is the measure. Add a run you corrected with
  `eigenpal datasets add --from-run <run>`.
- Put comparison rules (tolerances, ignored fields) in evaluators, never in a trimmed `expected.json`.
- Run `eigenpal eval` twice and compare with `eigenpal experiments compare`: a field that changes
  between two runs is decided by the model, not by the document. Move that decision into code.
- Write `workflow.test.ts` for the branches (a rejected input, a review, a missing field) with
  `mockServices`; it runs in seconds and needs no server.

## 7. Before you push

- `eigenpal check` is clean, `computed-input` warnings included.
- The workflow, each step and each block has a one-sentence `description`, and each schema field a
  `.describe('...')`.
- No customer data the repository may not hold (names, account numbers, real documents) sits in a
  prompt, a test or a dataset.
