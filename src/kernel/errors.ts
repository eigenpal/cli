/**
 * The one error catalog (CLI_SPEC 4.5): every failure has a stable code, one
 * exit code and a default hint (always a thing to do). Scripts branch on
 * `code`, never on `message`. Rendered into the docs by `renderErrorCatalog`.
 */
import { CommanderError } from 'commander';
import { getProcessEnv } from '../env';
import { ApiError, HtmlResponseError } from '../lib/client';
import { isConnectionFailure, UnreachableError } from '../lib/format-error';
import type { ExitCode, Lane } from './types';

interface CatalogEntry {
  exitCode: ExitCode;
  hint: string;
  /** When it happens, for the docs. */
  when: string;
}

export const ERROR_CATALOG = {
  // 2: the command line
  usage: {
    exitCode: 2,
    hint: 'Run the command with --help to see its arguments and flags.',
    when: 'The command line does not parse.',
  },
  unknown_command: {
    exitCode: 2,
    hint: 'Run `eigenpal --help` to see every command.',
    when: 'No such command.',
  },
  unknown_flag: {
    exitCode: 2,
    hint: 'Run the command with --help to see its flags.',
    when: 'The command has no such flag.',
  },
  invalid_value: {
    exitCode: 2,
    hint: 'Run the command with --help to see the values it takes.',
    when: 'A flag or argument has a value the command does not take.',
  },
  missing_argument: {
    exitCode: 2,
    hint: 'Run the command with --help to see what it needs.',
    when: 'A required argument or flag is missing.',
  },
  ambiguous_project: {
    exitCode: 2,
    hint: 'Name the project with --project <slug>, or run the command in its clone.',
    when: 'An automation name exists in several projects and no project was named.',
  },
  project_required: {
    exitCode: 2,
    hint: 'Pass --project <slug>, or run the command inside a linked project folder.',
    when: 'The command needs a project and the command line names none (no --project, no linked folder).',
  },
  confirmation_required: {
    exitCode: 2,
    hint: 'Read the plan, then run the same command with --yes to apply it (or --dry-run to only see it).',
    when: 'A consequential command ran without a terminal and without --yes, or was declined.',
  },
  // 4: who you are
  not_signed_in: {
    exitCode: 4,
    hint: 'Run `eigenpal auth login`, or set EIGENPAL_API_KEY.',
    when: 'No saved sign-in or API key for this server.',
  },
  key_rejected: {
    exitCode: 4,
    hint: 'The API key was refused. Run `eigenpal auth login` to save a new one.',
    when: 'The server refused the API key (HTTP 401).',
  },
  forbidden: {
    exitCode: 4,
    hint: 'Ask an organization admin for access.',
    when: 'Signed in, but not allowed (HTTP 403).',
  },
  wrong_server: {
    exitCode: 4,
    hint: 'Sign in to that server with `eigenpal auth login --base-url <url>`, or pick its profile with --profile.',
    when: 'The saved key belongs to another server than the one asked for.',
  },
  key_for_other_project: {
    exitCode: 4,
    hint: 'Leave out --project, or sign in with a key for that project or an organization-wide key.',
    when: 'A project API key was asked to act on another project.',
  },
  // 4 also: an eval that checked nothing (F13, Timur): stop and make the automation gradable first
  not_checked: {
    exitCode: 4,
    hint: 'Add an evaluator (next[0] names the file and the two calls) or an example, then run the eval again.',
    when: 'An eval graded nothing: the automation has no evaluator, no examples, or none in what was evaluated (@live, a branch preview or a release). The examples that ran are in `result`.',
  },
  // 5: the thing does not exist here
  not_found: {
    exitCode: 5,
    hint: 'Check the name with the matching `list` command.',
    when: 'The project, automation, run or other record does not exist here (HTTP 404).',
  },
  not_a_project: {
    exitCode: 5,
    hint: 'Run it inside a project folder, or run `eigenpal clone <project>` first.',
    when: 'The folder is not an EigenPal project.',
  },
  not_linked: {
    exitCode: 5,
    hint: 'Run `eigenpal link` in this folder.',
    when: 'The project folder is not linked to a project on the server.',
  },
  not_in_release: {
    exitCode: 5,
    hint: 'See what the release holds with `eigenpal releases get <version>`.',
    when: 'The release does not contain the automation named.',
  },
  no_match: {
    exitCode: 5,
    hint: 'See the releases with `eigenpal releases list`.',
    when: 'No release that is not withdrawn matches the version range.',
  },
  // 6: the state does not allow it yet
  uncommitted_changes: {
    exitCode: 6,
    hint: 'Commit your changes with `git commit`, then run the command again.',
    when: 'The working tree has uncommitted changes.',
  },
  branch_diverged: {
    exitCode: 6,
    hint: "The branch on the server has commits yours lacks: it is someone else's work under that name. Pick another branch name (`git switch -c <name>`, `git push -u origin <name>`), or rebase on it if it is yours.",
    when: 'The branch of the same name on the server has commits that your branch does not have.',
  },
  unpushed_commits: {
    exitCode: 6,
    hint: 'Run `git push`, then run the command again.',
    when: 'The branch has commits that are not on the server.',
  },
  behind_live: {
    exitCode: 6,
    hint: 'Merge the tracked branch into yours (`git pull --no-rebase origin <tracked>`), `git push`, then run the command again.',
    when: 'What is live has commits this branch does not have, and they were not merged in automatically.',
  },
  conflict: {
    exitCode: 6,
    hint: 'It changed at the same time. Get it again, then retry.',
    when: 'The server refused a change that conflicts with another (HTTP 409).',
  },
  // Promotion routes (`eigenpal routes`, Settings > Promotion)
  location_taken: {
    exitCode: 6,
    hint: 'Pick a folder no other route uses in that repository and environment (`eigenpal routes list`).',
    when: 'Another route already uses that folder of the repository in that environment.',
  },
  branch_taken: {
    exitCode: 6,
    hint: 'Give each environment its own branch of a repository (`eigenpal routes list`).',
    when: 'That branch of the repository belongs to another environment.',
  },
  route_in_use: {
    exitCode: 6,
    hint: "Archive the projects at the route's location here first.",
    when: "Projects live at the route's location in this environment.",
  },
  routes_locked: {
    exitCode: 6,
    hint: 'Routes are set in the installation settings here (promotion.routes); change them there.',
    when: 'The installation settings set routesInApp: false.',
  },
  route_from_config: {
    exitCode: 6,
    hint: 'This route is set in the installation settings; change it there.',
    when: 'The route comes from the installation settings, not the app.',
  },
  environments_not_set_up: {
    exitCode: 6,
    hint: 'Add environments.<next environment> ({ repo, branch, path }) to eigenpal.config.ts, commit and push; or promote it in Studio, which asks for the branch and commits it for you.',
    when: 'The project runs only in the first environment: its eigenpal.config.ts does not say where it lives in the next one.',
  },
  environments_invalid: {
    exitCode: 6,
    hint: 'Run `eigenpal check`: it names the setting under environments in eigenpal.config.ts that does not fit. Fix it, commit and push.',
    when: "The project's eigenpal.config.ts environments do not fit the server's environments.",
  },
  target_branch_missing: {
    exitCode: 6,
    hint: "Run `eigenpal promote --create-branch` to let EigenPal create it from the target repository's default branch, or ask your Git admin to create it, then promote again.",
    when: "The branch the project's eigenpal.config.ts names in the target environment does not exist yet, and --create-branch was not given.",
  },
  branch_create_refused: {
    exitCode: 6,
    hint: 'Ask your Git admin to create the branch, or to let the credential create branches there (no protected-branch rule or ruleset may restrict it), then promote again.',
    when: "The Git host refused to create the target environment's branch with the sending environment's credential.",
  },
  route_missing: {
    exitCode: 6,
    hint: 'See the routes with `eigenpal routes list`; an admin adds one under Settings > Promotion.',
    when: "No promotion route's location holds the project here.",
  },
  invalid_route: {
    exitCode: 1,
    hint: 'Fix the field named in issues in the --config document, then run the command again.',
    when: 'The route document is not valid.',
  },
  not_live: {
    exitCode: 6,
    hint: 'Wait until the build is live (`eigenpal status`), then retry.',
    when: 'The commit or automation is not live here yet.',
  },
  not_released: {
    exitCode: 6,
    hint: 'Make a release first with `eigenpal release`.',
    when: 'There is no release to act on.',
  },
  not_latest_release: {
    exitCode: 6,
    hint: 'Promote the latest release (`eigenpal promote` without a version), or make a new release first with `eigenpal release`.',
    when: 'The release named is not the latest release of the environment; only that one is promoted.',
  },
  check_not_passed: {
    exitCode: 6,
    hint: 'Read the verification on the request (`eigenpal status`), fix the cause, release again and promote the new release.',
    when: "The receiving environment's verification of a promotion request failed (promote --wait).",
  },
  approval_required: {
    exitCode: 6,
    hint: 'Ask a reviewer to approve the request at its URL, then run the command again.',
    when: 'A person must approve first (a protected branch or a promotion request).',
  },
  sign_in_required: {
    exitCode: 6,
    hint: 'Whoever asked for it first signs in to EigenPal again, or somebody else runs the command.',
    when: 'A release or promotion waits: with single sign-on, whoever asked for it has to sign in again.',
  },
  environment_read_only: {
    exitCode: 6,
    hint: 'Edit in the first environment of the project, then promote.',
    when: 'Source can only change in the first environment.',
  },
  already_exists: {
    exitCode: 6,
    hint: 'Pick another name, or act on the existing one.',
    when: 'Something with that name exists already.',
  },
  git_lfs_missing: {
    exitCode: 6,
    hint: 'Install Git LFS (`brew install git-lfs` on macOS, `sudo apt install git-lfs` on Debian or Ubuntu), then run `git lfs install`.',
    when: 'The project has dataset files and git-lfs is not installed.',
  },
  dependencies_missing: {
    exitCode: 6,
    hint: 'Run `npm install` in the project folder, then run the command again.',
    when: "The project's dependencies (package.json) are not installed in its folder.",
  },
  // 1: it ran and failed
  run_failed: {
    exitCode: 1,
    hint: 'See the failing step with `eigenpal runs get <run> --full`.',
    when: 'The run finished as failed.',
  },
  eval_failed: {
    exitCode: 1,
    hint: 'See the failed examples with `eigenpal experiments get <experiment> --failed`.',
    when: 'One or more examples failed.',
  },
  check_failed: {
    exitCode: 1,
    hint: 'Fix the errors listed, then run `eigenpal check` again.',
    when: '`check` found errors, or the project does not install or build on this machine.',
  },
  git_failed: {
    exitCode: 1,
    hint: 'Run the git command in the message yourself to see what is wrong (git config, GIT_* environment variables, the repository), fix it, then run the command again.',
    when: 'A git command in the project folder failed, so the CLI stopped instead of guessing.',
  },
  build_failed: {
    exitCode: 1,
    hint: 'Run `eigenpal check` to see what does not build.',
    when: 'The server could not build the project.',
  },
  validation_failed: {
    exitCode: 1,
    hint: 'Fix the fields listed in issues, then retry.',
    when: 'The server refused the request as invalid (HTTP 400 or 422).',
  },
  insufficient_credits: {
    exitCode: 1,
    hint: 'Nothing was started. An owner or admin can see the plan and its credits in Settings > Billing.',
    when: 'The organization has no credits left (HTTP 402).',
  },
  server_error: {
    exitCode: 1,
    hint: 'Try again in a moment. If it keeps failing, contact EigenPal support with the request id.',
    when: 'The server failed (HTTP 500, or a 5xx other than 502, 503 and 504).',
  },
  server_unavailable: {
    exitCode: 1,
    hint: 'The server is restarting or overloaded. Wait a minute, then run the command again; a run or experiment it started keeps going.',
    when: 'The server answered HTTP 502, 503 or 504 (often a web page from its load balancer) for longer than a wait could ride out.',
  },
  network: {
    exitCode: 1,
    hint: 'Check the server URL and your connection with `eigenpal status`.',
    when: 'The server could not be reached.',
  },
  rate_limited: {
    exitCode: 1,
    hint: 'Wait a moment, then retry.',
    when: 'Too many requests (HTTP 429), after the CLI retried.',
  },
  not_implemented: {
    exitCode: 1,
    hint: 'This command is not built yet in this preview of CLI 1.0.',
    when: 'The command is declared but its handler is not built yet.',
  },
  internal: {
    exitCode: 1,
    hint: 'This is a bug in the EigenPal CLI. Report it with the command you ran.',
    when: 'An unexpected error inside the CLI.',
  },
  // 3: started, not finished
  timeout: {
    exitCode: 3,
    hint: 'It is still going. Run the command in `next` to keep following it.',
    when: 'A wait ran out before the outcome was known.',
  },
  outcome_unknown: {
    exitCode: 3,
    hint: 'Run the command in `next` to see how it ended.',
    when: 'It was started, but following it failed.',
  },
  interrupted: {
    exitCode: 130,
    hint: 'A started run keeps running; follow it with the command in `next`.',
    when: 'Interrupted with Ctrl+C.',
  },
} as const satisfies Record<string, CatalogEntry>;

