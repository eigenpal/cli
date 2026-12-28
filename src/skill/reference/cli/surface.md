# eigenpal CLI surface

Every `eigenpal` command. Run `eigenpal <command> --help` for one of them, or `eigenpal --help --json` for the whole tree as one document.

## Project verbs (act on the project in this folder)

```text
eigenpal init [name]
eigenpal starters list
eigenpal clone <project>
eigenpal link [project]
eigenpal projects create [name]
eigenpal status
eigenpal check [automation...]
eigenpal setup
eigenpal dev
eigenpal upgrade
eigenpal run [<project>/]<automation>[@<version|range|live|branch|commit>] [file]
eigenpal eval <automation>[@<version|range|live|branch|commit>]
eigenpal release <patch|minor|major|X.Y.Z>
eigenpal promote [version]
eigenpal rollback [version]
```

## Records

```text
eigenpal automations list
eigenpal automations get [<project>/]<automation>[@live]
eigenpal runs list
eigenpal runs get <run>
eigenpal runs logs <run>
eigenpal runs download <run> [path...]
eigenpal runs evidence <run>
eigenpal runs cancel <run>
eigenpal runs rerun <run>[@<version|range|live|original>]
eigenpal runs compare <run> <other-run>
eigenpal experiments list
eigenpal experiments get <experiment>
eigenpal experiments compare <experiment> <other-experiment>
eigenpal experiments cancel <experiment>
eigenpal releases list
eigenpal releases get <version>
eigenpal releases withdraw <version>
eigenpal releases restore <version>
eigenpal datasets add
eigenpal datasets reviews create <automation>
eigenpal datasets reviews list
eigenpal datasets reviews get <review>
eigenpal datasets reviews comment <review> <example>
eigenpal datasets reviews close <review>
eigenpal reviews list
eigenpal reviews get <task>
eigenpal reviews set <task> <path> <value|@file|->
eigenpal reviews approve <task>
eigenpal reviews reject <task>
eigenpal reviews download <task> <file>
eigenpal verification queues list
eigenpal verification submit <queue> <record|@file|->
eigenpal verification submit-run <queue> <run>
eigenpal verification get <task>
eigenpal verification download <task> <file>
eigenpal verification evidence <task> <source|result>
eigenpal variables list
eigenpal variables set <NAME> [value|@file|-]
eigenpal variables delete <NAME>
eigenpal webhooks get <automation>
eigenpal webhooks rotate <automation>
eigenpal webhooks revoke <automation>
eigenpal webhooks signing-secret set <automation> [@file|-]
eigenpal webhooks signing-secret clear <automation>
eigenpal webhooks verify-token set <automation> [@file|-]
eigenpal webhooks verify-token clear <automation>
```

## Organization and reference

```text
eigenpal projects list
eigenpal models list
eigenpal email-servers list
eigenpal email-servers get <server>
eigenpal email-servers set <name>
eigenpal email-servers test <server>
eigenpal email-servers delete <server>
eigenpal anonymize <path...>
eigenpal anonymize-batches list
eigenpal anonymize-batches get <batch>
eigenpal anonymize-batches add <batch> <path...>
eigenpal anonymize-batches download <batch>
eigenpal anonymize-batches rerun <batch> <document>
eigenpal anonymize-batches delete <batch>
eigenpal routes list
eigenpal routes get <route>
eigenpal routes set <name>
eigenpal routes delete <route>
eigenpal auth login
eigenpal auth logout [profile]
eigenpal auth list
eigenpal auth use <profile>
eigenpal auth git-credential [operation]
eigenpal docs list [prefix]
eigenpal docs search <query...>
eigenpal docs read <topic>
eigenpal skill install [tool...]
eigenpal skill uninstall [tool...]
eigenpal skill list
eigenpal api <METHOD> <path>
eigenpal completion <shell>
```
