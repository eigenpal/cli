import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hideInternalBranches } from './internal-branches';

const run = (cwd: string, ...args: string[]) => {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return out.stdout.trim();
};

describe('hideInternalBranches', () => {
  it('stops fetching stored builds and drafts and drops their remote-tracking refs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'internal-branches-'));
    try {
      const source = join(dir, 'source');
      run(dir, 'init', '-q', '-b', 'main', source);
      writeFileSync(join(source, 'a.txt'), 'a');
      run(source, 'add', 'a.txt');
      run(source, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'a');
      for (const branch of ['feature', 'eigenpal-builds/abc', 'eigenpal-dev/someone'])
        run(source, 'branch', branch);
      const remote = join(dir, 'remote.git');
      run(dir, 'clone', '-q', '--bare', source, remote);
      const clone = join(dir, 'clone');
      run(dir, 'clone', '-q', remote, clone);
      const remoteBranches = () => run(clone, 'branch', '-r', '--format=%(refname:short)');

      expect(remoteBranches()).toContain('origin/eigenpal-builds/abc');
      expect(hideInternalBranches(clone, remote)).toBe(true);
      run(clone, 'fetch', '-q', '-p');
      expect(remoteBranches().split('\n').sort()).toEqual([
        'origin',
        'origin/feature',
        'origin/main',
      ]);
      // A second run (another `link`) adds nothing twice.
      expect(hideInternalBranches(clone, remote)).toBe(false);
      // Another remote is left alone.
      expect(hideInternalBranches(clone, join(dir, 'elsewhere.git'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
