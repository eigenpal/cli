/**
 * The dataset part of `eigenpal check` (CLI_SPEC 11.2, DATASETS_LFS_SPEC 3.1): the validator of the
 * server build, run on the working tree and the index of this folder.
 *
 * - example names, JSON, meta.json, `$file` references (the codec's problems, `lib/folder.ts`);
 * - `input.json` against the input schema: an error;
 * - `expected.json` against the output schema: a warning only (correct expected values stay when
 *   the workflow is wrong, AGENTS.md "Dataset ground truth");
 * - files under `input/` and `expected/`: plain Git files, or Git LFS when `.gitattributes` tracks
 *   them (then git-lfs must be set up when there are files still to commit).
 *
 * Diagnostics come in the shape of `eigenpal check` (CLI_SPEC 4.4) without `automation`, which
 * `check` adds.
 */
import type { DiscoveredAutomation } from '@eigenpal/types';
import { datasetIssueText, datasetSchemaIssues, isDatasetSchema } from '@eigenpal/types';
import { spawnSync } from 'node:child_process';
import { getProcessEnv } from '../../env';
import type { DatasetCheck, DatasetDiagnostic } from '../project/lib/local';
import { readLocalDataset, type LocalDatasetFile } from './lib/folder';

const HINTS: Record<string, string> = {
  dataset_example_name_invalid:
    'Rename the folder: lowercase letters, digits, hyphens or underscores, starting with a letter or digit.',
  dataset_json_invalid: 'Fix the JSON at that line, or regenerate the file.',
  dataset_meta_invalid:
    'meta.json holds only rowOrder, annotation, overrides and review; see `eigenpal docs read dataset-format`.',
  dataset_file_ref_missing:
    'Add the file at that path, or fix the {"$file": "..."} reference that names it.',
  dataset_file_unreferenced:
    'An example uses only the files its JSON names. Name the file with {"$file": "<role>/<path>"} if the example needs it; otherwise move it out of the example folder (for example a PDF whose text is already in input.json).',
  dataset_too_large: 'Split the dataset or remove examples: at most 10,000 per automation.',
  dataset_input_invalid:
    'Make input.json fit the inputs of the automation (`eigenpal automations get <automation>` lists them).',
  dataset_expected_missing:
    'Add expected.json with the complete output the automation should return, or `{ "$error": ... }` when it should fail.',
  dataset_expected_mismatch:
    "Check whether the expected value or the output schema is wrong. Keep a correct expected value even when the workflow returns something else. A free-text field that only a judge grades can be left out of expected.json: name it in judgedOnly of that judge in the workflow's evaluators, for example .defineEvaluator('note', llmJudge({ prompt, select, judgedOnly: ['summary'] })). A field inside a list is named with [], such as 'issues[].quote'.",
  git_lfs_missing:
    'Install Git LFS (`brew install git-lfs`, `sudo apt install git-lfs` or `winget install GitHub.GitLFS`) and run `git lfs install` before you `git add` the example files.',
};

export interface CheckDatasetInput {
  root: string;
  automation: DiscoveredAutomation;
  /** Example folder names; folders without input.json are ignored, as the server does. */
  examples: string[];
  inputSchema: unknown;
  outputSchema: unknown;
  /** The compiled evaluator plan: fields an `llmJudge` names in `judgedOnly` may be left out of expected.json. */
  evaluation?: unknown;
  /** Whether Git has the LFS filter set up (`git lfs install`). Default: asks git. Tests pass it. */
  lfsReady?: boolean;
}

type Git = (args: string[], input?: string) => { ok: boolean; stdout: string };

function gitIn(cwd: string): Git {
  return (args, input) => {
    const r = spawnSync('git', args, {
      cwd,
      input,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...getProcessEnv(), GIT_TERMINAL_PROMPT: '0' },
    });
    return { ok: r.status === 0, stdout: r.stdout ?? '' };
  };
}