export type ErrorCode = keyof typeof ERROR_CATALOG;

export interface Issue {
  field: string | null;
  message: string;
  code: string | null;
}

export interface CliErrorOptions {
  hint?: string;
  next?: string[];
  issues?: Issue[];
  status?: number | null;
  requestId?: string | null;
  docs?: string | null;
  /** Extra keys of the error document (`plan` and `applied` for confirmation_required). */
  data?: Record<string, unknown>;
  /** Lines a person sees under the message and hint (not in JSON), such as the examples of an eval. */
  detail?: string;
  cause?: unknown;
}

export class CliError extends Error {
  readonly code: ErrorCode;
  readonly hint: string;
  readonly next: string[];
  readonly issues: Issue[];
  readonly status: number | null;
  readonly requestId: string | null;
  readonly docs: string | null;
  readonly data: Record<string, unknown>;
  readonly detail: string | null;

  constructor(code: ErrorCode, message: string, options: CliErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'CliError';
    this.code = code;
    this.hint = options.hint ?? ERROR_CATALOG[code].hint;
    this.next = options.next ?? [];
    this.issues = options.issues ?? [];
    this.status = options.status ?? null;
    this.requestId = options.requestId ?? null;
    this.docs = options.docs ?? null;
    this.data = options.data ?? {};
    this.detail = options.detail ?? null;
  }

