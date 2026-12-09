/** The command table as a tree of words, and the help groups of CLI_SPEC section 2. */
import { GLOBAL_FLAGS } from './define';
import type { CommandDef, CommandGroup, FlagDef } from './types';

export interface TreeNode {
  name: string;
  path: string[];
  command?: CommandDef;
  children: Map<string, TreeNode>;
}

export function buildTree(commands: readonly CommandDef[]): TreeNode {
  const root: TreeNode = { name: 'eigenpal', path: [], children: new Map() };
  for (const command of commands) {
    let node = root;
    const words = command.path.split(' ');
    words.forEach((word, i) => {
      let child = node.children.get(word);
      if (!child) {
        child = { name: word, path: words.slice(0, i + 1), children: new Map() };
        node.children.set(word, child);
      }
      node = child;
    });
    if (node.command) throw new Error(`Two commands declare the path "${command.path}".`);
    if (node.children.size) throw new Error(`"${command.path}" is both a command and a group.`);
    node.command = command;
  }
  return root;
}

/** The child for a typed word: `ls` is `list` on every noun (CLI_SPEC 3). */
export function childFor(node: TreeNode, word: string): TreeNode | undefined {
  return node.children.get(word) ?? (word === 'ls' ? node.children.get('list') : undefined);
}

export function visibleChildren(node: TreeNode): TreeNode[] {
  return [...node.children.values()].filter((child) => !isHidden(child));
}

export function isHidden(node: TreeNode): boolean {
  if (node.command) return Boolean(node.command.hidden);
  return [...node.children.values()].every(isHidden);
}

export function leaves(node: TreeNode): CommandDef[] {
  if (node.command) return [node.command];
  return [...node.children.values()].flatMap(leaves);
}

export const GROUP_TITLES: Record<CommandGroup, string> = {
  project: 'Project verbs (act on the project in this folder)',
  records: 'Records',
  organization: 'Organization and reference',
};

/** Every flag a command accepts: its own, then the global ones. */
export function allFlags(command: CommandDef): FlagDef[] {
  return [...(command.flags ?? []), ...GLOBAL_FLAGS];
}

export function camel(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/** The synopsis after the path: `<run> [path...]`. */
export function synopsis(command: CommandDef): string {
  if (command.usage !== undefined) return command.usage;
  return (command.args ?? [])
    .map((a) => {
      const inner = `${a.name}${a.variadic ? '...' : ''}`;
      return a.required ? `<${inner}>` : `[${inner}]`;
    })
    .join(' ');
}

/** How a flag reads in help: `--out <path>`, `--no-wait`, `-y, --yes`. */
export function flagLabel(flag: FlagDef): string {
  const long =
    flag.type === 'boolean'
      ? flag.default === true
        ? `--no-${flag.name}`
        : `--${flag.name}`
      : `--${flag.name} ${flag.value ?? `<${flag.name}>`}`;
  return flag.short ? `-${flag.short}, ${long}` : long;
}
