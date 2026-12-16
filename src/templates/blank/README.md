# __NAME__

A one-step workflow to start from.

This project was created with `eigenpal init --starter blank` and
`@eigenpal/automations` __EIGENPAL_VERSION__. Edit `pass-through/workflow.ts`.
The folder `pass-through` gives the workflow its name.

```sh
npm install
npx eigenpal auth login
npx eigenpal check              # the workflow rules, the type check and the bundle
npx eigenpal automations get pass-through   # inputs, output and an example run command
npx eigenpal run pass-through --input text="Hello, EigenPal."
```

`eigenpal run` uploads the working tree as a draft and runs it on your instance; nothing runs on your
machine. `npm run dev` keeps Studio in sync while you edit. To make a change live, commit it on a branch,
`git push -u origin <branch>`, then `npx eigenpal release patch` (it merges the branch, waits until it is live
and tags it; `minor` or `major` for bigger changes).

Each eval case is a folder in `pass-through/dataset/` (`input.json`, `expected.json`); run them with
`npx eigenpal eval pass-through`. Keep complete expected outputs there and put comparison rules in the workflow's evaluators (`.defineEvaluator`).

To start this workflow from email or a webhook, run `npx eigenpal docs read guides/triggers`.
Use `inputMapping` to match the workflow's input schema. Only a live deployment receives events.

See AGENTS.md for the rules a coding assistant follows here, and the step reference in the EigenPal
docs for every step type.
