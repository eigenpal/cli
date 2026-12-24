/**
 * `init` and `clone` install the EigenPal agent skill for the coding tools the
 * project uses (CLI_SPEC 2.1, 10): a tool counts when one of its files is in
 * the project folder (`CLAUDE.md`, `.cursor/`, ...). Uses the installer of
 * `eigenpal skill install`, keeping files edited there.
 */
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { warning } from '../../../kernel';
import { git } from '../../../lib/git';
import { excludeFromGit } from '../../../lib/git-exclude';
import { installSkillInto } from '../../org/lib/skill';
import { TOOLS } from '../../org/lib/skill-tools';

const CLAUDE_PATH = TOOLS.find((tool) => tool.id === 'claude')!.relativePath;

export interface InstalledSkill {
  tool: string;
  /** The skill folder (absolute). */
  path: string;
  /** `already_installed`: the skill was in that folder already, or the repository holds it (nothing written). */
  state: 'installed' | 'already_installed';
}

/**
 * Install the skill for every tool found in `root`, else in one of `also`
 * (the folder a clone went into, when the project is a subfolder of it).
 *
 * `eigenpal release` refuses a project folder with uncommitted changes, so an install never makes
 * one: a skill the repository tracks is left as it is, and with `untracked` a new one goes into
 * `.git/info/exclude` (for `init` after its first commit, and `clone`).
 */
export function installSkillForTools(
  root: string,
  also: string[] = [],
  { untracked = false }: { untracked?: boolean } = {}
): InstalledSkill[] {
  const dirs = [...new Set([root, ...also])];
  const installed: InstalledSkill[] = [];
  for (const tool of TOOLS) {
    const dir = dirs.find((d) =>
      [tool.relativePath, ...tool.detectPaths].some((path) => existsSync(join(d, path)))
    );
    if (!dir) continue;
    // GitHub Copilot reads project skills from .claude/skills as well as .github/skills
    // (docs.github.com, "Agent skills"): one copy serves both, not a second 300 KB one.
    if (
      tool.id === 'github-copilot' &&
      installed.some((skill) => skill.tool === 'claude' && skill.path === join(dir, CLAUDE_PATH))
    )
      continue;
    const path = join(dir, tool.relativePath);
    if (git(dir, ['ls-files', '--', tool.relativePath]).stdout.trim()) {
      if (checkedOut(path, dir, tool.relativePath))
        installed.push({ tool: tool.id, path, state: 'already_installed' });
      else
        warning(
          'skill_not_installed',
          `The repository holds the EigenPal skill for ${tool.label} in ${path}, but it is not checked out here. Check it out with \`git sparse-checkout add <folder>\`, or \`git restore <folder>\` when it was deleted.`
        );
      continue;
    }
    try {
      const { written } = installSkillInto(path);
      if (untracked)
        excludeFromGit(
          root,
          path,
          'The EigenPal skill for coding agents, installed by the eigenpal CLI'
        );
      installed.push({
        tool: tool.id,
        path,
        state: written > 0 ? 'installed' : 'already_installed',
      });
    } catch (err) {
      warning(
        'skill_not_installed',
        `Could not install the EigenPal skill for ${tool.label}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  return installed;
}

/**
 * Whether the tracked skill in `path` is on disk. A sparse clone of one project of a shared repository
 * leaves the root's skill out: its folder is added to the checkout, so the team's version is used.
 */
function checkedOut(path: string, dir: string, relativePath: string): boolean {
  if (existsSync(path)) return true;
  const prefix = git(dir, ['rev-parse', '--show-prefix']).stdout.trim();
  const top = git(dir, ['rev-parse', '--show-toplevel']).stdout.trim();
  const folder = `${prefix}${relativePath.split(sep).join('/')}`;
  if (git(dir, ['config', '--bool', 'core.sparseCheckout']).stdout.trim() === 'true')
    git(top, ['sparse-checkout', 'add', folder]);
  return existsSync(path);
}
