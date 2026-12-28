# The CLI 1.0 kernel: a guide for lanes

The command line is one declarative table (`src/commands-v1/`). The kernel
(`src/kernel/`) turns it into the parser, `--help`, `eigenpal --help --json`,
shell completion and the docs pages, and owns the output contract, the error
catalog, confirmation, pagination, waiting and sign-in resolution. Lanes write
handlers. The design is `CLI_SPEC.md` (sections 2 to 9 and 16); when this
guide and the spec disagree, the spec wins and the kernel is the bug.

## Who owns what

| Lane              | Files                                                                                                                                                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P (project verbs) | `src/commands-v1/project/*.ts`: `init`, `clone`, `link`, `status`, `check`, `types`, `dev`, `automations list`, `automations get`                                                                                     |
| R (runs)          | `src/commands-v1/runs/*.ts`: `run`, `eval`, `runs *`, `experiments *`                                                                                                                                                 |
| L (lifecycle)     | `src/commands-v1/lifecycle/*.ts`: `release`, `promote`, `rollback`, `releases *`                                                                                                                                      |
| O (organization)  | `src/commands-v1/org/*.ts` except `completion.ts` and `auth git-credential` (kernel): `reviews`, `variables`, `projects`, `models`, `email-servers`, `anonymize`, `anonymize-batches`, `auth`, `docs`, `skill`, `api` |
| D (datasets)      | `src/commands-v1/datasets/*.ts`: `datasets add`, `datasets reviews *`                                                                                                                                                 |
| K (kernel)        | `src/kernel/*`, `src/commands-v1/index.ts`, `org/completion.ts`, `src/cli.ts`                                                                                                                                         |

Touch only your files. A new shared helper goes in your own folder (for
example `src/commands-v1/runs/lib/`); if two lanes need it, write it in yours
and say so in your lane log, the lead moves it.

**The tree is frozen.** `src/kernel/tree.spec.txt` is the checked-in copy of
CLI_SPEC section 2. Adding, renaming or removing a command or a flag means
changing that file in the same commit, and the change must match the spec
(`bun test src/kernel/tree.test.ts` fails otherwise). Changing a summary,
example, result key or exit-code text is free.

## A handler

Every declared command starts with `handler: pending('<lane>')` (exit 1,
`not_implemented`). Replace it:

```ts
import {
  CliError,
  defineCommand,
  emitList,
  LIST_FLAGS,
  cursorSource,
  paginate,
  resolveContext,
} from '../../kernel';

export const runsList = defineCommand({
  path: 'runs list',
  // ...declaration as it is...
  handler: async (ctx) => {
    const { client } = await resolveContext(ctx);
    const page = await paginate(
      ctx,
      cursorSource(async ({ limit, cursor }) => {
        const body = (await client.get('/v1/runs', {
          limit: String(limit),
          ...(cursor ? { cursor } : {}),
          ...(ctx.flags.automation ? { automation: String(ctx.flags.automation) } : {}),
        })) as { data: Run[]; nextCursor: string | null };
        return { items: body.data.map(compactRun), nextCursor: body.nextCursor };
      })
    );
    emitList(page, {
      noun: 'runs',
      columns: [
        { key: 'id', header: 'RUN' },
        { key: 'status', header: 'STATUS' },
        { key: 'automation', header: 'AUTOMATION' },
      ],
    });
  },
});
```

What the handler gets (`HandlerContext`):

- `ctx.args`: positional arguments by camelCase name (`args.otherRun`); variadic ones are arrays.
- `ctx.flags`: the command's flags by camelCase name, with the declared `default`
  applied; repeatable flags are arrays (empty when not given); `number` flags are
  numbers; `duration` flags are milliseconds.
- Booleans: every boolean accepts `--x` and `--no-x` (CLI_SPEC 3). Declare the
  positive name only and set `default`; help shows the form that changes it.
  `NO_WAIT` (default true, shown as `--no-wait`) and `WAIT` (default false) are
  the shared ones: read `ctx.flags.wait`.
- `ctx.global`: `json`, `yes`, `quiet`, `project`, `env`, `profile`, `baseUrl`.
  Never declare these (the contract test refuses `json`, `yes`, `base-url` and
  the others on a command).
