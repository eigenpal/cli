/**
 * The command tree as text: one line per command, its arguments and its
 * flags. `tree.spec.txt` is the checked-in copy of CLI_SPEC section 2 in this
 * form; `tree.test.ts` compares the two.
 */
import { synopsis } from './tree';
import type { CommandDef, FlagDef } from './types';

function flagText(flag: FlagDef): string {
  if (flag.type === 'boolean') return `--${flag.name}${flag.default === true ? '(on)' : ''}`;
  return `--${flag.name}${flag.repeatable ? '...' : ''}`;
}

export function treeListing(commands: readonly CommandDef[]): string {
  return `${commands
    .map((c) => {
      const flags = (c.flags ?? []).map(flagText).sort();
      const head = `${c.hidden ? '(hidden) ' : ''}${c.path}${synopsis(c) ? ` ${synopsis(c)}` : ''}`;
      return flags.length ? `${head}  ${flags.join(' ')}` : head;
    })
    .sort()
    .join('\n')}\n`;
}
