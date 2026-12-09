import { defineCommand, LIST_FLAGS } from '../../kernel';
import { skillInstallHandler, skillListHandler, skillUninstallHandler } from './lib/skill';

export const skillInstall = defineCommand({
  path: 'skill install',
  sdk: { local: 'Installs the agent skill files on this machine.' },
  lane: 'O',
  group: 'organization',
  summary: 'Install the EigenPal agent skill for the coding tools in this folder.',
  args: [{ name: 'tool', summary: 'Tool ids (default: the tools found here)', variadic: true }],
  flags: [{ name: 'force', type: 'boolean', summary: 'Overwrite files you edited' }],
  examples: [
    'eigenpal skill install',
    'eigenpal skill install claude cursor',
    'eigenpal skill install codex --force',
  ],
  result: ['installed[]{tool,path,written}', 'skipped[]{tool,path,reason}', 'version', 'changed'],
  exitCodes: { 0: 'installed', 2: 'unknown tool id: eigenpal skill list' },
  confirm: 'reversible',
  seeAlso: ['eigenpal skill list'],
  handler: skillInstallHandler,
});

export const skillUninstall = defineCommand({
  path: 'skill uninstall',
  sdk: { local: 'Removes the agent skill files from this machine.' },
  lane: 'O',
  group: 'organization',
  summary: 'Remove the agent skill from the named tools, or from all with --all.',
  args: [{ name: 'tool', summary: 'Tool ids', variadic: true }],
  flags: [{ name: 'all', type: 'boolean', summary: 'Every tool that has it' }],
  examples: [
    'eigenpal skill uninstall claude',
    'eigenpal skill uninstall claude cursor',
    'eigenpal skill uninstall --all',
  ],
  result: ['removed[]{tool,path,files}', 'changed'],
  exitCodes: { 0: 'removed', 2: 'no tool named: pass tool ids or --all' },
  confirm: 'reversible',
  seeAlso: ['eigenpal skill list'],
  handler: skillUninstallHandler,
});

export const skillList = defineCommand({
  path: 'skill list',
  sdk: { local: 'Lists the agent skill files on this machine.' },
  lane: 'O',
  group: 'organization',
  summary: 'The tools in this folder that have the skill, and its version.',
  flags: [...LIST_FLAGS],
  examples: ['eigenpal skill list', 'eigenpal skill list --json', 'eigenpal skill list --no-json'],
  result: ['items[]{tool,label,path,version,installedAt,edited}', 'nextCursor'],
  exitCodes: { 0: 'listed' },
  confirm: 'read',
  seeAlso: ['eigenpal skill install'],
  handler: skillListHandler,
});

export const skillCommands = [skillInstall, skillUninstall, skillList];
