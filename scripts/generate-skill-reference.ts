#!/usr/bin/env bun
/**
 * Regenerate the auto-generated sections inside packages/cli/src/skill/reference/*.md
 * from the canonical Zod schemas in @eigenpal/types/docs.
 *
 * Hand-written prose stays untouched. Only blocks fenced with
 *   <!-- GENERATED:NAME START --> ... <!-- GENERATED:NAME END -->
 * are rewritten.
 *
 * Usage:
 *   bun packages/cli/scripts/generate-skill-reference.ts          # write
 *   bun packages/cli/scripts/generate-skill-reference.ts --check  # diff-only, exit 1 on drift
 */

import { HumanReviewEvaluationFixtureSchema } from '@eigenpal/types';
import { renderDatasetArchiveReference } from '@eigenpal/types/docs';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toJSONSchema } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SKILL_DIR = join(__dirname, '..', 'src', 'skill', 'reference');
const REPO_ROOT = join(__dirname, '..', '..', '..');

function renderDatasetMetaReview(): string {
  const schema = toJSONSchema(HumanReviewEvaluationFixtureSchema);
  return [
    'Schema for `meta.json` → `review` (from `HumanReviewEvaluationFixtureSchema` in `@eigenpal/types`):',
    '',
    '```json',
    JSON.stringify(schema, null, 2),
    '```',
  ].join('\n');
}

interface CatalogSetting {
  name: string;
  required: boolean;
  type?: string;
  description?: string;
  was?: string;
  schema: {
    type?: string | string[];
    enum?: unknown[];
    default?: unknown;
    anyOf?: unknown[];
    oneOf?: unknown[];
  };
}
interface CatalogStep {
  type: string;
  family: string;
  label: string;
  description: string;
  today: string;
  settings: CatalogSetting[];
}

/** A setting's type as one short line: the SDK's own type, else the schema's. */
function settingType(setting: CatalogSetting): string {
  if (setting.type)
    return setting.type
      .replace(/z\.ZodObject \| RawJsonSchema<Record<string, unknown>>/, 'zod object | JSON Schema')
      .replace(/\bSchemaLike\b/, 'zod type | JSON Schema')
      .replace(/\bEnvRef\b/, 'env.NAME')
      .replace(/\bText\b/g, 'string');
  const { schema } = setting;
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(' \\| ');
  if (Array.isArray(schema.type)) return schema.type.join(' \\| ');
  return schema.type ?? (schema.anyOf || schema.oneOf ? 'one of several shapes' : 'any');
}

/**
 * The SDK 1.0.0 step catalog (spec A.3), from the catalog the SDK's gen-registry.ts writes from the same schemas
 * as the SDK's types. `code` takes no settings and has its own line.
 */
function renderSdkStepCatalog(): string {
  const catalog = JSON.parse(
    readFileSync(
      join(REPO_ROOT, 'packages/automations/scripts/step-catalog.generated.json'),
      'utf8'
    )
  ) as Record<string, CatalogStep>;
  const cell = (text: string) =>
    text
      .replace(/\|/g, '\\|')
      .replace(/\s*\n+\s*/g, ' ')
      .trim();
  const lines = [
    '## SDK 1.0.0 catalog',
    '',
    '<!-- Generated from packages/automations/scripts/step-catalog.generated.json (the SDK registry). Do not hand-edit between the GENERATED fences: run `bun run --cwd packages/cli generate:skill`. -->',
    '',
    '### `code`: Code',
    '',
    'Your TypeScript, run in the sandbox: `execute: (ctx) => value`, async allowed, `ctx` has `input`, `steps`, `env` (real values), `runId`, `path`, `attempt`, `idempotencyKey`, `signal`. Runs at most once unless it declares `retry`. Was `transform.script` (and the glue steps `transform.set`, `remove`, `combine`, `split`, `merge`, `custom`).',
    '',
  ];
  for (const step of Object.values(catalog)) {
    lines.push(`### \`${step.type}\`: ${step.label}`, '');
    lines.push(`${cell(step.description)} Was \`${step.today}\`.`, '');
    lines.push('| Setting | Type | Notes |', '| --- | --- | --- |');
    for (const setting of step.settings) {
      const notes = [
        setting.required ? '**required**' : '',
        setting.schema.default !== undefined
          ? `default \`${JSON.stringify(setting.schema.default)}\``
          : '',
        setting.was ? `was \`${setting.was}\`` : '',
        setting.description ? cell(setting.description) : '',
      ].filter(Boolean);
      lines.push(
        `| \`${setting.name}\` | \`${cell(settingType(setting))}\` | ${notes.join('; ')} |`
      );
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

interface Generation {
  file: string;
  blocks: Record<string, string>;
}

const GENERATIONS: Generation[] = [
  {
    file: 'step-types.md',
    // The SDK 1.0.0 catalog only: YAML workflows were converted at the 1.0 upgrade, and an agent reading
    // the old YAML catalog would write YAML (dogfood, 3 Dec: 8-9k lines, mostly legacy).
    blocks: { STEP_CATALOG: renderSdkStepCatalog() },
  },
  {
    file: 'dataset-format.md',
    blocks: {
      DATASET_META_REVIEW: renderDatasetMetaReview(),
      DATASET_REFERENCE: renderDatasetArchiveReference(),
    },
  },
];

function applyBlock(content: string, name: string, body: string): string {
  const fenceStart = `<!-- GENERATED:${name} START -->`;
  const fenceEnd = `<!-- GENERATED:${name} END -->`;
  const startIdx = content.indexOf(fenceStart);
  const endIdx = content.indexOf(fenceEnd);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Missing fence ${fenceStart}…${fenceEnd}. Add the marker pair to the markdown before running.`
    );
  }
  const before = content.slice(0, startIdx + fenceStart.length);
  const after = content.slice(endIdx);
  return `${before}\n${body.trimEnd()}\n${after}`;
}

function main(): void {
  const check = process.argv.includes('--check');
  let drift = false;
  for (const gen of GENERATIONS) {
    const path = join(SKILL_DIR, gen.file);
    const original = readFileSync(path, 'utf8');
    let next = original;
    for (const [name, body] of Object.entries(gen.blocks)) {
      next = applyBlock(next, name, body);
    }
    if (next === original) continue;
    if (check) {
      drift = true;
      console.error(`✗ ${relative(REPO_ROOT, path)} is out of date.`);
      const origLines = original.split('\n');
      const nextLines = next.split('\n');
      const maxLines = Math.max(origLines.length, nextLines.length);
      const diff: string[] = [];
      for (let i = 0; i < maxLines; i++) {
        if (origLines[i] !== nextLines[i]) {
          if (origLines[i] !== undefined) diff.push(`  - ${origLines[i]}`);
          if (nextLines[i] !== undefined) diff.push(`  + ${nextLines[i]}`);
        }
      }
      if (diff.length > 0) {
        console.error('');
        console.error(diff.slice(0, 50).join('\n'));
        if (diff.length > 50) console.error(`  … (${diff.length - 50} more diff lines)`);
      }
      continue;
    }
    writeFileSync(path, next);
    console.log(`✓ wrote ${relative(REPO_ROOT, path)}`);
  }

  if (check && drift) {
    console.error('');
    console.error("Run 'bun run --cwd packages/cli generate:skill' and commit the result.");
    process.exit(1);
  }
  if (!check) {
    console.log(`✓ skill reference up to date (${GENERATIONS.length} fenced).`);
  }
}

main();
