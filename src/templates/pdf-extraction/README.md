# __NAME__

Parse a PDF or image, then extract invoice fields against a schema.

This project was created with `eigenpal init --starter pdf-extraction` and
`@eigenpal/automations` __EIGENPAL_VERSION__. Edit `invoices/extract-invoice/workflow.ts`.
The folder `extract-invoice` gives the workflow its name. In Studio it appears under `invoices`.

```sh
npm install
npx eigenpal auth login
npx eigenpal check              # the workflow rules, the type check and the bundle
npx eigenpal automations get extract-invoice   # inputs, output and an example run command
npx eigenpal run extract-invoice ./invoice.pdf
```

`eigenpal run` uploads the working tree as a draft and runs it on your instance; nothing runs on your
machine. `npm run dev` keeps Studio in sync while you edit. To make a change live, commit it on a branch,
`git push -u origin <branch>`, then `npx eigenpal release patch` (it merges the branch, waits until it is live
and tags it; `minor` or `major` for bigger changes).

To evaluate it, add an example folder `invoices/extract-invoice/dataset/<name>/`: a synthetic invoice
under `input/document/` (Git LFS), an `input.json` that names it as `{ "$file": "input/document/<file>" }`,
and the complete `expected.json`. The `dataset/` folder is the eval suite: its examples run with
`npx eigenpal eval extract-invoice` and on pull requests.

To start this workflow from email or a webhook, run `npx eigenpal docs read guides/triggers`.
Use `inputMapping` to match the workflow's input schema. Only a live deployment receives events.

See AGENTS.md for the rules a coding assistant follows here, and the step reference in the EigenPal
docs for every step type.
