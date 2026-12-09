/**
 * `eigenpal skill install|uninstall|list`: the bundled agent skill in the
 * tool folders of this directory (`.claude/skills/eigenpal`, ...). Each
 * install writes `.eigenpal-manifest.json` with the hash of every file, so a
 * file you edited is kept unless `--force`. Never asks a question.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CliError,
  emitChange,
  emitList,
  localSource,
  paginate,
  type HandlerContext,
} from '../../../kernel';
import { CLI_VERSION } from '../../../lib/telemetry';
import { TOOLS, type ToolTarget } from './skill-tools';

const MANIFEST = '.eigenpal-manifest.json';
const VERSION_PLACEHOLDER = '__CLI_VERSION__';

interface Manifest {
  cliVersion: string;
  installedAt: string;
  files: Array<{ path: string; sha256: string }>;
}

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readManifest(dir: string): Manifest | null {
  const path = join(dir, MANIFEST);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
  } catch {
    return null;
  }
}

/** The bundled skill: `src/skill` from the source, `dist/skill` next to the bundle. */
function skillSource(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resolve(here, '..', '..', '..', 'skill'), resolve(here, 'skill')];
  const found = candidates.find((dir) => existsSync(dir));
  if (!found) throw new Error(`Cannot find the bundled skill in ${candidates.join(' or ')}.`);
  return found;
}

/** Every regular file under `root` (symlinks skipped), sorted. */
function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const stats = lstatSync(full);
      if (stats.isDirectory()) walk(full);
      else if (stats.isFile()) out.push(relative(root, full));
    }
  };
  walk(root);
  return out.sort();
}

function toolIds(raw: string[]): ToolTarget[] {
  const ids = raw.map((s) => s.trim()).filter(Boolean);
  const unknown = ids.filter((id) => !TOOLS.some((t) => t.id === id));
  if (unknown.length)
    throw new CliError('invalid_value', `Unknown tool ${unknown.join(', ')}.`, {
      hint: `The tools are: ${TOOLS.map((t) => t.id).join(', ')}.`,
    });
  return TOOLS.filter((t) => ids.includes(t.id));
}

const installedHere = (cwd: string, t: ToolTarget) =>
  existsSync(join(cwd, t.relativePath, MANIFEST));
const usedHere = (cwd: string, t: ToolTarget) =>
  t.detectPaths.some((p) => existsSync(join(cwd, p)));

/** The skill's files as they would be written (SKILL.md carries the CLI version). */
function sourceFiles(source: string): Array<{ path: string; bytes: Buffer }> {
  return listFiles(source).map((path) => {
    const raw = readFileSync(join(source, path));
    const bytes =
      path === 'SKILL.md'
        ? Buffer.from(raw.toString('utf8').replaceAll(VERSION_PLACEHOLDER, CLI_VERSION))
        : raw;
    return { path, bytes };
  });
}

/** Install into one folder. Returns how many files were written and which edited files were kept. */
export function installInto(
  dir: string,
  files: Array<{ path: string; bytes: Buffer }>,
  force: boolean
): { written: number; kept: string[] } {
  const previous = readManifest(dir);
  let written = 0;
  const kept: string[] = [];
  for (const file of files) {
    const target = join(dir, file.path);
    if (existsSync(target)) {
      const current = readFileSync(target);
      if (sha256(current) === sha256(file.bytes)) continue;
      const recorded = previous?.files.find((f) => f.path === file.path)?.sha256;
      if (recorded !== sha256(current) && !force) {
        kept.push(file.path);
        continue;
      }
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.bytes);
    written += 1;
  }
  const manifest: Manifest = {
    cliVersion: CLI_VERSION,
    installedAt: new Date().toISOString(),
    files: files
      .filter((f) => existsSync(join(dir, f.path)))
      .map((f) => ({
        path: f.path,
        // A kept edit keeps the hash we wrote, so it still reads as edited.
        sha256: kept.includes(f.path)
          ? (previous?.files.find((p) => p.path === f.path)?.sha256 ?? sha256(f.bytes))
          : sha256(readFileSync(join(dir, f.path))),
      })),
  };
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  return { written, kept };
}

/** Install the bundled skill into `dir`, keeping files edited there (`init`, `clone`). */
/** Install the skill into `dir`, keeping files edited there; `written` 0: it was there already. */
export function installSkillInto(dir: string): { written: number; kept: string[] } {
  return installInto(dir, sourceFiles(skillSource()), false);
}

