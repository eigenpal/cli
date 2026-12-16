# __NAME__

Parse and extract payment fields, then have a person confirm the total and the IBAN.

This project was created with `eigenpal init --starter review-critical-fields` and
`@eigenpal/automations` __EIGENPAL_VERSION__. Edit `payments/review-critical-fields/workflow.ts`.
The folder `review-critical-fields` gives the workflow its name. In Studio it appears under `payments`.

```sh
npm install
npx eigenpal auth login
npx eigenpal check              # the workflow rules, the type check and the bundle
npx eigenpal automations get review-critical-fields   # inputs, output and an example run command
npx eigenpal run review-critical-fields ./invoice.pdf
```

`eigenpal run` uploads the working tree as a draft and runs it on your instance; nothing runs on your
machine. `npm run dev` keeps Studio in sync while you edit. To make a change live, commit it on a branch,
`git push -u origin <branch>`, then `npx eigenpal release patch` (it merges the branch, waits until it is live
and tags it; `minor` or `major` for bigger changes).

To start this workflow from email or a webhook, run `npx eigenpal docs read guides/triggers`.
Use `inputMapping` to match the workflow's input schema. Only a live deployment receives events.

See AGENTS.md for the rules a coding assistant follows here, and the step reference in the EigenPal
docs for every step type.
