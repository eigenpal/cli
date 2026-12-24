import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { originServesLfs } from '../init';
import {
  isValidProjectName,
  missingIgnoreLines,
  PROJECT_GITIGNORE,
  resolveStartersRoot,
  scaffold,
  STARTER_NAMES,
  type StarterName,
} from './scaffold';

const scaffoldInto = (root: string, template: StarterName, name: string) =>
  scaffold(template, join(resolveStartersRoot(), template), root, name);

function mkTmp(): string {
  return mkdtempSync(join(tmpdir(), 'eigenpal-init-test-'));
}

describe('isValidProjectName', () => {
  it.each([
    ['parse-invoices', true],
    ['parse_invoices_v2', true],
    ['ParseInvoices', false],
    ['parse invoices', false],
    ['-parse', false],
    ['', false],
    ['a'.repeat(61), false],
  ])('%p is %p', (name, valid) => {
    expect(isValidProjectName(name)).toBe(valid);
  });
});

describe('resolveStartersRoot', () => {
  it('finds the bundled templates directory', () => {
    const root = resolveStartersRoot();
    expect(root).toContain('templates');
    // All declared templates exist on disk.
    for (const name of STARTER_NAMES) {
      expect(statSync(join(root, name)).isDirectory()).toBe(true);
    }
  });
});

