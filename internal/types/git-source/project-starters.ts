/**
 * The starters `eigenpal init --starter <name>` scaffolds a project from (the CLI's bundled
 * templates). Studio offers the same list when it shows how to set up a repository.
 */
export const PROJECT_STARTER_NAMES = [
  'payment-review',
  'blank',
  'pdf-extraction',
  'text-classification',
  'review-low-confidence',
  'review-critical-fields',
] as const;
export type ProjectStarterName = (typeof PROJECT_STARTER_NAMES)[number];
/** Code-first in every mode: the picker preselects it and `--yes` picks it. */
export const DEFAULT_PROJECT_STARTER: ProjectStarterName = 'payment-review';

export const PROJECT_STARTER_DESCRIPTIONS: Record<ProjectStarterName, string> = {
  'payment-review':
    'A payment review workflow with an eval dataset, unit tests and coding-assistant instructions.',
  blank: 'One code step. Good starting point when you know what you want to build.',
  'pdf-extraction': 'Parse a PDF or image with ai.parse, then ai.extract fields against a schema.',
  'text-classification':
    'Classify free-form text with ai.classify into positive, neutral or negative.',
  'review-low-confidence':
    'Parse and extract an invoice; a person reviews only the fields the model is unsure of.',
  'review-critical-fields':
    'Parse and extract payment fields; a person always checks the total and the IBAN.',
};
