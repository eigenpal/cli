# Add an automation

There is no create command: an automation is a folder with a `workflow.ts` (or an agent folder with an
`agent.ts`) in a clone of the project. Its name is the folder's name; the folders above it are where it shows.

1. In a clone (`eigenpal clone <project>`), make the folder, for example `invoices/invoice-total-check/`.
2. Write `invoices/invoice-total-check/workflow.ts`:

```ts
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
      const difference =
        cents(input.total) - input.lines.reduce((sum, line) => sum + cents(line), 0);
      return { ok: Math.abs(difference) <= 1, difference: difference / 100 };
    },
  })
  .output(({ steps }) => steps.compare);
```

3. `eigenpal check invoice-total-check` checks it the way the server build will. `eigenpal automations list`
   shows it as `new`.
4. `eigenpal run invoice-total-check --input @case.json` runs it as a draft; nothing live changes.
5. Keep the runs that came out right as dataset examples: `eigenpal datasets add --from-run <run>`, then
   `eigenpal eval invoice-total-check`.
6. Commit and push a branch, then `eigenpal release patch` when it is ready (see `eigenpal docs read
cli/release-and-promote`).

Variables a step reads (`env: ['ERP_TOKEN']` on the step) are set with `eigenpal variables set`; a project
value wins over an organization value of the same name.

## Check what the installation supports

Use `eigenpal status` to see the modules available to your organization. Run
`eigenpal check --connected` to check your definitions against that list. For example, an extractor
can use a private parser with Extract alone. Publishing the parser separately also requires Parse.
An agent with a `reviewQueue` needs Verification even though it has no workflow steps.

A `module_disabled` error names the affected file and required module. A `modules_unchecked` warning
means the server did not provide a usable list. Project settings and access are separate checks.

## Rules for the source

```ts
import { createWorkflow, file } from '@eigenpal/automations';
import { z } from 'zod';

const Invoice = z.object({ vendor: z.string(), total: z.number() });

export default createWorkflow({ inputSchema: z.object({ file: file() }) })
  .step({ id: 'parse', type: 'ai.parse', input: ({ input }) => ({ file: input.file }) })
  .step({
    id: 'extract',
    type: 'ai.extract',
    input: ({ steps }) => ({ text: steps.parse.text, schema: Invoice }),
  })
  .output(({ steps }) => steps.extract);
```

- Any folder holding a `workflow.ts` is a workflow and any folder holding an `agent.ts` an agent, at any depth (like
  Next.js routes). A `parser.ts` made with `createParser` is a parser, an `extractor.ts` made with `createExtractor`
  an extractor (both take `files` and run, evaluate and release like a workflow), and a `queue.ts` made with
  `createQueue` a verification queue, which never runs. Any other file of those three names is a plain helper. The folder name is its name (`invoices/acme/workflow.ts` is `acme`; the path `invoices/acme`
  works too). Names are unique in a project. The full guide is `node_modules/@eigenpal/automations/AUTHORING.md`.
- Step ids are plain names; `steps.<id>` is the step's output. Selectors (`input:`, `when:`, `items:`, `.output()`)
  only compute; network calls, time and randomness go in a `code` step (`execute`).
- Step types: `code`, `review`, `wait`, `fail`; `ai.parse`, `ai.extract`, `ai.classify`, `ai.labelPages`,
  `ai.split`, `ai.segment`, `ai.inspect`, `ai.searchFiles`, `ai.describeFigures`; `file.fillTemplate`,
  `file.embedText`, `file.crop`, `file.readSheet`, `file.writeSheet`, `file.listArchive`, `file.extractArchive`,
  `file.merge`; `http.request`, `email.send`, `web.read`. Settings of each: `eigenpal docs read reference/step-types`.
- Blocks: `.if`, `.branch({ cases })`, `.forEach({ concurrency })`, `.parallel({ lanes })`,
  `.invoke({ workflow | agent })`.
- An agent is `createAgent` from `@eigenpal/automations` in `agent.ts`:
  `export default createAgent({ description, instructions, inputSchema, outputSchema })`.
  Every field is optional; the folder is its name, as for a workflow. Its instructions are the `instructions`
  text in `createAgent`, or, when that is left out, an `AGENT.md` next to `agent.ts` (inline text wins; they
  are never joined). Its reviews go to the queue `reviewQueue` names (a `queue.ts` folder of the project); the
  agent itself cannot choose one. A workflow calls it with `.invoke({ id, agent, input })`.
- Schemas are zod, or `jsonSchema({...})` from `@eigenpal/automations` for an agent's plain JSON Schema.
- `timeout` is the longest a whole run may take, in milliseconds, for both kinds; `stepTimeout` is a workflow's
  limit for each step. Both workflows and agents accept `triggers`. Studio (`manual`) and `api` default
  to on. Opt in to `webhook` or `email`. For mail, set `email.aliases` with an address and allowlist,
  then use `emailInputSchema` or map fields and files with `email.inputMapping`.
- Templates, instructions, documents and skills are plain files anywhere in the project, used by importing
  them. A Word or Excel template: `import offerLetter from './offer-letter.docx'`, then `file.fillTemplate` with
  `template: offerLetter`. Placeholders use one pair of braces: Word `{field}`, `{#items}{name}{/items}`;
  Excel `{field}`, `{table:items.name}`. Every AI step and agent takes `instructions`: text, text files (.md,
  .txt, .csv) or a list of both, always read (`instructions: ['Totals only.', style]`). Agents also take
  `files: [policy, summary, check]`, looked up when needed: documents (text, PDF, Word, Excel) and skills
  (`import check from './check/SKILL.md'`, the folder comes along; a skill needs `.withFilesystem()`).
  tsconfig.json needs `"types": ["@eigenpal/automations/files"]`: `eigenpal docs read sdks/automations/files`. Models:
  `eigenpal models list --capability vision`.
- `eigenpal check --fix` writes `eigenpal-env.d.ts`, the types of the project's variables and automations. It is
  generated: commit it with your change (`eigenpal dev` also writes it as automations appear or go).

## Variables and secrets

A step reads a variable it names: `env: ['ERP_TOKEN']` on the step, then `env.ERP_TOKEN`. A step type made with
`createStep` names its variables in its own `createStep({ env })` and reads them in its `execute`; a step that
uses that type lists none. A filesystem agent
names the ones its shell reads the same way, `.withFilesystem({ env: ['ERP_TOKEN'] })`, and gets only those, as
environment variables. Set it on the server:

```bash
eigenpal variables set ERP_TOKEN @token.txt --secret
eigenpal variables set APPROVAL_LIMIT 1500 --no-secret
eigenpal variables list
```

`eigenpal check --connected` reports the ones that are missing. Only released runs read a secret: a draft
(`eigenpal run`, `eval`, `dev`) that needs it is refused until you add `--drafts`, which is for a test or
sandbox credential (`eigenpal docs read concepts/variables`).

## Document parsing

Use `ai.parse` with only `input` first: EigenPal keeps native PDF text and recovers scanned and mixed pages through
the allowed OCR, then vision. Text and Office formats parse locally. Do not add workflow-specific fallback branches.
Read `eigenpal docs read steps/ai/parse` before changing its policy settings, and test native, scanned and mixed
inputs. For spreadsheet columns that mix dates and identifiers, keep cell metadata (`includeCellMetadata: true`)
and pass the whole output to extraction; never guess missing date formats.
