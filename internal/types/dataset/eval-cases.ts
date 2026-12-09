/**
 * An automation's eval suite is its dataset: every example of the `dataset/` folder next to its
 * `workflow.ts` or `agent.ts`. Where the dataset is in the repository, this turns the example folders
 * into the cases the build records and the CLI imports. Pure: no storage, no Git, no network.
 */
import type { EvalSuiteCase } from '../eval/suite-results';
import { DATASET_DIR, type DatasetFileRole } from './folder';

interface DatasetCaseExample {
  name: string;
  input: unknown;
  expected?: unknown;
  meta?: Record<string, unknown>;
}

/** `{ $file: '<role>/<path>' }` as the `{ $fixture: <path in the project> }` the case importers read. */
function asFixtures(value: unknown, role: DatasetFileRole, exampleDir: string): unknown {
  if (Array.isArray(value)) return value.map((item) => asFixtures(item, role, exampleDir));
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  const ref = object.$file;
  if (typeof ref === 'string' && ref.startsWith(`${role}/`))
    return { $fixture: `${exampleDir}/${ref}` };
  return Object.fromEntries(
    Object.entries(object).map(([key, item]) => [key, asFixtures(item, role, exampleDir)])
  );
}

/**
 * The cases of a dataset folder's examples, file references relative to the project folder. `dir` is
 * the automation's folder in the project. Throws when there is nothing to run.
 */
export function datasetEvalCases(
  examples: readonly DatasetCaseExample[],
  dir: string
): EvalSuiteCase[] {
  const folder = [dir, DATASET_DIR].filter(Boolean).join('/');
  if (!examples.length)
    throw new Error(
      `The eval suite is the examples in ${folder}, and there are none. Add an example folder with input.json.`
    );
  return examples.map((example) => {
    const at = `${folder}/${example.name}`;
    const input = asFixtures(example.input, 'input', at);
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error(`${at}/input.json must hold an object.`);
    return {
      id: example.name,
      name: example.name,
      input: input as Record<string, unknown>,
      ...(example.expected === undefined
        ? {}
        : { expected: asFixtures(example.expected, 'expected', at) }),
      ...(example.meta ? { meta: example.meta } : {}),
    };
  });
}
