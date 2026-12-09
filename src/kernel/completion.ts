/** Shell completion (bash, zsh, fish), generated from the command table. */
import { GLOBAL_FLAGS } from './define';
import { buildTree, visibleChildren, type TreeNode } from './tree';
import type { CommandDef } from './types';

interface Entry {
  path: string[];
  words: string[];
  flags: string[];
}

function entries(commands: readonly CommandDef[]): Entry[] {
  const out: Entry[] = [];
  const globals = GLOBAL_FLAGS.flatMap((f) => [
    `--${f.name}`,
    ...(f.type === 'boolean' ? [`--no-${f.name}`] : []),
  ]);
  const visit = (node: TreeNode) => {
    const flags = node.command
      ? [
          ...(node.command.flags ?? [])
            .filter((f) => !f.hidden)
            .flatMap((f) =>
              f.type === 'boolean' ? [`--${f.name}`, `--no-${f.name}`] : [`--${f.name}`]
            ),
          ...globals,
          '--help',
        ]
      : ['--help'];
    out.push({ path: node.path, words: visibleChildren(node).map((c) => c.name), flags });
    visibleChildren(node).forEach(visit);
  };
  visit(buildTree(commands));
  out[0]!.flags = ['--help', '--version'];
  return out;
}

function bash(list: Entry[]): string {
  const cases = list
    .map((e) => `    "${e.path.join(' ')}") opts="${[...e.words, ...e.flags].join(' ')}" ;;`)
    .join('\n');
  return `# bash completion for eigenpal
# Install: eigenpal completion bash > /usr/local/etc/bash_completion.d/eigenpal
_eigenpal() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" path="" w opts
  local i
  for ((i = 1; i < COMP_CWORD; i++)); do
    w="\${COMP_WORDS[i]}"
    [[ "$w" == -* ]] && continue
    case "$(_eigenpal_opts "\${path:+$path }$w")" in
      "") break ;;
      *) path="\${path:+$path }$w" ;;
    esac
  done
  opts="$(_eigenpal_opts "$path")"
  COMPREPLY=($(compgen -W "$opts" -- "$cur"))
}
_eigenpal_opts() {
  local opts=""
  case "$1" in
${cases}
  esac
  printf '%s' "$opts"
}
complete -F _eigenpal eigenpal
`;
}

function zsh(list: Entry[]): string {
  const cases = list
    .map((e) => `    "${e.path.join(' ')}") opts=(${[...e.words, ...e.flags].join(' ')}) ;;`)
    .join('\n');
  return `#compdef eigenpal
# zsh completion for eigenpal
# Install: eigenpal completion zsh > "\${fpath[1]}/_eigenpal" && compinit
_eigenpal() {
  local path="" w next
  local -a opts
  for w in "\${(@)words[2,CURRENT-1]}"; do
    [[ "$w" == -* ]] && continue
    next="\${path:+$path }$w"
    _eigenpal_opts "$next"
    (( \${#opts} )) || break
    path="$next"
  done
  _eigenpal_opts "$path"
  compadd -- "\${opts[@]}"
}
_eigenpal_opts() {
  opts=()
  case "$1" in
${cases}
  esac
}
_eigenpal "$@"
`;
}

function fish(list: Entry[]): string {
  const lines = [
    '# fish completion for eigenpal',
    '# Install: eigenpal completion fish > ~/.config/fish/completions/eigenpal.fish',
  ];
  for (const e of list) {
    const condition =
      e.path.length === 0
        ? '__fish_use_subcommand'
        : `__fish_seen_subcommand_from ${e.path[e.path.length - 1]}`;
    for (const word of e.words) lines.push(`complete -c eigenpal -f -n '${condition}' -a ${word}`);
    if (e.path.length)
      for (const flag of e.flags)
        lines.push(`complete -c eigenpal -n '${condition}' -l ${flag.slice(2)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderCompletion(
  commands: readonly CommandDef[],
  shell: 'bash' | 'zsh' | 'fish'
): string {
  const list = entries(commands);
  return shell === 'bash' ? bash(list) : shell === 'zsh' ? zsh(list) : fish(list);
}
