# eigenpal status

Who and where you are, what differs from live, and each environment.

Outside a clone it uses the project named by --project, else the only project you can open (warning project_assumed), and lists the projects you can open; next is `cd <folder>` for each clone below this folder, then `eigenpal clone <slug>` for each project. A failed promotion check or an environment problem is state of that environment (environments[].request.check, environments[].problem), not a problem of this folder. local.aheadOfLive counts only the commits that touch this project's folder (a repository can hold several projects); local.gitLfs is true when the project's .gitattributes stores dataset files with Git LFS (Git LFS must then be installed: problem git_lfs_missing). local.differsFromLive is true when this project's folder differs from the live commit, false when it is the same (also when only other projects' folders of the repository differ: note says so), null when it cannot tell. auth.profile is there only for a saved sign-in (auth.source profile; env is EIGENPAL_API_KEY); auth.keyScope is organization (the key opens every project you can) or project (auth.keyProject names it); auth.role is your organization role, null for a key without a member (or a server that does not say). environments[].profile is the saved profile whose URL is that environment's, null when none is saved (commands with --env <name> still reach it with this sign-in). previews lists the branch previews: each pushed branch other than the production branch that changes this project builds one, which runs as <automation>@<branch> once its state is ready; a branch merged into the production branch drops out. What the latest production build and the build of the branch checked out here warned about is in warnings (code build_warning). An open request into an environment (environments[].request) is merged by a person in the Git host, never by EigenPal: request.approval says so.

```text
eigenpal status
```

## Examples

```bash
eigenpal status
eigenpal status --env staging
eigenpal status --project finance-ops
```

## Output

JSON with `--json`, automatic when stdout is not a terminal:

```text
{ cli, server{url,reachable}, auth{source,profile,user,organization,role,keyId,keyScope,keyProject,modules}, project{slug,id,repository,path,trackedBranch,url,queues} (queues from the most recent successful production build when visible), local{branch,commit,uncommitted,unpushed,aheadOfLive,behindLive,differsFromLive,gitLfs}, live{environment,commit,release,buildId,at} (environment: the one of this server, null when not one of environments[]), goingLive{commit,buildId,status} (nothing is live yet and the first build is on its way: waiting (not started yet, buildId null), queued, running or activating; it goes live without a release when it finishes), environments[]{name,url,repository,branch,path,release,profile,request{release,state,check,url,approval},problem} (repository, branch and path: where the project lives there), environmentsFrom (project: the project's eigenpal.config.ts `environments`; installation: a promotion route of the server's settings, read for one more release; null: not promoted), previews[]{branch,commit,state,automations,problem} (state: ready, building, waiting_for_slot or failed; run one with <automation>@<branch>), projects[]{slug,id,url}, problems[]{code,message,hint}, note, next[] }
```

## Exit codes

| Code | Meaning                                           |
| ---- | ------------------------------------------------- |
| 0    | shown (also when signed out: auth is null)        |
| 1    | the server could not be reached: check --base-url |

Reads only; never asks.

See also: `eigenpal automations list`, `eigenpal releases list`.

Global flags (`--json`, `--yes`, `--project`, `--env` and others): `eigenpal docs read cli/global-flags`.
