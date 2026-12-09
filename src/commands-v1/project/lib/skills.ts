/**
 * `init` and `clone` install the EigenPal agent skill for the coding tools the
 * project uses (CLI_SPEC 2.1, 10): a tool counts when one of its files is in
 * the project folder (`CLAUDE.md`, `.cursor/`, ...). Uses the installer of
 * `eigenpal skill install`, keeping files edited there.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { warning } from '../../../kernel';
import { installSkillInto } from '../../org/lib/skill';
import { TOOLS } from '../../org/lib/skill-tools';

const CLAUDE_PATH = TOOLS.find((tool) => tool.id === 'claude')!.relativePath;

export interface InstalledSkill {
  tool: string;
  /** The skill folder (absolute). */
  path: string;
  /** `already_installed`: the skill was in that folder already (nothing written). */
  state: 'installed' | 'already_installed';
}

/**
 * Install the skill for every tool found in `root`, else in one of `also`
 * (the folder a clone went into, when the project is a subfolder of it).
 */
export function installSkillForTools(root: string, also: string[] = []): InstalledSkill[] {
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
    try {
      const { written } = installSkillInto(path);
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