  get exitCode(): ExitCode {
    return ERROR_CATALOG[this.code].exitCode;
  }

  /** The `{ error: { ... } }` document of CLI_SPEC 4.5. */
  toEnvelope(): { error: Record<string, unknown> } {
    return {
      error: {
        code: this.code,
        message: this.message,
        hint: this.hint,
        next: this.next,
        exitCode: this.exitCode,
        status: this.status,
        requestId: this.requestId,
        issues: this.issues,
        docs: this.docs,
        ...this.data,
      },
    };
  }
}

/** The handler of a declared command its lane has not built yet. */
export function notImplemented(path: string, lane: Lane): CliError {
  return new CliError('not_implemented', `\`eigenpal ${path}\` is not built yet (lane ${lane}).`);
}

function isCatalogCode(code: unknown): code is ErrorCode {
  return typeof code === 'string' && Object.hasOwn(ERROR_CATALOG, code);
}

function issuesOf(body: Record<string, unknown>): Issue[] {
  const raw = Array.isArray(body.issues) ? body.issues : [];
  return raw
    .filter((issue): issue is Record<string, unknown> => !!issue && typeof issue === 'object')
    .map((issue) => {
      const path = Array.isArray(issue.path) ? issue.path.join('.') : issue.path;
      const field =
        typeof issue.field === 'string' ? issue.field : typeof path === 'string' ? path : null;
      return {
        field: field || null,
        message: typeof issue.message === 'string' ? issue.message : String(issue.message ?? ''),
        code: typeof issue.code === 'string' ? issue.code : null,
      };
    });
}