- `run` takes inputs only through `--input`: `parseInputFlag(ctx.flags.input as string[])`
  (pairs and documents, CLI_SPEC 2.1). There are no undeclared flags: an unknown flag is
  `unknown_flag` on every command (on `run` its `next` is the `--input <name>=<value>` form).
- Text values take `@file` (a file) and `-` (stdin) everywhere: read them with `readValue`.
  No `--*-file` flags.

Never call `process.exit`, `console.log` or `process.stdout.write`. Old library
code that does still works (the kernel captures `console.log` and counts the
bytes), but its output then breaks the one-document rule: wrap or replace it.

## Output (CLI_SPEC 4)

JSON mode is on with `--json`, or when stdout is not a terminal; off with
`--no-json` or `EIGENPAL_OUTPUT=human`. Content commands (`content: true`:
`docs read`, `runs logs`, `completion`, `api`, `dev`) print as they are unless
`--json` is passed explicitly. Call exactly one of these, once (a second call
throws `internal`):

| Helper                                                  | For                               | JSON                                        | Human                                             |
| ------------------------------------------------------- | --------------------------------- | ------------------------------------------- | ------------------------------------------------- |
| `emitList(page, { noun, columns })`                     | every `list`                      | `{ items, nextCursor }`                     | table + `30 of 214 runs · next: --cursor <token>` |
| `emitRecord(record, { title?, fields? })`               | every `get`                       | the record                                  | `label  value` block, then sections               |
| `emitChange(record, { changed, message, url?, next? })` | a change                          | record + `changed` (+ `next`)               | `✓ message`, URL, `Next: ...`                     |
| `emitStarted(record, { next?, timedOut? })`             | `run`, `eval`, `promote` ...      | record (+ `next`)                           | block; `timedOut` exits 3                         |
| `emit(value, human?)`                                   | anything else (`status`, `check`) | the value                                   | `human(value)` or a block                         |
| `emitContent(text, json?)`                              | content commands                  | `{ content }` or `json`, only with `--json` | the text                                          |
| `emitLine(value)`                                       | `dev`, `run --jsonl`              | one JSON line per call                      | same                                              |

Or return a value from the handler: the kernel emits it with `emit`.

Rules lanes own: camelCase keys, ISO timestamps, `...Ms` durations, `id` and
`url` on every record, and `null` never missing: `withNulls(record, ['error',
'review', 'version'])`. Use `setExitCode(1)` when a result is printed but the
outcome is bad (a run shown that failed is better as `throw new
CliError('run_failed', ...)` after printing nothing; pick one per command and
say it in the exit codes of the declaration).

Progress and warnings: `progress(text)` (stderr; silent with `-q`),
`warning(code, text)`, `waitingLine(text)` (one updating line, only on a
terminal). Agents often read stdout and stderr merged, so in JSON mode stderr
stays empty unless it is a terminal: every JSON document carries
`warnings: [{ code, message }]` (always, `[]` when none; on `run --jsonl` the
last line), progress is dropped, and any stray stderr write (old library code,
`console.error`) becomes a warning with code `note`. Warn before you emit.
The one exception (F11): a wait (`waitFor` with `describe`, `withPipedWait`
around one long request) that runs over 10s writes `waiting: <describe>` as one
plain stderr line, then every 30s, so an agent with a short tool window sees it
is alive. Never with `-q`, never on stdout. A request without an answer for 10s
says so in the same way, on a terminal too (`sayingWhenUnanswered`, around every
request of `ApiClient`); inside a `withPipedWait` it stays quiet.

## Errors (CLI_SPEC 4.5, 5)

`throw new CliError(code, message, { hint?, next?, issues?, data? })`. The code
comes from the catalog in `errors.ts` (code, exit code, default hint); add a
code there only with the lead. The kernel prints the envelope
`{ error: { code, message, hint, next, exitCode, status, requestId, issues, docs } }`
on stdout in JSON mode (plus `warnings`), and `✗ message` on stderr only when
stderr is a terminal; for a person `✗ message` and the hint on stderr.