function schemaIssues(
  value: unknown,
  schema: Record<string, unknown>,
  /** Field paths whose absence is fine (judged-only fields of expected.json). */
  optional: readonly string[] = [],
  /**
   * Collects the required fields that are missing, in the form judgedOnly takes (`issues[].quote`, no
   * array positions), and leaves them out of the result: the caller reports them once over all examples.
   */
  missing?: Set<string>
): string[] {
  const judged = optional.map(fieldKey);
  // A judged field may be missing at any depth (`issues[3].quote` under `issues[].quote` or `issues`),
  // but a value that is given must still fit the schema.
  const judgedAway = (field: string) => {
    const key = fieldKey(field);
    return judged.some((j) => key === j || key.startsWith(`${j}.`));
  };
  const kept = datasetSchemaIssues(value, schema).filter(
    (i) => !(i.code === 'missing_required' && judgedAway(i.field))
  );
  for (const i of kept) if (i.code === 'missing_required') missing?.add(judgedPath(i.field));
  return kept.filter((i) => !(missing && i.code === 'missing_required')).map(datasetIssueText);
}

/**
 * A field path as judgedOnly names it: every array position as `[]` (`issues[3].quote` is
 * `issues[].quote`), the documented form the hint suggests.
 */
function judgedPath(path: string): string {
  return path.replace(/\[[^\]]*\]/g, '[]').replace(/^\./, '');
}

/** A field path without array positions: `issues[2].quote`, `issues[].quote` and `issues.quote` are `issues.quote`. */
function fieldKey(path: string): string {
  return path
    .replace(/\[[^\]]*\]/g, '.')
    .split('.')
    .filter(Boolean)
    .join('.');
}

/** Whether an output schema has the field at a judgedOnly path. Unknown shapes count as having it. */
function schemaHasField(schema: unknown, parts: readonly string[]): boolean {
  if (parts.length === 0) return true;
  if (!schema || typeof schema !== 'object') return true;
  const s = schema as Record<string, unknown>;
  const variants = [s.anyOf, s.oneOf, s.allOf].flatMap((v) => (Array.isArray(v) ? v : []));
  if (variants.length) return variants.some((v) => schemaHasField(v, parts));
  if (s.items && typeof s.items === 'object') return schemaHasField(s.items, parts);
  const props = s.properties;
  if (!props || typeof props !== 'object') return true;
  const [head, ...rest] = parts;
  if (Object.hasOwn(props, head!))
    return schemaHasField((props as Record<string, unknown>)[head!], rest);
  return s.additionalProperties !== undefined && s.additionalProperties !== false;
}

/** The names of the plan's `llmJudge` evaluators, or null when the plan is not known. */
function judgeNames(evaluation: unknown): string[] | null {
  const evaluators = (evaluation as { evaluators?: unknown } | null | undefined)?.evaluators;
  if (!evaluators || typeof evaluators !== 'object') return null;
  return Object.entries(evaluators as Record<string, unknown>)
    .filter(([, evaluator]) => (evaluator as { kind?: unknown } | null)?.kind === 'llm_judge')
    .map(([name]) => name);
}

/** Whether the plan has an `exactDiff`, whose `select` may compare only some fields. */
function hasExactDiff(evaluation: unknown): boolean {
  const evaluators = (evaluation as { evaluators?: unknown } | null | undefined)?.evaluators;
  if (!evaluators || typeof evaluators !== 'object') return false;
  return Object.values(evaluators as Record<string, unknown>).some(
    (evaluator) => (evaluator as { kind?: unknown } | null)?.kind === 'exact_diff'
  );
}