describe('init scaffold', () => {
  it('creates a TypeScript repository whose starter passes eigenpal check and runs', async () => {
    const root = mkTmp();
    try {
      scaffoldInto(root, 'payment-review', 'bank-workflows');
      const { bundleProject, checkProject } = await import('@eigenpal/project-compiler');
      const checked = checkProject(root);
      // A free layout: the workflow `payment-review` in the folder `finance`.
      expect(checked.files.map((f) => [f.file, f.id])).toEqual([
        ['finance/payment-review/workflow.ts', 'payment-review'],
      ]);
      expect(checked.errors).toBe(0);
      const out = mkTmp();
      // Nothing is installed in the scratch project: the SDK and zod come from the monorepo.
      const built = await bundleProject(root, {
        outDir: out,
        install: false,
        sdkSource: join(import.meta.dir, '../../../../../automations/src'),
      });
      const manifest0 = built.manifests['payment-review'] as {
        outline: Array<{ id: string; type?: string }>;
        evaluation: unknown;
      };
      expect(manifest0.outline.map((n) => [n.id, n.type])).toEqual([
        ['route', 'code'],
        ['decision', 'custom:recordDecision'],
      ]);
      expect(manifest0.evaluation).toEqual({
        evaluators: {
          'expected-output': {
            kind: 'exact_diff',
            options: { rules: { $: { allowExtraFields: false } } },
          },
        },
        pass: { kind: 'weighted', weights: { 'expected-output': 1 }, threshold: 1 },
      });
      rmSync(out, { recursive: true, force: true });
      expect(existsSync(join(root, '.prettierrc.json'))).toBe(true);
      // The eval suite is the five dataset folders.
      const { readLocalDataset } = await import('../../datasets/lib/folder');
      const folder = await readLocalDataset(root, 'finance/payment-review');
      expect(folder.problems).toEqual([]);
      expect(folder.examples).toHaveLength(5);
      expect(
        folder.examples.every(
          (item) => (item.expected as { paymentSent: boolean }).paymentSent === false
        )
      ).toBe(true);
      expect(existsSync(join(root, 'finance/payment-review/evals.ts'))).toBe(false);
      expect(existsSync(join(root, 'finance/payment-review/evaluations.ts'))).toBe(false);
      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      // Nothing shared names the starter: replacing it leaves no script or rule pointing at it.
      expect(manifest.scripts.eval).toBeUndefined();
      expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).not.toMatch(
        /payment-review|bank policy/
      );
      expect(manifest.dependencies['@eigenpal/automations']).toBe(
        manifest.devDependencies['@eigenpal/cli']
      );
      expect(manifest.devDependencies['@eigenpal/cli']).not.toContain('__');
      // Customers have Node and npm only; the server build runs `npm ci`.
      for (const doc of ['README.md', 'AGENTS.md'])
        expect(readFileSync(join(root, doc), 'utf8')).not.toMatch(/\bbun (install|run)\b/);
      const { discoverRepo, loadRootConfig } = await import('../../../lib/repo');
      expect((await discoverRepo(root)).diagnostics).toEqual([]);
      expect(await loadRootConfig(root)).toBeDefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['blank', 'pass-through', ['measure']],
    ['pdf-extraction', 'invoices/extract-invoice', ['parse', 'extract']],
    ['text-classification', 'support/classify-sentiment', ['classify']],
    [
      'review-low-confidence',
      'invoices/review-low-confidence',
      ['parse', 'extract', 'reviewExceptions'],
    ],
    [
      'review-critical-fields',
      'payments/review-critical-fields',
      ['parse', 'extract', 'reviewCriticalFields'],
    ],
  ])(
    'the %s template documents its SDK version and builds workflow %s after eigenpal check',
    async (template, dir, steps) => {
      const workflow = dir.split('/').at(-1)!;
      const root = mkTmp();
      try {
        scaffoldInto(root, template as StarterName, 'starter');
        // The base project, with the template's workflow in place of payment-review.
        expect(existsSync(join(root, 'eigenpal.config.ts'))).toBe(true);
        expect(existsSync(join(root, dir, 'workflow.ts'))).toBe(true);
        expect(existsSync(join(root, 'finance', 'payment-review'))).toBe(false);
        expect(existsSync(join(root, 'workflow.yaml'))).toBe(false);
        const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
        expect(manifest.name).toBe('starter');
        expect(readFileSync(join(root, 'README.md'), 'utf8')).toContain(
          manifest.dependencies['@eigenpal/automations']
        );
        expect(manifest.scripts.eval).toBeUndefined();
        for (const doc of ['README.md', 'AGENTS.md']) {
          const text = readFileSync(join(root, doc), 'utf8');
          expect(text).not.toContain('payment-review');
          expect(text).not.toContain('__NAME__');
          // Dogfood, 3 Dec: AGENTS.md put this starter's workflow "in the folder `finance`".
          expect(text).not.toContain('`finance`');
        }
        const { bundleProject, checkProject } = await import('@eigenpal/project-compiler');
        const checked = checkProject(root);
        expect(checked.files.map((f) => f.id)).toEqual([workflow]);
        expect(checked.errors).toBe(0);
        const out = mkTmp();
        const built = await bundleProject(root, {
          outDir: out,
          install: false,
          sdkSource: join(import.meta.dir, '../../../../../automations/src'),
        });
        const described = built.manifests[workflow] as { outline: Array<{ id: string }> };
        expect(described.outline.map((node) => node.id)).toEqual(steps);
        rmSync(out, { recursive: true, force: true });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    60_000
  );
});

describe('init git files', () => {
  it('writes .gitignore (npm drops the starter one) and .gitattributes, LFS only when asked', () => {
    const plain = mkTmp();
    const lfs = mkTmp();
    try {
      // The published package has no starter .gitignore: the scaffold's is the constant, equal to the starter's.
      expect(PROJECT_GITIGNORE).toBe(
        readFileSync(join(resolveStartersRoot(), 'payment-review', '.gitignore'), 'utf8')
      );
      scaffoldInto(plain, 'pdf-extraction', 'invoices');
      expect(readFileSync(join(plain, '.gitignore'), 'utf8')).toContain('node_modules/');
      const plainAttributes = readFileSync(join(plain, '.gitattributes'), 'utf8');
      expect(plainAttributes).not.toMatch(/^[^#].*filter=lfs/m);
      expect(plainAttributes).toContain('# **/dataset/*/input/** filter=lfs');
      scaffold('pdf-extraction', join(resolveStartersRoot(), 'pdf-extraction'), lfs, 'invoices', {
        lfs: true,
      });
      expect(readFileSync(join(lfs, '.gitattributes'), 'utf8')).toMatch(
        /^\*\*\/dataset\/\*\/input\/\*\* filter=lfs diff=lfs merge=lfs -text$/m
      );
    } finally {
      rmSync(plain, { recursive: true, force: true });
      rmSync(lfs, { recursive: true, force: true });
    }
  });

  it('names the ignore lines an existing .gitignore lacks', () => {
    expect(missingIgnoreLines('/node_modules\n.env\n')).toEqual(['.eigenpal/', '.env.*']);
    expect(missingIgnoreLines(PROJECT_GITIGNORE)).toEqual([]);
  });

  it('expects LFS only on hosts known to serve it', () => {
    expect(originServesLfs('git@github.com:acme/flows.git')).toBe(true);
    expect(originServesLfs('https://gitlab.com/acme/flows.git')).toBe(true);
    expect(originServesLfs('https://user@github.com/acme/flows.git')).toBe(true);
    expect(originServesLfs('https://git.acme.example/acme/flows.git')).toBe(false);
    expect(originServesLfs('ssh://git@gitlab.acme.example:2222/acme/flows.git')).toBe(false);
  });
});

describe('a new project and its formatter', () => {
  it('`npm run format` changes nothing: starters are formatted, the vendored skill is ignored and installed once', async () => {
    const prettier = await import('prettier');
    const { installSkillForTools } = await import('./skills');
    const { readdirSync } = await import('node:fs');
    const files = (dir: string, rel = ''): string[] =>
      readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        return entry.isDirectory() ? files(dir, path) : [path];
      });
    for (const starter of STARTER_NAMES) {
      const root = mkTmp();
      try {
        scaffoldInto(root, starter, 'bank-workflows');
        const skills = installSkillForTools(root);
        // The starter ships CLAUDE.md and Copilot instructions; Copilot reads .claude/skills too.
        expect(skills.map((s) => s.tool)).toEqual(['claude']);
        expect(existsSync(join(root, '.github/skills'))).toBe(false);
        const ignore = readFileSync(join(root, '.prettierignore'), 'utf8');
        expect(ignore).toContain('**/skills/eigenpal/');
        const options = JSON.parse(readFileSync(join(root, '.prettierrc.json'), 'utf8'));
        const unformatted: string[] = [];
        for (const file of files(root)) {
          if (ignore.split('\n').includes(file)) continue;
          if (!/\.(ts|json|md)$/.test(file) || /(^|\/)(dataset|skills)\//.test(file)) continue;
          const text = readFileSync(join(root, file), 'utf8');
          if (!(await prettier.check(text, { ...options, filepath: join(root, file) })))
            unformatted.push(file);
        }
        expect(unformatted, starter).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});
