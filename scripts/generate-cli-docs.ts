#!/usr/bin/env bun
/**
 * Regenerate the CLI reference under packages/cli/src/skill/reference/cli/ from the 1.0 command
 * table (`src/commands-v1`, rendered by `src/kernel/docs.ts`): one page per
 * top-level command, plus global flags, the error catalog and the surface.
 * The same table gives `eigenpal --help --json`, so the pages cannot drift.
 * The skill reference (`generate:skill`) and the public docs site
 * (`apps/docs/scripts/generate-docs.ts`) are made from these files.
 *
 *   bun packages/cli/scripts/generate-cli-docs.ts          # write
 *   bun packages/cli/scripts/generate-cli-docs.ts --check  # exit 1 on drift
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import { allCommands } from '../src/commands-v1';
import { renderDocsPages } from '../src/kernel/docs';

const DOCS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'skill',
  'reference',
  'cli'
);
const REPO_ROOT = join(DOCS_DIR, '..', '..', '..', '..', '..', '..');

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  mkdirSync(DOCS_DIR, { recursive: true });
  const config = await prettier.resolveConfig(DOCS_DIR);
  const files = await Promise.all(
    renderDocsPages(allCommands()).map(async (page) => ({
      path: join(DOCS_DIR, `${page.name}.md`),
      content: await prettier.format(page.markdown, { ...config, parser: 'markdown' }),
    }))
  );
  const wanted = new Set(files.map((f) => f.path));
  const stale = readdirSync(DOCS_DIR)
    .filter((name) => name.endsWith('.md'))
    .map((name) => join(DOCS_DIR, name))
    .filter((path) => !wanted.has(path));

  let drift = false;
  for (const file of files) {
    if (existsSync(file.path) && readFileSync(file.path, 'utf8') === file.content) continue;
    if (check) {
      drift = true;
      console.error(`✗ ${relative(REPO_ROOT, file.path)} is out of date.`);
    } else {
      writeFileSync(file.path, file.content);
      console.log(`✓ wrote ${relative(REPO_ROOT, file.path)}`);
    }
  }
  for (const path of stale) {
    if (check) {
      drift = true;
      console.error(`✗ ${relative(REPO_ROOT, path)} is stale (no matching command).`);
    } else {
      unlinkSync(path);
      console.log(`✓ removed ${relative(REPO_ROOT, path)}`);
    }
  }
  if (check && drift) {
    console.error("\nRun 'bun run --cwd packages/cli generate' and commit the result.");
    process.exit(1);
  }
  if (!check) console.log(`✓ CLI docs up to date (${files.length} files).`);
}

await main();
