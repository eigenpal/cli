/**
 * The command table as a commander tree. The kernel parses with one leaf at
 * a time (`run.ts`); this whole tree is for tooling that walks commander
 * (`getCliHelpStructure`, the docs generator).
 */
import { Command, Option } from 'commander';
import { GLOBAL_FLAGS } from './define';
import { buildTree, flagLabel, type TreeNode } from './tree';
import type { CommandDef, FlagDef } from './types';

function option(flag: FlagDef): Option {
  const label =
    flag.type === 'boolean'
      ? flagLabel({ ...flag, short: undefined })
      : `--${flag.name} ${flag.value ?? `<${flag.name}>`}`;
  return new Option(flag.short ? `-${flag.short}, ${label}` : label, flag.summary);
}

export function buildCommanderProgram(commands: readonly CommandDef[]): Command {
  const program = new Command('eigenpal').description('EigenPal CLI');
  for (const flag of GLOBAL_FLAGS) program.addOption(option(flag));
  const visit = (node: TreeNode, parent: Command) => {
    for (const child of node.children.values()) {
      const def = child.command;
      const cmd = new Command(child.name);
      if (def) {
        cmd.description(def.summary);
        for (const arg of def.args ?? [])
          cmd.argument(
            arg.required
              ? `<${arg.name}${arg.variadic ? '...' : ''}>`
              : `[${arg.name}${arg.variadic ? '...' : ''}]`,
            arg.summary
          );
        for (const flag of def.flags ?? []) cmd.addOption(option(flag));
      }
      const hidden = def
        ? Boolean(def.hidden)
        : [...child.children.values()].every((c) => c.command?.hidden);
      parent.addCommand(cmd, hidden ? { hidden: true } : {});
      visit(child, cmd);
    }
  };
  visit(buildTree(commands), program);
  return program;
}
