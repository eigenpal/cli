# __NAME__

Parse and extract an invoice, then pause for a person only on the fields the model is unsure of.

This project was created with `eigenpal init --starter review-low-confidence` and
`@eigenpal/automations` __EIGENPAL_VERSION__. Edit `invoices/review-low-confidence/workflow.ts`.
The folder `review-low-confidence` gives the workflow its name. In Studio it appears under `invoices`.

```sh
npm install
npx eigenpal auth login
npx eigenpal check              # the workflow rules, the type check and the bundle
npx eigenpal automations get review-low-confidence   # inputs, output and an example run command
npx eigenpal run review-low-confidence ./invoice.pdf
```

`eigenpal run` uploads the working tree as a draft and runs it on your instance; nothing runs on your
machine. `npm run dev` keeps Studio in sync while you edit. To make a change live, commit it on a branch,
`git push -u origin <branch>`, then `npx eigenpal release patch` (it merges the branch, waits until it is live
and tags it; `minor` or `major` for bigger changes).

To start this workflow from email or a webhook, run `npx eigenpal docs read guides/triggers`.
Use `inputMapping` to match the workflow's input schema. Only a live deployment receives events.

See AGENTS.md for the rules a coding assistant follows here, and the step reference in the EigenPal
docs for every step type.
