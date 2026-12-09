import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveEvalFixtures } from './fixtures';

test('nested and expected fixtures preserve PDF bytes and detect byte changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eval-fixture-'));
  try {
    await mkdir(join(root, 'evals'));
    await writeFile(join(root, 'invoice.pdf'), '%PDF-1.7\nfirst');
    const value = { documents: [{ $fixture: '../invoice.pdf' }] };
    const first: any = await resolveEvalFixtures(value, root, 'evals');
    expect(first.documents[0].$inline.filename).toBe('invoice.pdf');
    expect(first.documents[0].$inline.mimeType).toBe('application/pdf');
    expect(Buffer.from(first.documents[0].$inline.base64, 'base64').toString()).toBe(
      '%PDF-1.7\nfirst'
    );
    await writeFile(join(root, 'invoice.pdf'), '%PDF-1.7\nsecond');
    expect(await resolveEvalFixtures(value, root, 'evals')).not.toEqual(first);
    expect(value.documents[0]).toEqual({ $fixture: '../invoice.pdf' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects missing files, absolute paths and symlink escapes before uploading', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eval-fixture-'));
  try {
    await symlink('/etc/hosts', join(root, 'outside'));
    for (const path of ['missing.pdf', '/etc/hosts', 'outside'])
      await expect(resolveEvalFixtures({ $fixture: path }, root, '.')).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
