import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { buildRunInput } from './inputs';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('buildRunInput', () => {
  test('--input @dir/input.json resolves its $file paths relative to that JSON, like --example', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-inputs-')));
    dirs.push(root);
    const example = join(root, 'contract-review', 'dataset', 'clean');
    mkdirSync(join(example, 'input'), { recursive: true });
    writeFileSync(join(example, 'input', 'contract.pdf'), '%PDF-1.4');
    writeFileSync(
      join(example, 'input.json'),
      JSON.stringify({ contract: { $file: 'input/contract.pdf' }, region: 'eu' })
    );
    // Named relative to the folder the command runs in, as a user types it.
    const typed = relative(process.cwd(), join(example, 'input.json'));
    const built = buildRunInput('contract-review', undefined, { input: [`@${typed}`] });
    expect(built.input).toEqual({ region: 'eu' });
    expect(built.files).toEqual([`contract=${join(example, 'input', 'contract.pdf')}`]);
  });

  test('a list of files: one --input <name>=<path> per file, @path reads as the path, a JSON argument is the whole input', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-inputs-')));
    dirs.push(root);
    for (const name of ['r1.pdf', 'r2.pdf', 'invoice.pdf'])
      writeFileSync(join(root, name), '%PDF-1.4');
    writeFileSync(
      join(root, 'input.json'),
      JSON.stringify({ trip: 'Rome', receipts: [{ $file: 'r1.pdf' }, { $file: 'r2.pdf' }] })
    );
    writeFileSync(join(root, 'data.json'), JSON.stringify({ rows: [1, 2] }));
    const fields = [
      { name: 'trip', type: 'string', required: true },
      { name: 'receipts', type: 'files', required: true },
    ];
    const at = (name: string) => relative(process.cwd(), join(root, name));
    const built = buildRunInput('audit', fields, {
      input: ['trip=Rome', `receipts=${at('r1.pdf')}`, `receipts=@${at('r2.pdf')}`],
    });
    expect(built.input).toEqual({ trip: 'Rome' });
    expect(built.files).toEqual([
      `receipts=${join(root, 'r1.pdf')}`,
      `receipts=${join(root, 'r2.pdf')}`,
    ]);
    // Dogfood R6 #29: a JSON argument whose keys are the inputs (a dataset example's input.json) is
    // the whole input, as --input @<file>, its $file paths relative to it; a pair still wins.
    const whole = buildRunInput('audit', fields, {
      input: ['trip=Paris'],
      file: at('input.json'),
    });
    expect(whole.input).toEqual({ trip: 'Paris' });
    expect(whole.files).toEqual([
      `receipts=${join(root, 'r1.pdf')}`,
      `receipts=${join(root, 'r2.pdf')}`,
    ]);
    // Other JSON is a document, which a list of files does not take: never "has no file input".
    expect(() => buildRunInput('audit', fields, { input: [], file: at('data.json') })).toThrow(
      `takes a list of files (receipts)`
    );
    // A single file input takes `name=@path` as the file at path.
    const one = buildRunInput('approve', [{ name: 'invoice', type: 'file', required: true }], {
      input: [`invoice=@${at('invoice.pdf')}`],
    });
    expect(one.files).toEqual([`invoice=${join(root, 'invoice.pdf')}`]);
  });

  test('a nested $file of an example must stay in the example folder; one in name=@part.json is relative to that JSON', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-inputs-')));
    dirs.push(root);
    const example = join(root, 'audit', 'dataset', 'one');
    mkdirSync(join(example, 'input'), { recursive: true });
    writeFileSync(join(example, 'input', 'r1.pdf'), '%PDF-1.4');
    writeFileSync(join(root, 'secret.txt'), 'not for upload');
    const own = buildRunInput('audit', undefined, {
      input: [],
      example: { input: { lines: [{ receipt: { $file: 'input/r1.pdf' } }] }, dir: example },
    });
    expect(own.input).toEqual({
      lines: [{ receipt: { $file: join(example, 'input', 'r1.pdf') } }],
    });
    // An example from a cloned branch must not reach outside its folder, nested or not.
    for (const input of [
      { lines: [{ receipt: { $file: 'input/../../../../secret.txt' } }] },
      { receipt: { $file: join(root, 'secret.txt') } },
    ])
      expect(() =>
        buildRunInput('audit', undefined, { input: [], example: { input, dir: example } })
      ).toThrow('outside its folder');
    // `claim=@part.json`: the paths in that JSON are relative to it, not to where the command runs.
    const parts = join(root, 'parts');
    mkdirSync(parts);
    writeFileSync(join(parts, 'r2.pdf'), '%PDF-1.4');
    writeFileSync(join(parts, 'claim.json'), JSON.stringify({ receipt: { $file: 'r2.pdf' } }));
    const pair = buildRunInput('audit', [{ name: 'claim', type: 'object', required: true }], {
      input: [`claim=@${relative(process.cwd(), join(parts, 'claim.json'))}`],
    });
    expect(pair.input).toEqual({ claim: { receipt: { $file: join(parts, 'r2.pdf') } } });
  });

  test('a folder given for a file is called a folder, not a file that does not exist', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-inputs-')));
    dirs.push(root);
    const order = [{ name: 'order', type: 'file' as const, required: true }];
    expect(() => buildRunInput('intake', order, { input: [`order=${root}`] })).toThrow(
      'is a folder'
    );
    expect(() => buildRunInput('intake', order, { input: [`order=${root}/no.pdf`] })).toThrow(
      'does not exist'
    );
  });
});