/** What to do about required fields expected.json leaves out, for the evaluators this automation has. */
function missingAdvice(
  fields: readonly string[],
  judges: string[] | null,
  exactDiff = false
): string {
  const one = fields.length === 1;
  const list = fields.map((f) => `'${f}'`).join(', ');
  const it = one ? 'it' : 'them';
  // An exactDiff compares only what its select returns: a field it leaves out needs no expected value
  // (b-sonnet R8 #11: the warning read as if the deliberate selection were a mistake).
  if (exactDiff)
    return ` If your exactDiff's select leaves ${list} out and no judge or callback evaluator reads ${it}, expected.json may leave ${it} out too: scores do not change, and this warning can be ignored. Otherwise add ${it} to expected.json with the value${one ? '' : 's'} the automation should return${judges?.length ? `, or, if only the judge ${judges.map((name) => `'${name}'`).join(' or ')} grades ${it}, name ${it} in its judgedOnly (judgedOnly: [${list}])` : ''}.`;
  if (judges === null)
    return ` If only a judge grades ${list}, name ${it} in judgedOnly of that llmJudge (judgedOnly: [${list}]) and expected.json may leave ${it} out; otherwise add ${it} to expected.json.`;
  if (judges.length === 0)
    return ` Add ${it} to expected.json with the value${one ? '' : 's'} the automation should return. If ${one ? 'it is' : 'they are'} free text with no single right value, grade ${it} with an llmJudge and name ${it} in its judgedOnly (judgedOnly: [${list}]); this automation has no llmJudge yet.`;
  const named = judges.map((name) => `'${name}'`).join(' or ');
  return ` If only the judge ${named} grades ${list}, name ${it} in its judgedOnly (judgedOnly: [${list}]) and expected.json may leave ${it} out; otherwise add ${it} to expected.json.`;
}

