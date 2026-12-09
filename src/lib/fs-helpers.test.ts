import { describe, expect, it } from 'bun:test';
import { guessMimeType } from './fs-helpers';

describe('guessMimeType', () => {
  it('identifies ZIP archives for workflow file uploads', () => {
    expect(guessMimeType('bundle.ZIP')).toBe('application/zip');
  });
});