/** The catalog code for an HTTP status (CLI_SPEC 4.5). */
export function codeForStatus(status: number): ErrorCode {
  if (status === 401) return 'key_rejected';
  if (status === 402) return 'insufficient_credits';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 400 || status === 422) return 'validation_failed';
  if (status === 429) return 'rate_limited';
  if (status === 502 || status === 503 || status === 504) return 'server_unavailable';
  if (status >= 500) return 'server_error';
  return 'validation_failed';
}

/**
 * A server error response as a CliError. Reads the 1.0 envelope
 * `{ code, message, hint, issues, requestId }`.
 */
export function fromApiError(err: ApiError): CliError {
  const body =
    typeof err.body === 'object' && err.body !== null ? (err.body as Record<string, unknown>) : {};
  const serverCode = typeof body.code === 'string' ? body.code : undefined;
  if (serverCode === 'ambiguous_project') return ambiguousFromServer(body, err);
  const code = isCatalogCode(serverCode) ? serverCode : codeForStatus(err.status);
  const issues = issuesOf(body);
  let message =
    (typeof body.message === 'string' && body.message) ||
    issues[0]?.message ||
    (typeof err.body === 'string' && err.body.length < 300 && err.body) ||
    `The server answered HTTP ${err.status}.`;
  const requestId = typeof body.requestId === 'string' ? body.requestId : null;
  let hint = typeof body.hint === 'string' && body.hint ? body.hint : undefined;
  // The server's general words for these two are for an HTTP client: a header to read, a header to send.
  // A full storage quota is a 429 too, without a time to wait: its own hint stays.
  if (err.retryAfterSeconds !== undefined && code === 'rate_limited')
    hint = `Wait ${err.retryAfterSeconds}s, then retry.`;
  else if (code === 'rate_limited' && hint?.includes('Retry-After header')) hint = undefined;
  if (code === 'key_rejected') {
    message = 'The server refused the API key.';
    const signIn =
      'Run `eigenpal auth login` to save a new one (with `--base-url <server>` for a self-hosted EigenPal).';
    hint = getProcessEnv().EIGENPAL_API_KEY
      ? `${signIn} EIGENPAL_API_KEY is set, and its key is used unless you pass --profile: put a valid key there, or unset it.`
      : signIn;
  }
  // Fields a route adds at the top level (`request` on approval_required, `build` on build_failed).
  // `error` and `details` come only from routes outside the public contract: never copied on.
  const known = new Set([
    'code',
    'message',
    'hint',
    'issues',
    'requestId',
    'ok',
    'error',
    'details',
  ]);
  const data = Object.fromEntries(Object.entries(body).filter(([key]) => !known.has(key)));
  return new CliError(code, message, {
    hint,
    issues,
    status: err.status,
    requestId,
    data,
    cause: err,
  });
}