export function skillInstallHandler(ctx: HandlerContext): void {
  const cwd = process.cwd();
  const force = ctx.flags.force === true;
  const named = (ctx.args.tool as string[] | undefined) ?? [];
  const asked = named.length ? toolIds(named) : null;
  const tools =
    asked ??
    (() => {
      const found = TOOLS.filter((t) => installedHere(cwd, t) || usedHere(cwd, t));
      return found.length ? found : [TOOLS[0]!];
    })();
  const files = sourceFiles(skillSource());
  const installed: Array<{ tool: string; path: string; written: number }> = [];
  const skipped: Array<{ tool: string; path: string; reason: string }> = [];
  for (const tool of tools) {
    const { written, kept } = installInto(join(cwd, tool.relativePath), files, force);
    installed.push({ tool: tool.id, path: tool.relativePath, written });
    for (const file of kept)
      skipped.push({
        tool: tool.id,
        path: join(tool.relativePath, file),
        reason: 'edited here (use --force to overwrite)',
      });
  }
  const changed = installed.some((i) => i.written > 0);
  emitChange(
    { installed, skipped, version: CLI_VERSION },
    {
      changed,
      message: `${changed ? 'Installed' : 'Already installed:'} the EigenPal skill for ${tools.map((t) => t.label).join(', ')}${skipped.length ? `; kept ${skipped.length} edited file(s)` : ''}. Restart running agent sessions to load it.`,
      next: ['eigenpal skill list'],
    }
  );
}

/** Remove the files a manifest lists (only inside `dir`), then the manifest and empty folders. */
export function removeFrom(dir: string): number {
  const manifest = readManifest(dir);
  if (!manifest) return 0;
  const root = resolve(dir);
  let removed = 0;
  for (const entry of manifest.files) {
    const path = resolve(root, entry.path);
    if (!path.startsWith(root + sep) || !existsSync(path)) continue;
    unlinkSync(path);
    removed += 1;
  }
  rmSync(join(dir, MANIFEST), { force: true });
  pruneEmpty(root);
  return removed;
}

function pruneEmpty(root: string): void {
  const dirs: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const full = join(d, e);
      if (lstatSync(full).isDirectory()) walk(full);
    }
    dirs.push(d);
  };
  if (existsSync(root)) walk(root);
  for (const d of dirs) {
    try {
      if (readdirSync(d).length === 0) rmdirSync(d);
    } catch {
      // best effort
    }
  }
}

export function skillUninstallHandler(ctx: HandlerContext): void {
  const cwd = process.cwd();
  const named = (ctx.args.tool as string[] | undefined) ?? [];
  const all = ctx.flags.all === true;
  if (all && named.length)
    throw new CliError('usage', 'Pass tool ids or --all, not both.', {
      hint: 'Write `eigenpal skill uninstall claude` or `eigenpal skill uninstall --all`.',
    });
  if (!all && !named.length)
    throw new CliError(
      'missing_argument',
      'Name the tools to remove the skill from, or pass --all.',
      {
        hint: 'See where it is installed with `eigenpal skill list`.',
        next: ['eigenpal skill list'],
      }
    );
  const tools = all ? TOOLS.filter((t) => installedHere(cwd, t)) : toolIds(named);
  const removed = tools
    .filter((t) => installedHere(cwd, t))
    .map((t) => ({
      tool: t.id,
      path: t.relativePath,
      files: removeFrom(join(cwd, t.relativePath)),
    }));
  emitChange(
    { removed },
    {
      changed: removed.length > 0,
      message: removed.length
        ? `Removed the EigenPal skill from ${removed.map((r) => r.tool).join(', ')}.`
        : 'The skill was not installed there.',
    }
  );
}

export async function skillListHandler(ctx: HandlerContext): Promise<void> {
  const cwd = process.cwd();
  const items = TOOLS.flatMap((tool) => {
    const dir = join(cwd, tool.relativePath);
    const manifest = readManifest(dir);
    if (!manifest) return [];
    const edited = manifest.files.some((f) => {
      const path = join(dir, f.path);
      return !existsSync(path) || sha256(readFileSync(path)) !== f.sha256;
    });
    return [
      {
        tool: tool.id,
        label: tool.label,
        path: tool.relativePath,
        version: manifest.cliVersion,
        installedAt: manifest.installedAt,
        edited,
      },
    ];
  });
  emitList(
    await paginate(
      ctx,
      localSource(() => items)
    ),
    {
      noun: 'tools',
      columns: [
        { key: 'tool', header: 'TOOL' },
        { key: 'path', header: 'PATH' },
        { key: 'version', header: 'VERSION' },
        { key: 'edited', header: 'EDITED', format: (v) => (v ? 'yes' : 'no') },
      ],
    }
  );
}
