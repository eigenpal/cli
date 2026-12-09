import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeServer, type FakeServer } from '../../kernel/testing';
import { resolveDoc } from './lib/docs';

let server: FakeServer;
afterEach(() => server?.close());

const CLAUDE = join('.claude', 'skills', 'eigenpal');

describe('skill', () => {
  test('install defaults to Claude Code, is idempotent, and list shows it', async () => {
    server = fakeServer({});
    const first = await server.run(['skill', 'install']);
    expect(first.exitCode).toBe(0);
    const doc = first.json<{
      installed: Array<{ tool: string; written: number }>;
      changed: boolean;
    }>();
    expect(doc.changed).toBe(true);
    expect(doc.installed[0]!.tool).toBe('claude');
    expect(doc.installed[0]!.written).toBeGreaterThan(0);
    expect(existsSync(join(server.cwd, CLAUDE, 'SKILL.md'))).toBe(true);

    const again = await server.run(['skill', 'install']);
    expect(again.json()).toMatchObject({
      changed: false,
      installed: [{ tool: 'claude', written: 0 }],
      skipped: [],
    });

    const listed = await server.run(['skill', 'list']);
    expect(listed.exitCode).toBe(0);
    expect(listed.json()).toMatchObject({
      items: [{ tool: 'claude', path: CLAUDE, edited: false }],
      nextCursor: null,
    });
  });

  test('installs for the tools it finds in the folder', async () => {
    server = fakeServer({});
    mkdirSync(join(server.cwd, '.cursor'));
    const r = await server.run(['skill', 'install']);
    expect(r.json<{ installed: Array<{ tool: string }> }>().installed.map((i) => i.tool)).toEqual([
      'cursor',
    ]);
  });

  test('keeps a file you edited unless --force', async () => {
    server = fakeServer({});
    await server.run(['skill', 'install', 'codex']);
    const skill = join(server.cwd, '.agents', 'skills', 'eigenpal', 'SKILL.md');
    appendFileSync(skill, '\nmy note\n');
    const kept = await server.run(['skill', 'install', 'codex']);
    expect(kept.json()).toMatchObject({
      changed: false,
      skipped: [{ tool: 'codex', path: join('.agents', 'skills', 'eigenpal', 'SKILL.md') }],
    });
    expect(readFileSync(skill, 'utf8')).toContain('my note');
    expect((await server.run(['skill', 'list'])).json()).toMatchObject({
      items: [{ edited: true }],
    });
    const forced = await server.run(['skill', 'install', 'codex', '--force']);
    expect(forced.json()).toMatchObject({ changed: true, skipped: [] });
    expect(readFileSync(skill, 'utf8')).not.toContain('my note');
  });

  test('an unknown tool id exits 2', async () => {
    server = fakeServer({});
    const r = await server.run(['skill', 'install', 'vim']);
    expect(r.exitCode).toBe(2);
    expect(r.json<{ error: { hint: string } }>().error.hint).toContain('claude');
  });

  test('uninstall needs tool ids or --all, then removes the files', async () => {
    server = fakeServer({});
    await server.run(['skill', 'install', 'claude', 'gemini']);
    const bare = await server.run(['skill', 'uninstall']);
    expect(bare.exitCode).toBe(2);
    const one = await server.run(['skill', 'uninstall', 'gemini']);
    expect(one.exitCode).toBe(0);
    expect(one.json()).toMatchObject({ changed: true, removed: [{ tool: 'gemini' }] });
    expect(existsSync(join(server.cwd, '.gemini', 'skills', 'eigenpal'))).toBe(false);
    const all = await server.run(['skill', 'uninstall', '--all']);
    expect(all.json()).toMatchObject({ removed: [{ tool: 'claude' }] });
    expect((await server.run(['skill', 'list'])).json()).toEqual({
      items: [],
      nextCursor: null,
      warnings: [],
    });
  });

  test('SKILL.md stays lean and every topic it sends the agent to exists', () => {
    const skill = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skill', 'SKILL.md'),
      'utf8'
    );
    const body = skill.replace(/^---\n[\s\S]*?\n---\n/, '');
    expect(body.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(1500);
    // `cli/<command>` is a pattern, not a topic.
    const topics = [...body.matchAll(/eigenpal docs read ([a-z0-9/-]+)(.)/g)]
      .filter((m) => m[2] !== '<')
      .map((m) => m[1]!);
    expect(topics.length).toBeGreaterThan(5);
    for (const topic of topics) expect(resolveDoc(topic).topic).toBe(topic);
  });
});
