import type { DocumentKind } from '../modules';

/**
 * Every kind of automation a project can hold, one row each: the entry file that makes a folder one. A new
 * kind (a parser, an extractor) is a new row.
 */
export const AUTOMATION_KINDS = {
  workflow: { file: 'workflow.ts' },
  agent: { file: 'agent.ts' },
} as const satisfies Record<string, { file: string }>;

/** The public kinds of document definitions, and the entry file of each. Inside they are workflows. */
export const DOCUMENT_ENTRIES = {
  parser: { file: 'parser.ts', create: 'createParser' },
  extractor: { file: 'extractor.ts', create: 'createExtractor' },
} as const satisfies Record<DocumentKind, { file: string; create: string }>;
/** The entry file of a verification queue. */
export const QUEUE_ENTRY = { file: 'queue.ts', create: 'createQueue' } as const;

export type AutomationKind = keyof typeof AUTOMATION_KINDS;

/** The kinds, in table order (`z.enum(AUTOMATION_KIND_NAMES)`). */
export const AUTOMATION_KIND_NAMES = Object.keys(AUTOMATION_KINDS) as [
  AutomationKind,
  ...AutomationKind[],
];
