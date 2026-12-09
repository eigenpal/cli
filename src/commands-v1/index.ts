/**
 * The CLI 1.0 command table. Each lane owns its folder; this file only
 * collects them. The order here is the order of `eigenpal --help`.
 */
import type { CommandDef } from '../kernel/types';
import { datasetCommands } from './datasets';
import { lifecycleCommands } from './lifecycle';
import { orgCommands } from './org';
import { projectCommands } from './project';
import { runCommands } from './runs';

let table: CommandDef[] | undefined;

/** Every command. Lazy so `org/completion.ts` can import it. */
export function allCommands(): CommandDef[] {
  table ??= [
    ...projectCommands,
    ...runCommands,
    ...lifecycleCommands,
    ...datasetCommands,
    ...orgCommands,
  ];
  return table;
}