Anything else thrown is mapped by `toCliError`: an `ApiError` from
`src/lib/client.ts` by the server's `code` (when it is in the catalog), else by
status (401 `key_rejected`, 403 `forbidden`, 404 `not_found`, 409 `conflict`,
400/422 `validation_failed`, 429 `rate_limited`, 5xx `server_error`), with the
server's `message`, `hint`, `issues` and `requestId` (1.0 envelope, today's
`{ issues, hint }` and legacy `{ error, details }` all read). A fetch that never
reached the server is `network`; anything unknown is `internal` (exit 1). So in
most handlers: let `ApiError` through and only catch what deserves a better
message (`not_found` with the right `list` command in the hint).

## Confirmation (CLI_SPEC 7)

Consequential commands (`confirm: 'consequential'`, plus `link --force` and
`api` with a method other than GET, which are declared `reversible` and call
`confirm` for those cases) declare `DRY_RUN` and do:

```ts
if (!(await confirm(ctx, { summary: `Release ${slug} ${version}`, version, commits }))) return;
// ...do it, then emitChange(...)
```

`--dry-run` prints `{ plan, applied: false }` and returns false (exit 0).
`--yes` returns true. A terminal asks `(y/N)`. No terminal and no `--yes`
throws `confirmation_required` (exit 2) whose error carries `plan` and
`applied: false`. Build the plan from real server state (call the server's
dry run when it has one), before asking.

## Pagination (CLI_SPEC 6)

`paginate(ctx, source)` reads `--limit` (default 30, at most 100), `--cursor`,
`--all` (up to 10,000, warns where it stopped) and returns
`{ items, nextCursor, total }`. Sources: `cursorSource(({ limit, cursor }) =>
{ items, nextCursor })` for server lists (`{ data, nextCursor }`), and
`offsetSource(({ limit, offset }) => { items, total? | hasMore? })` for lists
the CLI holds or merges itself. The kernel cursor is opaque either way.

## Waiting (`--wait`, `--timeout`, exit 3)

```ts
const { value, timedOut } = await waitFor({
  poll: () => client.get(`/v1/runs/${id}`) as Promise<Run>,
  done: (run) => FINAL.has(run.status),
  timeoutMs: timeoutOf(ctx), // --timeout, default 30m
  describe: (run, ms) => `${run.status} ${Math.round(ms / 1000)}s`,
});
emitStarted(view(value), { timedOut, next: timedOut ? [`eigenpal runs get ${id} --wait`] : [] });
```

A wait that runs out prints the record with its current status and `next`,
and exits 3. With `--no-wait` print the record with `next` and exit 0.

## Server, sign-in and project (CLI_SPEC 8)

`await resolveContext(ctx, { needProject?: boolean, preferProject?: boolean, signIn?: boolean })` returns
`{ client, config, baseUrl, profile, signInSource, project, link, root, keyProject }`:

- `client` is the existing `ApiClient` (`src/lib/client.ts`) for the resolved
  server and key, with `project` set for project-scoped paths.
