# eigenpal automations

The workflows, agents, parsers and extractors of a project: what is in this folder, or what is live, and what one of them takes and returns.

| Command                                                    | What it does                                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `eigenpal automations list`                                | The automations of the project and their state against live.                      |
| `eigenpal automations get [<project>/]<automation>[@live]` | An automation: inputs, output schema, variables, dataset and a ready run command. |

## eigenpal automations list

The automations of the project and their state against live.

In a project folder it lists the local source: state is new, changed, same, removed or does_not_build against the tracked branch. With --live, or outside a project, it lists what is live (source live). examples is counted from the dataset folders of the source, so it is null when listing what is live or a removed automation, and a number (0 included) otherwise.

```text
eigenpal automations list
```

### Examples

```bash
eigenpal automations list
eigenpal automations list --live
eigenpal automations list --project finance-ops --live
```

### Flags

| Flag               | Meaning                                   |
| ------------------ | ----------------------------------------- |
| `--live`           | What is live, not what is in this folder  |
| `--limit <n>`      | How many items (default 30, at most 100)  |
| `--cursor <token>` | Continue a list where the last page ended |
| `--all`            | Follow every page (up to 10,000 items)    |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ project, source, comparedWith (local: the ref state compares with, origin/main), items[]{name,kind (workflow, agent, parser or extractor),path,state,examples,error}, queues[]{name,path} (local: the project's verification queues, which never run), nextCursor }
```

### Exit codes

| Code | Meaning                                               |
| ---- | ----------------------------------------------------- |
| 0    | listed                                                |
| 4    | not signed in (only with --live): eigenpal auth login |
| 5    | not in a project: pass --project or cd into one       |

Reads only; never asks.

See also: `eigenpal automations get <automation>`, `eigenpal run <automation>`.

## eigenpal automations get

An automation: inputs, output schema, variables, dataset and a ready run command.

An automation is a folder, so there is no create or delete: add or remove the folder and commit.

```text
eigenpal automations get [<project>/]<automation>[@live]
```

### Examples

```bash
eigenpal automations get payment-review
eigenpal automations get finance/payment-review
eigenpal automations get invoice-extraction@live
eigenpal automations get lending/loan-review
```

### Arguments

| Argument     | Meaning                                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| `automation` | Name, path or id; <project>/<automation> for another project. @live for what is live, not the local source (required) |

### Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ name, kind, path (its folder, relative to the project folder), dir (that folder on disk, absolute; null for what is live), source, inputs[]{name,type,required,file,default,values,description}, outputSchema, variables[]{name,defined,scope}, dataset{examples,names,counted ('clone' when @live counted the examples of this clone)}, evaluator (true when eval can grade it: .defineEvaluator in its source; null when the server does not say), example, exampleJson, url, note }
```

### Exit codes

| Code | Meaning                                         |
| ---- | ----------------------------------------------- |
| 0    | shown                                           |
| 1    | the local source does not build: eigenpal check |
| 5    | no such automation: eigenpal automations list   |

Reads only; never asks.

See also: `eigenpal run <automation>`, `eigenpal automations list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
