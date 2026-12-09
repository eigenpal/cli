import { describe, expect, test } from 'bun:test';
import { shouldOpenStudio } from './open-studio';

describe('eigenpal dev opens Studio', () => {
  test('only in an interactive terminal outside CI, unless a flag decides', () => {
    const terminal = { interactive: true, ci: false };
    expect(shouldOpenStudio(undefined, terminal)).toBe(true);
    // An agent shell or a pipe, and CI, only get the URL printed.
    expect(shouldOpenStudio(undefined, { interactive: false, ci: false })).toBe(false);
    expect(shouldOpenStudio(undefined, { interactive: true, ci: true })).toBe(false);
    expect(shouldOpenStudio(true, { interactive: false, ci: true })).toBe(true);
    expect(shouldOpenStudio(false, terminal)).toBe(false);
  });
});
