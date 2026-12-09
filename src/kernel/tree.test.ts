/**
 * The guard against drift: the declared table must equal the checked-in copy
 * of CLI_SPEC section 2 (`tree.spec.txt`). Adding or renaming a command or a
 * flag means changing the spec copy in the same commit.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allCommands } from '../commands-v1';
import { runInProcess } from './testing';
import { treeListing } from './tree-listing';

const SPEC = readFileSync(join(import.meta.dir, 'tree.spec.txt'), 'utf8');

describe('the command tree', () => {
  test('equals the checked-in copy of CLI_SPEC section 2', () => {
    expect(treeListing(allCommands())).toBe(SPEC);
  });

  test('`eigenpal --help --json` lists exactly the commands of the spec copy', async () => {
    const r = await runInProcess(['--help', '--json']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<{ commands: Array<{ path: string; flags: Array<{ name: string }> }> }>();
    const fromHelp = doc.commands.map((c) => c.path).sort();
    const fromSpec = SPEC.trim()
      .split('\n')
      .map((line) => line.replace(/^\(hidden\) /, '').split(/ [<[]| {2}/)[0]!)
      .sort();
    expect(fromHelp).toEqual(fromSpec);
  });
});
