import { eigenpalFiles } from '@eigenpal/automations/vitest';
import { defineConfig } from 'vitest/config';

// `npm test`: plain *.test.ts unit tests, offline. The dataset examples run on your EigenPal
// instance with `eigenpal eval <automation>`. `eigenpalFiles()` lets a test import a workflow or
// agent that imports project files (`./offer-letter.docx`, `./style.md`): each is the reference
// the build gives it.
export default defineConfig({
  plugins: [eigenpalFiles()],
  test: {
    reporters: ['verbose'],
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**'],
  },
});
