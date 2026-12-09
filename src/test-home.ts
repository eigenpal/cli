/**
 * Test preload (bunfig.toml): every CLI test runs with a throwaway HOME, so
 * no test reads or writes the developer's real login profile
 * (`$XDG_CONFIG_HOME/eigenpal/credentials.json`, else `~/.config/eigenpal/`), whose key could be a project key
 * that makes a command refuse and the test process exit. EIGENPAL_* from the
 * developer's shell are dropped for the same reason; tests that need them
 * set their own.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/* eslint-disable no-process-env -- a test preload sets the test process environment. */

const home = mkdtempSync(join(tmpdir(), 'eigenpal-cli-test-home-'));
process.env.HOME = home;
// The sign-ins file follows HOME in tests (tests point HOME at their own folders).
delete process.env.XDG_CONFIG_HOME;
for (const name of Object.keys(process.env))
  if (name.startsWith('EIGENPAL_')) delete process.env[name];
// Plain output, as on a developer's machine: picocolors turns colors on when CI is set.
process.env.NO_COLOR = '1';
delete process.env.FORCE_COLOR;
process.on('exit', () => rmSync(home, { recursive: true, force: true }));
