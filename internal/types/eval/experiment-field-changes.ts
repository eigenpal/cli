/**
 * Which fields two experiments got right or wrong differently, read from what their exact comparisons
 * recorded. A score says that an example got worse; this says where, and what was expected there.
 */

import { MAX_COMPARISON_MISMATCHES } from './compare-output';

/** One field an exact comparison judged differently in the two experiments. */
export interface ComparedField {
  /** As the evaluator names it, such as `total` or `lines[2]`; `$` is the whole value it compared. */
  path: string;
  evaluator: string;
  /** `broke`: right before, wrong after. `fixed`: wrong before, right after. */
  change: 'broke' | 'fixed';
  /** What the experiment that has it wrong expected, or a note such as `(no extra item)`. */
  expected: unknown;
  /** The wrong value (after for `broke`, before for `fixed`), or a note such as `(missing item)`. */
  actual: unknown;
}

/** One field over all examples: which ones have it wrong now, and which have it right now. */
export interface ComparedFieldSummary {
  /** The path without array positions, such as `lines[]`. */
  field: string;
  evaluator: string;
  broke: string[];
  fixed: string[];
}

type Mismatch = Pick<ComparedField, 'path' | 'expected' | 'actual'>;

/** The comparison's notes in place of a field: it left differences out, or a rule does not fit the data. */
const NOTE = /^\((details truncated\)|rule |selected path missing )/;
/** It stopped inside an array whose items it could not tell apart, so their fields were not compared. */
const ITEMS_NOT_COMPARED = /^\((identity value |duplicate identity\))/;

interface WrongFields {
  /** The differences stored with their values. */
  listed: Mismatch[];
  /** Every field that differs, by `fieldOf`; null when the result does not know them all. */
  all: string[] | null;
}

/**
 * The fields that differ in one evaluator result. Null when it does not name fields: another kind of
 * evaluator, an expected failure, or nothing to compare with.
 */
function wrongFieldsOf(details: unknown): WrongFields | null {
  if (!details || typeof details !== 'object') return null;
  const d = details as Record<string, unknown>;
  if (!Array.isArray(d.mismatches) || d.mode === 'failure-expected' || d.noExpectedData === true)
    return null;
  const stored = d.mismatches.flatMap((item: Record<string, unknown> | null) =>
    typeof item?.path === 'string'
      ? [
          {
            path: item.path || '$',
            expected: item.expected ?? null,
            actual: item.actual ?? null,
          },
        ]
      : []
  );
  const says = (m: Mismatch, note: RegExp) =>
    [m.expected, m.actual].some((value) => typeof value === 'string' && note.test(value));
  const listed = stored.filter((m) => !says(m, NOTE));
  // Agents and workflows in code keep the values of the first differences and the paths of all.
  const paths = d.omittedMismatches
    ? Array.isArray(d.mismatchedPaths)
      ? d.mismatchedPaths.filter((path): path is string => typeof path === 'string')
      : null
    : stored.map((m) => m.path);
  // Its value would say whether the items were compared, but an omitted difference has none.
  const shown = new Set(stored.map((m) => m.path));
  const omittedItem = !!paths?.some((path) => !shown.has(path) && path.includes('['));
  const known =
    paths !== null &&
    !omittedItem &&
    stored.length + Number(d.omittedMismatches ?? 0) < MAX_COMPARISON_MISMATCHES &&
    listed.length === d.mismatches.length &&
    !stored.some((m) => says(m, ITEMS_NOT_COMPARED));
  return { listed, all: known ? [...new Set(paths.map(fieldOf))] : null };
}

/** A path without its array positions: an item can move, so its position does not say which one it is. */
export const fieldOf = (path: string): string => path.replace(/\[\d+\]/g, '[]');

/** Whether `field` is `other` or inside it. */
function within(field: string, other: string): boolean {
  if (field === other || other === '$') return true;
  return field.startsWith(other) && (field[other.length] === '.' || field[other.length] === '[');
}

/**
 * How far around a field nothing may be wrong for it to count as right. Of an array inside an array the
 * comparison can list only the first difference of an item, so there it is the whole outer array.
 */
function scopeOf(field: string): string {
  const outer = field.indexOf('[]') + 2;
  return field.includes('[]', outer) ? field.slice(0, outer) : field;
}

/**
 * What changed between two results of one evaluator on one example. A field was right only when nothing
 * was wrong at it, inside it or around it, in any array item: anything less certain is not listed.
 */
export function fieldChanges(evaluator: string, before: unknown, after: unknown): ComparedField[] {
  const was = wrongFieldsOf(before);
  const now = wrongFieldsOf(after);
  if (!was || !now) return [];
  const wrongOnlyIn = (
    side: WrongFields,
    other: WrongFields,
    change: ComparedField['change']
  ): ComparedField[] => {
    // Without all its wrong fields, an experiment cannot say that one was right.
    const wrong = other.all;
    if (!wrong) return [];
    return side.listed
      .filter(({ path }) => {
        const field = fieldOf(path);
        return !wrong.some((w) => within(field, w) || within(w, scopeOf(field)));
      })
      .map((m) => ({ ...m, evaluator, change }));
  };
  return [...wrongOnlyIn(now, was, 'broke'), ...wrongOnlyIn(was, now, 'fixed')];
}

/** The field changes of all examples by field and evaluator, the one that broke in most examples first. */
export function summarizeFields(
  examples: ReadonlyArray<{ example: string; fields: readonly ComparedField[] }>
): ComparedFieldSummary[] {
  const summaries = new Map<string, ComparedFieldSummary>();
  for (const { example, fields } of examples)
    for (const { path, evaluator, change } of fields) {
      const field = fieldOf(path);
      const key = JSON.stringify([field, evaluator]);
      const summary = summaries.get(key) ?? { field, evaluator, broke: [], fixed: [] };
      if (!summary[change].includes(example)) summary[change].push(example);
      summaries.set(key, summary);
    }
  return [...summaries.values()].sort(
    (a, b) =>
      b.broke.length - a.broke.length ||
      b.fixed.length - a.fixed.length ||
      a.field.localeCompare(b.field) ||
      a.evaluator.localeCompare(b.evaluator)
  );
}