/**
 * An automation name several projects use, with no project named: exit 2,
 * the candidates as `<project>/<automation>`. The kernel fills `next` with
 * the command again, once per project, with `--project <slug>`.
 */
export function ambiguousProject(
  name: string,
  projects: string[],
  options: Pick<CliErrorOptions, 'status' | 'requestId' | 'cause'> = {}
): CliError {
  const candidates = projects.map((project) => `${project}/${name}`);
  return new CliError(
    'ambiguous_project',
    `${name} exists in several projects: ${candidates.join(', ')}. Name the project.`,
    { ...options, data: { candidates, projects } }
  );
}

/** The server's 409 `ambiguous_project` (`x is ambiguous: it exists in the projects a, b. ...`). */
function ambiguousFromServer(body: Record<string, unknown>, err: ApiError): CliError {
  const message = typeof body.message === 'string' ? body.message : '';
  const listed = Array.isArray(body.projects)
    ? body.projects.filter((p): p is string => typeof p === 'string')
    : [];
  const projects = listed.length
    ? listed
    : (/in the projects (.+?)\./.exec(message)?.[1] ?? '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
  const name = /^(\S+) is ambiguous/.exec(message)?.[1] ?? 'The automation';
  return ambiguousProject(name, projects, {
    status: err.status,
    requestId: typeof body.requestId === 'string' ? body.requestId : null,
    cause: err,
  });
}

/** Any thrown value as a CliError: the kernel prints every failure through this. */
export function toCliError(err: unknown): CliError {
  if (err instanceof CliError) return err;
  if (err instanceof ApiError) return fromApiError(err);
  if (err instanceof HtmlResponseError) {
    if (err.status >= 500)
      return new CliError('server_unavailable', err.message, { status: err.status, cause: err });
    if (err.status === 404)
      return new CliError('not_found', err.message, {
        status: 404,
        hint: 'Either this address is not an EigenPal server (check --base-url, EIGENPAL_BASE_URL or the saved sign-in), or the path is wrong: see the API reference (`eigenpal docs search api`). The OpenAPI document is GET /api/openapi.json.',
        cause: err,
      });
    return new CliError('network', err.message, {
      hint: 'Check the server URL (--base-url or the profile): it answered with a web page, not the API.',
      cause: err,
    });
  }
  if (err instanceof UnreachableError)
    return new CliError('network', err.message, { hint: err.hint, cause: err });
  // The project does not build or install. Its message may quote npm's output (`ECONNREFUSED` of a package
  // registry), which is not about the EigenPal server. Told by its name, so the compiler is not loaded here.
  if (err instanceof Error && err.name === 'WorkflowSourceError')
    return new CliError('check_failed', err.message, { cause: err });
  if (isConnectionFailure(err))
    return new CliError(
      'network',
      `Could not reach the server: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    );
  if (err instanceof CommanderError) return new CliError('usage', err.message, { cause: err });
  if (err instanceof Error && err.name === 'UsageError')
    return new CliError('usage', err.message, { cause: err });
  return new CliError('internal', err instanceof Error ? err.message : String(err), { cause: err });
}

/** The catalog as Markdown, for the docs. */
export function renderErrorCatalog(): string {
  const rows = Object.entries(ERROR_CATALOG).map(
    ([code, entry]) => `| \`${code}\` | ${entry.exitCode} | ${entry.when} | ${entry.hint} |`
  );
  return ['| Code | Exit | When | Hint |', '| --- | --- | --- | --- |', ...rows].join('\n');
}