- Sign-in order: `--base-url`, `--profile`, `--env` (the environment's URL from
  the project's chain, then the saved profile for that URL), `EIGENPAL_API_KEY`
  (+ `EIGENPAL_BASE_URL`), `EIGENPAL_PROFILE`, the linked folder's server, the
  active profile. A key only goes to the server it was saved for
  (`wrong_server`); a URL from the link or the server only picks among saved
  profiles.
- Project order: `--project`, `EIGENPAL_PROJECT`, the link, the EigenPal Git
  origin, a project of the same GitHub or GitLab repository, the key's project,
  the only project you can open; else `project_required` with the slugs in the
  hint. A project key asked for another project: `key_for_other_project`.
  The last steps (key, repository, only project) run with `needProject` or
  `preferProject` (record commands: scoped when it is clear, else none) and
  for `--env`; picking the only project adds the warning `project_assumed`.
- `--env`: `environmentUrl(client, project, name)` reads `environments[].url`
  from `GET /v1/projects/{id}/status`.
- `signIn: false` resolves only the folder (local commands: `check`, `types`).

## Hints (CLI_SPEC 3 and 16)

Unknown commands and flags are answered by `hints.ts` (exit 2, `next` holds
the corrected command with the caller's arguments). Two hooks for lanes:

- `hintProbes.automationExists = (name) => ...` (lane R): so `eigenpal run list`
  hints `runs list` only when the project has no automation called `list`.
- Value-level hints that need the server or the input schema (`run --<x>` that
  is not an input, `--input` text that is neither a pair nor a document,
  `rollback <name>` where `<name>` is a project environment other than
  dev/staging/prod) are the handler's: throw `CliError('usage' | 'unknown_flag',
..., { hint, next })` with the wording of CLI_SPEC 16.

## Testing

Run commands in-process with `runInProcess` from `src/kernel/testing.ts`:

```ts
import { runInProcess } from '../../kernel/testing';
const r = await runInProcess(['runs', 'list', '--limit', '5'], {
  env: { EIGENPAL_API_KEY: key, EIGENPAL_BASE_URL: server.url },
  tty: false, // piped: JSON mode
});
expect(r.exitCode).toBe(0);
expect(r.json()).toMatchObject({ items: [], nextCursor: null });
```

It captures stdout, stderr and the exit code, sets `process.env` for the call,
fakes the terminals, and turns a stray `process.exit` into the exit code. Pass
`commands: [myCommand]` to test one declaration.

The server is `fakeServer(routes)` from the same file: exact routes by
`'GET /v1/runs'` (no `/api`, no query) and pattern routes with
`server.on(method, path | RegExp, route)`. A route returns a JSON value,
`{ status, body, headers }`, a `Response` (`reply(status, body)`), or
`undefined` to fall through; anything unrouted is a 1.0 `not_found`. It records
`server.calls` (method, path, query, parsed body, authorization), answers the
sign-in check, and `server.run(argv)` runs the CLI against it in a throwaway
HOME and folder (`doc()` reads stdout with the server URL replaced, for
snapshots). One test file at a time: `bun test src/commands-v1/runs/runs.test.ts`.
Tests for one lane live in that lane's folder.

## Library code handlers share

| Need                                         | Where                                                                                                 |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| HTTP client, 429 retry, project scoping      | `src/lib/client.ts`                                                                                   |
| Credentials and profiles                     | `src/lib/credentials.ts`, `src/lib/config.ts` (the sign-in and project come from `resolveContext`)    |
| Link file, project root, origin              | `src/lib/project.ts`, `src/lib/link.ts`, `src/lib/git.ts`                                             |
| Project check, typecheck, local automations  | `src/lib/check-project.ts`, `src/lib/typecheck.ts`, `src/lib/local-automations.ts`                    |
| Automation inputs, run form data, run events | `src/lib/automation-inputs.ts`, `src/commands-v1/runs/lib/run-form-data.ts`, `src/lib/run-events.ts`  |
| Dev session and drafts                       | `src/lib/dev-session.ts`, `src/lib/dev-draft.ts`                                                      |
| Reviews, email servers                       | `src/lib/reviews-cli.ts`                                                                              |
| init, git sign-in, agent definitions         | `src/commands-v1/project/lib/{scaffold,remote}.ts`, `src/lib/source-git.ts`, `src/lib/agent-build.ts` |
| auth, skill, docs                            | `src/commands-v1/org/lib/{auth,skill-tools,docs}.ts`                                                  |

The 0.x command modules are deleted (07e7876bf); `git show 07e7876bf^:<path>`
brings one back for reference. Import functions, never `register*` commander code.

## No hidden commands

Every command is in help, docs and completion (`tree.test.ts` refuses a
hidden one). `auth git-credential` is the Git credential helper `clone`,
`link` and `init` configure. The agent
sandbox runs no CLI: `packages/agent/src/sandbox/source-install.ts` clones and
installs the pinned source with plain git.

## Server routes (lane S)

The shapes are in `LANE_CLI_S.md` (quality-review folder). The error envelope
of S5 is read by `fromApiError`; extra top-level fields of a refusal (`request`
on `approval_required`, `build` on `build_failed`) land in the error document
and in `err.data` of the `CliError`. Codes S sends that are not in the catalog
(`tag_exists`, `project_archived`, `too_large`, ...) fall back to the status
code's catalog entry; ask the lead to add one to the catalog when a script
needs to branch on it.
