/**
 * What Studio shows of a workflow beyond its manifest. A step with inline code declares no schema, but TypeScript
 * knows what goes in and what comes out; a setting that a selector computes is not in the manifest, but the code
 * says it. The server build asks the project's
 * own TypeScript for them right after the type check (`step-types-probe.ts`, in the code sandbox) and records
 * the answer on its row, never in the manifest: a build is the same build with or without them. For display
 * only: nothing validates against it.
 */
import { readFile } from 'node:fs/promises';
import type { ProjectTypes, StepTypes, WorkflowTypes } from './step-types-probe';

export type { ProjectTypes, StepTypes, WorkflowTypes } from './step-types-probe';

/** Longest answer taken back. */
export const MAX_STEP_TYPES_BYTES = 512 * 1024;
/** A workflow with more than this gets none: its build row is read on many pages. */
const MAX_WORKFLOW_BYTES = 64 * 1024;
/** Escapes PostgreSQL refuses in jsonb (NUL, half a surrogate pair): storing them would fail the build. */
const NOT_JSONB = /\\u(0000|d[89a-f])/i;

/**
 * The script that asks: `node <script> <typescript module> <tsconfig> <request.json> <answer.json>`, where the
 * request is `{ workflow: [entry, ...imported files] }`, relative to the folder it runs in.
 */
export async function stepTypesProgram(): Promise<string> {
  // Loaded when asked for, as in `compile.ts`: the CLI imports this package and starts without esbuild.
  const { transform } = await import('esbuild');
  const source = await readFile(new URL('./step-types-probe.ts', import.meta.url), 'utf8');
  const { code } = await transform(source, { loader: 'ts', format: 'cjs', target: 'node20' });
  return `${code}
const fs = require('node:fs');
const { resolve } = require('node:path');
const [, , typescript, tsconfig, request, answer] = process.argv;
const ts = require(typescript);
const workflows = Object.fromEntries(
  Object.entries(JSON.parse(fs.readFileSync(request, 'utf8'))).map(([name, paths]) => [name, paths.map((path) => resolve(path))])
);
// TypeScript 7 has no compiler API to ask.
const types = typeof ts.createProgram === 'function'
  ? stepTypesOfProject(ts, tsconfig, workflows)
  : {};
fs.writeFileSync(answer, JSON.stringify(types));
`;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** The script's answer. It ran next to the project's own code, so it is read as any text from there. */
export function parseStepTypes(text: string): ProjectTypes {
  if (!text || text.length > MAX_STEP_TYPES_BYTES) return {};
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    return {};
  }
  return Object.fromEntries(
    Object.entries(isObject(answer) ? answer : {}).flatMap(([name, workflow]) => {
      const stored = JSON.stringify(workflow);
      if (!isObject(workflow) || stored.length > MAX_WORKFLOW_BYTES || NOT_JSONB.test(stored))
        return [];
      const steps = isObject(workflow.steps) ? workflow.steps : {};
      const read: WorkflowTypes = {
        steps: Object.fromEntries(Object.entries(steps).flatMap(typesOf)),
        ...(isObject(workflow.output) ? { output: workflow.output } : {}),
      };
      return [[name, read]];
    })
  );
}

const isText = (value: unknown): value is string => typeof value === 'string';

/** Each field of `StepTypes` with what it has to be. */
const FIELDS: Record<keyof StepTypes, (value: unknown) => boolean> = {
  input: isObject,
  output: isObject,
  settings: isObject,
  inCode: (value) =>
    Array.isArray(value) &&
    value.every((one) => isObject(one) && isText(one.name) && isText(one.code)),
  wait: (value) => typeof value === 'boolean',
  target: isText,
  items: isText,
  item: isObject,
};

const typesOf = ([id, types]: [string, unknown]): [string, StepTypes][] =>
  isObject(types)
    ? [
        [
          id,
          Object.fromEntries(
            Object.entries(FIELDS).flatMap(([name, fits]) =>
              fits(types[name]) ? [[name, types[name]]] : []
            )
          ),
        ],
      ]
    : [];
