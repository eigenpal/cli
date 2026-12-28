import { describe, expect, test } from 'bun:test';
import { docsRead } from '../docs';
import { resolveDoc, searchDocs } from './docs';

describe('bundled CLI documentation', () => {
  test('search finds exact evaluator syntax', () => {
    const results = searchDocs('matchBy unordered', 10);
    expect(results.some((result) => result.topic === 'reference/evaluators')).toBe(true);
  });

  test('search finds dataset archive schema reference', () => {
    const results = searchDocs('DatasetMetaSchema $file', 10);
    expect(results.some((result) => result.topic === 'reference/dataset-format')).toBe(true);
  });

  test('pages read in a terminal show < and |, not MDX escapes (cli/run)', () => {
    const content = resolveDoc('cli/run').content;
    expect(content).toContain('<project>/<automation> for another project');
    expect(content).toContain('`--input <name=value|json|@file|->`');
    expect(content).not.toMatch(/&lt;|&gt;|&#123;|&#124;|&quot;|\\\|/);
    // fenced code is left as it is written
    expect(content).toContain(
      'eigenpal run [<project>/]<automation>[@<version|range|live|branch|commit>] [file]'
    );
  });

  test('accepts canonical docs URLs and unambiguous suffixes', () => {
    expect(resolveDoc('https://docs.eigenpal.com/guides/evaluate-workflow').topic).toBe(
      'guides/evaluate-workflow'
    );
    expect(resolveDoc('evaluators').topic).toBe('reference/evaluators');
    expect(resolveDoc('dataset-format').topic).toBe('reference/dataset-format');
  });

  test('a bare command or guide name is its CLI page (R9: docs read clone / datasets were ambiguous)', () => {
    // reference/cli/<name> is the skill's copy of the same page: the CLI page wins.
    expect(resolveDoc('clone').topic).toBe('cli/clone');
    expect(resolveDoc('datasets').topic).toBe('cli/datasets');
    expect(resolveDoc('release').topic).toBe('cli/release');
    expect(resolveDoc('releases').topic).toBe('cli/releases');
  });

  test('every example of `docs read` names a page that exists', () => {
    for (const example of docsRead.examples) {
      const topic = example.replace('eigenpal docs read ', '');
      expect(resolveDoc(topic).topic).toBe(topic);
    }
  });
});