/** "a, b and 3 more": example names, at most a few. */
function exampleList(names: readonly string[]): string {
  const shown = names.slice(0, 5);
  const more = names.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Output fields an `llmJudge` grades alone (`judgedOnly`): expected.json may leave them out. */
function judgedOnlyFields(evaluation: unknown): string[] {
  const evaluators = (evaluation as { evaluators?: unknown } | null | undefined)?.evaluators;
  if (!evaluators || typeof evaluators !== 'object') return [];
  return Object.values(evaluators as Record<string, unknown>).flatMap((evaluator) => {
    const judged = (evaluator as { judgedOnly?: unknown } | null)?.judgedOnly;
    return Array.isArray(judged) ? judged.filter((p): p is string => typeof p === 'string') : [];
  });
}

/** Git's view of the example files: whether LFS, when the repository tracks them, is set up. */
function lfsDiagnostics(input: {
  root: string;
  files: LocalDatasetFile[];
  lfsReady: boolean | undefined;
}): DatasetDiagnostic[] {
  const { root, files } = input;
  const out: DatasetDiagnostic[] = [];
  const git = gitIn(root);
  if (!git(['rev-parse', '--is-inside-work-tree']).ok) return out;
  // Files with bytes on disk that `git add` would store: are they LFS-tracked?
  const pending = files.filter((f) => f.local && f.size > 0);
  if (pending.length === 0) return out;
  // By stdin: the names of a large dataset are longer than one command line may be.
  const attrs = git(
    ['check-attr', '-z', '--stdin', 'filter'],
    pending.map((f) => `${f.file}\0`).join('')
  ).stdout;
  const parts = attrs.split('\0');
  const tracked = new Set<string>();
  for (let i = 0; i + 2 < parts.length; i += 3) if (parts[i + 2] === 'lfs') tracked.add(parts[i]!);
  const lfsReady = input.lfsReady ?? git(['config', '--get', 'filter.lfs.clean']).ok;
  if (!lfsReady && pending.some((f) => tracked.has(f.file)))
    out.push({
      severity: 'error',
      code: 'git_lfs_missing',
      file: pending[0]!.file,
      message: `Git LFS is not set up here, but the repository's .gitattributes tracks dataset files with it, so \`git add\` would store them as plain bytes.`,
      hint: HINTS.git_lfs_missing!,
      fixable: false,
    });
  return out;
}

/** The findings for one automation's dataset folder. Reads files and asks git; changes nothing. */
export async function checkDataset(input: CheckDatasetInput): Promise<DatasetDiagnostic[]> {
  const { root, automation } = input;
  const { examples, problems, files } = await readLocalDataset(
    root,
    automation.dir,
    input.examples
  );
  const out: DatasetDiagnostic[] = problems.map((p) => ({
    severity: p.severity,
    code: p.code,
    file: p.file,
    line: null,
    column: null,
    message: p.message,
    hint: HINTS[p.code] ?? null,
    fixable: false,
  }));
  const judgedOnly = judgedOnlyFields(input.evaluation);
  // A judgedOnly path that names no output field silences nothing: say so where the warning shows.
  const unknown = isDatasetSchema(input.outputSchema)
    ? judgedOnly.filter((path) => !schemaHasField(input.outputSchema, fieldKey(path).split('.')))
    : [];
  const unknownJudged = unknown.length
    ? ` judgedOnly names ${unknown.map((p) => `'${p}'`).join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not ${unknown.length === 1 ? 'a field' : 'fields'} of the output.`
    : '';
  // Required fields expected.json leaves out, reported once per set of fields over the examples that miss
  // them (not once per example: eight examples without `note` are one finding).
  const withoutExpected: string[] = [];
  const missingBy = new Map<string, { fields: string[]; examples: string[]; file: string }>();
  for (const example of examples) {
    if (isDatasetSchema(input.inputSchema)) {
      const issues = schemaIssues(example.input, input.inputSchema);
      if (issues.length)
        out.push({
          severity: 'error',
          code: 'dataset_input_invalid',
          file: `${example.dir}/input.json`,
          message: `input.json does not fit the inputs of ${automation.name}: ${issues.join('; ')}.`,
          hint: HINTS.dataset_input_invalid!.replace('<automation>', automation.name),
          fixable: false,
        });
    }
    const expected = example.expected;
    if (expected === undefined) withoutExpected.push(example.dir);
    const failureExpected =
      !!expected && typeof expected === 'object' && '$error' in (expected as object);
    if (expected !== undefined && !failureExpected && isDatasetSchema(input.outputSchema)) {
      const missing = new Set<string>();
      const issues = schemaIssues(expected, input.outputSchema, judgedOnly, missing);
      if (missing.size) {
        const fields = [...missing].sort();
        const key = fields.join('\n');
        const group = missingBy.get(key) ?? {
          fields,
          examples: [],
          file: `${example.dir}/expected.json`,
        };
        group.examples.push(example.dir.split('/').pop() ?? example.dir);
        missingBy.set(key, group);
      }
      if (issues.length)
        out.push({
          severity: 'warning',
          code: 'dataset_expected_mismatch',
          file: `${example.dir}/expected.json`,
          message: `expected.json does not fit the output schema of ${automation.name}: ${issues.join('; ')}.${unknownJudged}`,
          hint: HINTS.dataset_expected_mismatch!,
          fixable: false,
        });
    }
  }
  const judges = judgeNames(input.evaluation);
  const exactDiff = hasExactDiff(input.evaluation);
  // An exactDiff has nothing to compare these with: an eval runs them, at full cost, and cannot score them.
  // An example that broken JSON left out is reported above.
  if (exactDiff && withoutExpected.length) {
    const names = withoutExpected.map((dir) => dir.split('/').pop() ?? dir);
    out.push({
      severity: 'warning',
      code: 'dataset_expected_missing',
      file: withoutExpected[0]!,
      message: `${names.length === 1 ? `The example ${names[0]} has` : `${names.length} examples have`} no expected.json${names.length === 1 ? '' : ` (${exampleList(names)})`}: the exactDiff of ${automation.name} has nothing to compare, so no eval can score ${names.length === 1 ? 'it' : 'them'}.`,
      hint: HINTS.dataset_expected_missing!,
      fixable: false,
    });
  }
  for (const group of missingBy.values()) {
    const required = group.fields.map((f) => `${f}: field is required`).join('; ');
    const where =
      group.examples.length === 1
        ? 'expected.json'
        : `expected.json of ${group.examples.length} examples (${exampleList(group.examples)})`;
    out.push({
      severity: 'warning',
      code: 'dataset_expected_mismatch',
      file: group.file,
      message: `${where} does not fit the output schema of ${automation.name}: ${required}.${unknownJudged}${missingAdvice(group.fields, judges, exactDiff)}`,
      hint: HINTS.dataset_expected_mismatch!,
      fixable: false,
    });
  }
  // LFS applies to the files of every example, also those left out for a JSON problem.
  out.push(...lfsDiagnostics({ root, files, lfsReady: input.lfsReady }));
  return out;
}

/** The check `eigenpal check` runs for every automation with a dataset folder. */
export const datasetFolderCheck: DatasetCheck = {
  name: 'dataset-folder',
  check: (input) => checkDataset(input),
};
