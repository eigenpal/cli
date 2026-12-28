import { isRecord } from '../core/is-record';
/**
 * Compare expected output (data) to actual execution result (data) for eval.
 * Shared by: eval API route (server-side comparison, streamed to CLI), row comparison UI, metrics.
 *
 * - Expected can be partial: only keys present in expected are checked; actual may have extra keys.
 * - Expected `null` and `""` are labels, not blanks: `null` matches only an actual `null` or absent
 *   key, and `""` only an actual `""`. Skip a field with an `ignore` rule or the `__any__` wildcard.
 * - Nested objects are compared recursively (not as strings).
 * - "__any__" is a wildcard: expected string "__any__" or object { fileId: "__any__" } matches any actual.
 */

const NUM_EPSILON = 1e-6;
const WILDCARD_ANY = '__any__';
export const MAX_UNORDERED_ARRAY_ITEMS = 5_000;
export const MAX_UNORDERED_PAIR_COMPARISONS = 1_000_000;
export const MAX_UNORDERED_COMPARISON_OPERATIONS = 2_000_000;
export const MAX_COMPARISON_MISMATCHES = 200;

/**
 * Absolute slack stamped onto normalized legacy rules when `numericTolerance`
 * was omitted. Comparison itself uses historical relative epsilon in that case;
 * this constant is only the normalize/details stand-in and the unit for explicit
 * absolute tolerances.
 */
export const DEFAULT_EXACT_DIFF_NUMERIC_TOLERANCE = NUM_EPSILON;

export const EXACT_DIFF_ARRAY_ITEMS = ['at_least', 'at_most', 'exactly'] as const;
export type ExactDiffArrayItems = (typeof EXACT_DIFF_ARRAY_ITEMS)[number];

export interface ExactDiffPathRule {
  /** Exclude this path and every descendant from comparison. */
  ignore?: true;
  /** Array matching mode at this path. Omitted = ordered. */
  order?: 'ordered' | 'unordered';
  /**
   * How expected and actual array items relate. Arrays only. Omitted = `at_least`.
   * Independent of `order`. Ordered arrays use positional prefix matching
   * (`at_least` = expected is a prefix of actual; `at_most` = actual is a prefix
   * of expected; `exactly` = equal-length positional). Unordered arrays match
   * distinct items in any order.
   */
  items?: ExactDiffArrayItems;
  /**
   * Relative object-field path(s) used to pair unordered array items by identity.
   * Applies only at the array path where it is set (not inherited) and only to
   * unordered arrays of objects. Omitted = structural compatibility matching.
   * Identity type and value must both match (numeric `10` differs from `'10'`).
   */
  matchBy?: string | readonly string[];
  /** Whether actual objects may contain keys absent from expected. Objects only. */
  allowExtraFields?: boolean;
  /**
   * Maximum absolute difference for numeric leaves at or under this path.
   * Omitted = inherit, then historical relative epsilon (not this field as 1e-6).
   */
  numericTolerance?: number;
}

export type ExactDiffRules = Readonly<Record<string, ExactDiffPathRule>>;

export interface OutputComparisonOptions {
  /** Dot-paths to arrays whose expected items may match actual items in any order. */
  unorderedPaths?: readonly string[];
  /**
   * Maximum absolute difference between numeric values that still matches.
   * When omitted, comparison uses historical relative epsilon (`|a-e|/max(|a|,|e|) < 1e-6`,
   * with a zero-magnitude special case). Explicit `0` is exact absolute match.
   */
  numericTolerance?: number;
  /**
   * Whether actual objects may contain keys absent from expected objects.
   * Also controls extra array items when `rules` is not set.
   */
  allowExtraFields?: boolean;
  /** Per-path comparison rules. When set, inherited effective rules override the globals above. */
  rules?: ExactDiffRules;
}

interface EffectivePathRule {
  order: 'ordered' | 'unordered';
  items: ExactDiffArrayItems;
  allowExtraFields: boolean;
  /** `undefined` means historical relative epsilon, not absolute 1e-6. */
  numericTolerance?: number;
  /** Normalized identity paths at this array path only; not inherited. */
  matchBy?: string[];
}

const MATCH_BY_ONLY_UNORDERED_OBJECTS =
  '(rule `matchBy` applies only to unordered arrays of objects)';
const IDENTITY_VALUE_MISSING = '(identity value missing)';
const IDENTITY_VALUE_NOT_SCALAR = '(identity value must be a JSON scalar)';
const DUPLICATE_IDENTITY = '(duplicate identity)';

type IdentityAtom =
  readonly ['s', string] | readonly ['n', number] | readonly ['b', boolean] | readonly ['z'];

export function normalizeExactDiffMatchBy(matchBy: string | readonly string[]): string[] {
  return (Array.isArray(matchBy) ? [...matchBy] : [matchBy]).map((path) => path.trim());
}

interface InternalComparisonOptions {
  unorderedPaths: ReadonlySet<string>;
  numericTolerance?: number;
  allowExtraFields: boolean;
  rules: ExactDiffRules | null;
  trackUnorderedWork: boolean;
  unorderedBudget: {
    remainingPairs: number;
    remainingOperations: number;
    exceeded: boolean;
    reason?: UnorderedLimit;
    /** Outermost unordered array whose matching ran out of budget. */
    path?: string;
    details?: Record<string, unknown>;
  };
  /**
   * Narrow unordered candidates by exact text fields before probing ({@link unorderedCandidates}).
   * Off only in tests that check the index changes no result.
   */
  indexUnorderedCandidates: boolean;
  /**
   * True while a comparison only asks whether two values match (an unordered or alignment probe, whose
   * differences are thrown away): no report is aligned then, so probing stays linear in the values.
   */
  probing: boolean;
  /** Work left for aligning reports by content, over the whole comparison (never the verdict's budget). */
  alignmentBudget: { remainingOperations: number; active: boolean };
  /** Arrays whose extra output items `at_least` accepted (outside probes only). */
  allowedExtraItems: AllowedExtraItems[];
}

/** Item comparisons all report alignments of one comparison may make together. */
const MAX_ALIGNMENT_OPERATIONS = 1_000_000;

/** An alignment's own match test: only the answer is used, so it stops at the first difference. */
function alignmentProbe(options: InternalComparisonOptions): boolean {
  return options.probing && options.alignmentBudget.active;
}

/** Runs `check` as a probe: the verdict as usual, but no differences report is aligned. */
function probe<T>(options: InternalComparisonOptions, check: () => T): T {
  const was = options.probing;
  options.probing = true;
  try {
    return check();
  } finally {
    options.probing = was;
  }
}

export function tokenizeEvalPath(path: string): string[] {
  if (!path || path === '$') return [];
  return path.match(/[^.[\]]+|\[\]|\[\d+\]/g) ?? [];
}

export function normalizeEvalPath(path: string): string {
  if (!path || path === '$') return path || '$';
  return path.replace(/\[\d+\]/g, '[]');
}

function evalPathTokenMatches(pattern: string, candidate: string): boolean {
  return pattern === candidate || (pattern === '[]' && /^\[\d+\]$/.test(candidate));
}

/** True when `descendant` is strictly nested under `ancestor` (`$` is the full-output root). */
export function evalPathIsDescendant(descendant: string, ancestor: string): boolean {
  if (descendant === ancestor) return false;
  if (ancestor === '$' || ancestor === '') return descendant !== '$' && descendant !== '';
  const ancestorTokens = tokenizeEvalPath(ancestor);
  const descendantTokens = tokenizeEvalPath(descendant);
  return (
    descendantTokens.length > ancestorTokens.length &&
    ancestorTokens.every((token, index) =>
      evalPathTokenMatches(token, descendantTokens[index] ?? '')
    )
  );
}

/**
 * A sole trailing item path (`lineItems[]`, `groups[].members[]`) names the
 * parent array as the comparison root and keeps the `[]` key as an item
 * override. Leaf paths such as `lineItems[].qty` stay leaf selections.
 */
function scopeRootForRulePath(path: string): string {
  if (!path.endsWith('[]')) return path;
  const parent = path.slice(0, -2);
  return parent.length > 0 ? parent : path;
}

/**
 * Rule keys that should be compared as roots. `$` (or an empty map) means the full
 * output; descendant keys of an ancestor selection are overrides, not extra scopes.
 */
export function selectExactDiffRulePaths(rules: ExactDiffRules): string[] | null {
  const keys = Object.entries(rules)
    .filter(([, rule]) => rule.ignore !== true)
    .map(([path]) => path);
  if (keys.length === 0 || keys.includes('$')) return null;
  const roots = keys.filter(
    (key) => !keys.some((other) => other !== key && evalPathIsDescendant(key, other))
  );
  const selected: string[] = [];
  for (const key of roots) {
    const scope = scopeRootForRulePath(key);
    if (!selected.includes(scope)) selected.push(scope);
  }
  return selected;
}

function ancestorRulePaths(path: string): string[] {
  const ancestors = ['$'];
  const tokens = tokenizeEvalPath(normalizeEvalPath(path));
  let current = '';
  for (const token of tokens) {
    current =
      token === '[]' || token.startsWith('[')
        ? `${current}${token}`
        : current
          ? `${current}.${token}`
          : token;
    ancestors.push(current);
  }
  return ancestors;
}

function effectiveRule(path: string, options: InternalComparisonOptions): EffectivePathRule {
  const normalized = normalizeEvalPath(path);
  const result: EffectivePathRule = {
    order: options.unorderedPaths.has(normalized) ? 'unordered' : 'ordered',
    items: options.allowExtraFields ? 'at_least' : 'exactly',
    allowExtraFields: options.allowExtraFields,
    numericTolerance: options.numericTolerance,
  };
  if (!options.rules) return result;

  result.order = options.unorderedPaths.has(normalized) ? 'unordered' : 'ordered';
  result.items = 'at_least';
  result.allowExtraFields = true;
  result.numericTolerance = undefined;

  for (const ancestor of ancestorRulePaths(path)) {
    const rule = options.rules[ancestor];
    if (!rule) continue;
    if (rule.order !== undefined) result.order = rule.order;
    if (rule.items !== undefined) result.items = rule.items;
    if (rule.allowExtraFields !== undefined) result.allowExtraFields = rule.allowExtraFields;
    if (rule.numericTolerance !== undefined) result.numericTolerance = rule.numericTolerance;
  }
  // matchBy is identity for this array path only — do not inherit from ancestors.
  const exactRule = options.rules[normalized] ?? options.rules[path];
  if (exactRule?.matchBy !== undefined) {
    result.matchBy = normalizeExactDiffMatchBy(exactRule.matchBy);
  }
  return result;
}

function valuesAtRulePath(tree: unknown, rulePath: string): unknown[] {
  if (rulePath === '$') return tree === undefined ? [] : [tree];
  let current: unknown[] = [tree];
  for (const token of tokenizeEvalPath(rulePath)) {
    const next: unknown[] = [];
    for (const value of current) {
      if (token === '[]') {
        if (Array.isArray(value)) next.push(...value);
        continue;
      }
      if (isRecord(value) && Object.hasOwn(value, token)) next.push(value[token]);
    }
    current = next;
    if (current.length === 0) return [];
  }
  return current;
}

/**
 * The strictness 0.x gave every path an exact comparison selected: `allowExtraFields` with the matching
 * `items` (`true` with `at_least`, `false` with `exactly`). The 1.0 migration writes it on each old
 * `paths` entry, whatever sits there. It says how strictly that subtree compares, so on a scalar it has
 * nothing to loosen or tighten: there it is not a misapplied rule, nor is the `order` of an old
 * `unorderedPaths` entry written beside it (0.x ignored both and scored the value).
 */
function isPathStrictness(rule: ExactDiffPathRule): boolean {
  return (
    (rule.allowExtraFields === true && rule.items === 'at_least') ||
    (rule.allowExtraFields === false && rule.items === 'exactly')
  );
}

function diagnoseMisappliedRules(
  expected: unknown,
  rules: ExactDiffRules
): OutputComparisonMismatch[] {
  const mismatches: OutputComparisonMismatch[] = [];
  for (const [path, rule] of Object.entries(rules)) {
    if (rule.ignore === true) continue;
    const values = valuesAtRulePath(expected, path);
    if (values.length === 0) continue;
    const allScalar = values.every((value) => !isRecord(value) && !Array.isArray(value));
    const allNonArray = values.every((value) => !Array.isArray(value));
    const sample = values[0];
    // Containers can inherit type-specific fields to descendants. Only flag
    // fields attached to scalar leaves where they cannot apply or inherit.
    if (path.endsWith('[]')) {
      const arrayPath = path.slice(0, -2);
      const itemActual = values[0] ?? '(item scope)';
      if (rule.order !== undefined) {
        mismatches.push({
          path,
          expected: `(rule \`order\` belongs on the array path \`${arrayPath}\`, not the item path \`${path}\`)`,
          actual: itemActual,
        });
      }
      if (rule.items !== undefined) {
        mismatches.push({
          path,
          expected: `(rule \`items\` belongs on the array path \`${arrayPath}\`, not the item path \`${path}\`)`,
          actual: itemActual,
        });
      }
      if (rule.matchBy !== undefined) {
        mismatches.push({
          path,
          expected: `(rule \`matchBy\` belongs on the array path \`${arrayPath}\`, not the item path \`${path}\`)`,
          actual: itemActual,
        });
      }
    } else if (allScalar && !isPathStrictness(rule)) {
      if (rule.order !== undefined) {
        mismatches.push({
          path,
          expected: '(rule `order` applies only to arrays)',
          actual: sample,
        });
      }
      if (rule.items !== undefined) {
        mismatches.push({
          path,
          expected: '(rule `items` applies only to arrays)',
          actual: sample,
        });
      }
      if (rule.allowExtraFields !== undefined) {
        mismatches.push({
          path,
          expected: '(rule `allowExtraFields` applies only to objects)',
          actual: sample,
        });
      }
    }
    if (rule.matchBy !== undefined && allNonArray && !path.endsWith('[]')) {
      mismatches.push({
        path,
        expected: MATCH_BY_ONLY_UNORDERED_OBJECTS,
        actual: sample,
      });
    }
  }
  return mismatches;
}

/** A safety limit of unordered matching; hitting one makes the comparison an error, not a difference. */
export type UnorderedLimit = 'array-items' | 'candidate-pairs' | 'recursive-operations';

function exceedUnorderedBudget(
  options: InternalComparisonOptions,
  reason: UnorderedLimit,
  details: Record<string, unknown>
): void {
  if (options.unorderedBudget.exceeded) return;
  options.unorderedBudget.exceeded = true;
  options.unorderedBudget.reason = reason;
  options.unorderedBudget.details = details;
}

function unorderedLimitMessage(reason: UnorderedLimit, path: string): string {
  const at = path ? ` at \`${path}\`` : '';
  if (reason === 'array-items')
    return `Unordered comparison${at} supports at most ${MAX_UNORDERED_ARRAY_ITEMS} items per array.`;
  if (reason === 'candidate-pairs')
    return `Unordered comparison${at} needed more than ${MAX_UNORDERED_PAIR_COMPARISONS} candidate item pairs.`;
  return `Unordered comparison${at} needed more than ${MAX_UNORDERED_COMPARISON_OPERATIONS} recursive comparisons.`;
}

function isWildcard(value: unknown): boolean {
  if (value === WILDCARD_ANY) return true;
  return isRecord(value) && value.fileId === WILDCARD_ANY;
}

/** Expected `null` means "this field stays empty": an absent actual key satisfies it too. */
function nullExpectationMet(expected: unknown, actual: unknown): boolean {
  return expected === null && (actual === null || actual === undefined);
}

function numbersMatch(actual: number, expected: number, tolerance?: number): boolean {
  if (actual === expected) return true;
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return false;
  if (tolerance === undefined) {
    if (actual === 0 || expected === 0) return Math.abs(actual - expected) < NUM_EPSILON;
    const maxMagnitude = Math.max(Math.abs(actual), Math.abs(expected));
    return Math.abs(actual - expected) / maxMagnitude < NUM_EPSILON;
  }
  return Math.abs(actual - expected) <= tolerance;
}

function coerceStringToPrimitive(value: string): unknown {
  const lower = value.toLowerCase().trim();
  if (lower === 'true' || lower === 'yes') return true;
  if (lower === 'false' || lower === 'no') return false;
  if (value !== '' && !Number.isNaN(Number(value))) return Number(value);
  return value;
}

/** Compare two leaf values with type coercion and numeric tolerance. */
export function valuesMatch(
  actual: unknown,
  expected: unknown,
  options: { numericTolerance?: number } = {}
): boolean {
  const numericTolerance = options.numericTolerance;
  if (actual === expected) return true;
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  if (isWildcard(expected)) return true;
  if (typeof actual === 'boolean' && typeof expected === 'string') {
    const coerced = coerceStringToPrimitive(expected);
    if (typeof coerced === 'boolean') return actual === coerced;
  }
  if (typeof expected === 'boolean' && typeof actual === 'string') {
    const coerced = coerceStringToPrimitive(actual);
    if (typeof coerced === 'boolean') return expected === coerced;
  }
  if (typeof actual === 'number' && typeof expected === 'number') {
    return numbersMatch(actual, expected, numericTolerance);
  }
  if (typeof actual === 'number' && typeof expected === 'string') {
    const coerced = coerceStringToPrimitive(expected);
    if (typeof coerced === 'number') return numbersMatch(actual, coerced, numericTolerance);
  }
  if (typeof expected === 'number' && typeof actual === 'string') {
    const coerced = coerceStringToPrimitive(actual);
    if (typeof coerced === 'number') return numbersMatch(expected, coerced, numericTolerance);
  }
  if (typeof actual === 'string' && typeof expected === 'string') {
    const actualNum = Number(actual);
    const expectedNum = Number(expected);
    if (
      !Number.isNaN(actualNum) &&
      !Number.isNaN(expectedNum) &&
      actual !== '' &&
      expected !== ''
    ) {
      return numbersMatch(actualNum, expectedNum, numericTolerance);
    }
    return expected === actual;
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    return actual.every((val, idx) => valuesMatch(val, expected[idx], options));
  }
  if (isRecord(actual) && isRecord(expected)) {
    return Object.keys(expected).every((key) => valuesMatch(actual[key], expected[key], options));
  }
  try {
    return JSON.stringify(actual) === JSON.stringify(expected);
  } catch {
    return String(actual) === String(expected);
  }
}

export interface OutputComparisonMismatch {
  path: string;
  expected: unknown;
  actual: unknown;
}

export interface OutputComparisonResult {
  noExpectedData: boolean;
  passed: boolean;
  matchedFields: number;
  totalFields: number;
  mismatches: OutputComparisonMismatch[];
  /**
   * Arrays whose extra output items matched because of `items: 'at_least'` (the default): not a difference,
   * but said, so an extra item that passed is never silent. Set only when there is one.
   */
  allowedExtraItems?: AllowedExtraItems[];
  /**
   * Set when the comparison could not finish: unordered matching hit one of its safety limits. The
   * result is then no verdict on the output (`passed` is false and the scores are partial); callers
   * report it as an evaluator error, not as a difference in a field.
   */
  error?: OutputComparisonError;
}

export interface OutputComparisonError {
  message: string;
  /** Array path whose matching hit the limit. */
  path: string;
  limit: UnorderedLimit;
  details: Record<string, unknown>;
}

/** An array whose output had more items than expected, accepted by `items: 'at_least'`. */
export interface AllowedExtraItems {
  path: string;
  /** How many output items it had beyond the expected ones. */
  extra: number;
}

/** At most this many arrays with allowed extra items are reported per comparison. */
const MAX_ALLOWED_EXTRA_REPORTS = 20;

function appendExtraFieldMismatches(
  entries: [string, unknown][],
  path: string,
  mismatches: OutputComparisonMismatch[]
): void {
  const visibleCount = Math.min(
    entries.length,
    Math.max(0, MAX_COMPARISON_MISMATCHES - mismatches.length)
  );
  for (const [key, actual] of entries.slice(0, visibleCount)) {
    mismatches.push({
      path: path ? `${path}.${key}` : key,
      expected: '(no extra field)',
      actual,
    });
  }

  const omittedCount = entries.length - visibleCount;
  if (omittedCount > 0 && mismatches.length <= MAX_COMPARISON_MISMATCHES) {
    mismatches.push({
      path,
      expected: `(${omittedCount} additional extra fields omitted)`,
      actual: '(details truncated)',
    });
  }
}

function partialMatch(
  expected: unknown,
  actual: unknown,
  path: string,
  mismatches: OutputComparisonMismatch[],
  options: InternalComparisonOptions
): boolean {
  if (options.trackUnorderedWork) {
    if (options.unorderedBudget.remainingOperations <= 0) {
      exceedUnorderedBudget(options, 'recursive-operations', {
        maxOperations: MAX_UNORDERED_COMPARISON_OPERATIONS,
      });
      return false;
    }
    options.unorderedBudget.remainingOperations--;
  }

  if (expected === undefined || nullExpectationMet(expected, actual)) return true;
  if (isWildcard(expected)) return true;

  const rule = effectiveRule(path, options);

  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      mismatches.push({ path, expected, actual });
      return false;
    }
    if (rule.matchBy && rule.matchBy.length > 0 && rule.order !== 'unordered') {
      mismatches.push({
        path,
        expected: MATCH_BY_ONLY_UNORDERED_OBJECTS,
        actual: {
          order: rule.order,
          expectedItems: expected.length,
          actualItems: actual.length,
        },
      });
      return false;
    }
    const matched =
      rule.order === 'unordered'
        ? unorderedArrayMatch(expected, actual, path, mismatches, options, rule)
        : orderedPrefixMatch(expected, actual, path, mismatches, options, rule.items);
    // Unwinding outward, the outermost unordered array names the limit the user hit.
    if (rule.order === 'unordered' && options.unorderedBudget.exceeded)
      options.unorderedBudget.path = path;
    if (
      matched &&
      rule.items === 'at_least' &&
      actual.length > expected.length &&
      !options.probing &&
      options.allowedExtraItems.length < MAX_ALLOWED_EXTRA_REPORTS
    )
      options.allowedExtraItems.push({ path, extra: actual.length - expected.length });
    return matched;
  }

  if (isRecord(expected) && isRecord(actual)) {
    let allMatch = true;
    for (const [key, expectedVal] of Object.entries(expected)) {
      if (expectedVal === undefined) continue;
      const childPath = path ? `${path}.${key}` : key;
      if (!partialMatch(expectedVal, actual[key], childPath, mismatches, options)) {
        allMatch = false;
        if (alignmentProbe(options)) return false;
      }
      if (options.unorderedBudget.exceeded) return false;
    }
    if (!rule.allowExtraFields) {
      const extraEntries = Object.entries(actual).filter(([key]) => !Object.hasOwn(expected, key));
      if (extraEntries.length > 0) {
        appendExtraFieldMismatches(extraEntries, path, mismatches);
        allMatch = false;
      }
    }
    return allMatch;
  }

  if (valuesMatch(actual, expected, { numericTolerance: rule.numericTolerance })) return true;
  mismatches.push({ path, expected, actual });
  return false;
}

function childPath(path: string, index: number): string {
  return path ? `${path}[${index}]` : `[${index}]`;
}

function withinUnorderedItemLimit(
  expected: unknown[],
  actual: unknown[],
  options: InternalComparisonOptions
): boolean {
  if (expected.length <= MAX_UNORDERED_ARRAY_ITEMS && actual.length <= MAX_UNORDERED_ARRAY_ITEMS)
    return true;
  exceedUnorderedBudget(options, 'array-items', {
    maxItems: MAX_UNORDERED_ARRAY_ITEMS,
    expectedItems: expected.length,
    actualItems: actual.length,
  });
  return false;
}

function chargeArrayMatchBudget(
  requiredPairs: number,
  options: InternalComparisonOptions
): boolean {
  if (requiredPairs > options.unorderedBudget.remainingPairs) {
    exceedUnorderedBudget(options, 'candidate-pairs', {
      maxPairComparisons: MAX_UNORDERED_PAIR_COMPARISONS,
      requiredPairComparisons: requiredPairs,
      remainingPairComparisons: options.unorderedBudget.remainingPairs,
    });
    return false;
  }
  options.unorderedBudget.remainingPairs -= requiredPairs;
  return true;
}

/** Signatures (sets of exact text fields) indexed per array before falling back to probing every pair. */
const MAX_CANDIDATE_SIGNATURES = 64;

/**
 * A string `valuesMatch` equates only with the identical string: not the `__any__` wildcard, not
 * numeric, not a yes/no word.
 */
function isExactText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== WILDCARD_ANY &&
    typeof coerceStringToPrimitive(value) === 'string'
  );
}

/** Index key of one value against an expected exact text or `null`; null when it can match neither. */
function exactAtomKey(value: unknown): string | null {
  if (value === null || value === undefined) return 'z';
  return typeof value === 'string' ? `s${value}` : null;
}

/**
 * For each expected item, the actual items it could match, in ascending index order. An expected
 * object's top-level fields holding exact text or `null` (and an expected item that is exact text or
 * `null`) compare by identity under every rule: a field match needs the identical string, and `null`
 * needs `null` or an absent key. So an actual item whose value differs at any of those fields can never
 * match, and the index skips probing it. Items without such fields are probed against every actual
 * item, as before. The match graph, and so the matching and the report, is the same as probing every pair.
 */
function unorderedCandidates(expected: unknown[], actual: unknown[]): number[][] {
  const everyActual = actual.map((_, index) => index);
  const nonRecordActual = everyActual.filter((index) => !isRecord(actual[index]));
  const indexes = new Map<string, Map<string, number[]>>();

  const signatureOf = (item: unknown): string[] | null => {
    if (item === undefined || isWildcard(item)) return null;
    if (item === null || isExactText(item)) return [];
    if (!isRecord(item)) return null;
    const fields = Object.keys(item)
      .filter((field) => item[field] === null || isExactText(item[field]))
      .sort();
    return fields.length > 0 ? fields : null;
  };
  const keyOf = (item: unknown, fields: string[]): string | null => {
    if (fields.length === 0) return exactAtomKey(item);
    if (!isRecord(item)) return null;
    const atoms: string[] = [];
    for (const field of fields) {
      const atom = exactAtomKey(item[field]);
      if (atom === null) return null;
      atoms.push(atom);
    }
    return JSON.stringify(atoms);
  };

  return expected.map((item) => {
    const fields = signatureOf(item);
    if (fields === null) return everyActual;
    const signature = JSON.stringify(fields);
    let index = indexes.get(signature);
    if (!index) {
      if (indexes.size >= MAX_CANDIDATE_SIGNATURES) return everyActual;
      index = new Map();
      for (let actualIndex = 0; actualIndex < actual.length; actualIndex++) {
        const key = keyOf(actual[actualIndex], fields);
        if (key === null) continue;
        const bucket = index.get(key);
        if (bucket) bucket.push(actualIndex);
        else index.set(key, [actualIndex]);
      }
      indexes.set(signature, index);
    }
    const bucket = index.get(keyOf(item, fields)!) ?? [];
    // Exact text proves an object can't match a non-object, but probing those few costs nothing.
    if (fields.length === 0 || nonRecordActual.length === 0) return bucket;
    return mergeAscending(bucket, nonRecordActual);
  });
}

function mergeAscending(left: number[], right: number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (j >= right.length || (i < left.length && left[i]! < right[j]!)) out.push(left[i++]!);
    else out.push(right[j++]!);
  }
  return out;
}

function appendCappedMismatches(
  path: string,
  mismatches: OutputComparisonMismatch[],
  extras: OutputComparisonMismatch[],
  omittedLabel: string
): void {
  const visible = extras.slice(0, Math.max(0, MAX_COMPARISON_MISMATCHES - mismatches.length));
  mismatches.push(...visible);
  const omitted = extras.length - visible.length;
  if (omitted > 0) {
    mismatches.push({
      path,
      expected: `(${omitted} additional ${omittedLabel} omitted)`,
      actual: '(details truncated)',
    });
  }
}

/**
 * Ordered positional matching. `at_least` requires expected to match actual from
 * index 0 (trailing actual extras allowed). `at_most` is the reverse: actual must
 * match expected from index 0 (trailing expected extras allowed). `exactly` is
 * equal-cardinality positional comparison.
 *
 * The verdict is positional. When it fails and the two arrays differ in length, the
 * report is made from an alignment by content instead ({@link alignedMismatches}): one
 * item added or dropped in the middle reads as that one item, not as every item after
 * it differing.
 */
function orderedPrefixMatch(
  expected: unknown[],
  actual: unknown[],
  path: string,
  mismatches: OutputComparisonMismatch[],
  options: InternalComparisonOptions,
  items: ExactDiffArrayItems
): boolean {
  const pairCount =
    items === 'at_most' ? Math.min(expected.length, actual.length) : expected.length;
  const positional: OutputComparisonMismatch[] = [];
  // Arrays of different lengths are reported from an alignment: the positional pass only decides the
  // verdict, so it aligns nothing inside the items (that report is likely thrown away).
  const realign = expected.length !== actual.length && !options.probing;
  const matchAt = (i: number) =>
    partialMatch(expected[i], actual[i], childPath(path, i), positional, options);
  let allMatch = true;
  for (let i = 0; i < pairCount; i++) {
    if (!(realign ? probe(options, () => matchAt(i)) : matchAt(i))) {
      allMatch = false;
      if (alignmentProbe(options)) return false;
    }
    if (options.unorderedBudget.exceeded) {
      mismatches.push(...positional);
      return false;
    }
  }
  if (items !== 'at_least' && actual.length > expected.length) {
    const extra: OutputComparisonMismatch[] = [];
    for (let i = expected.length; i < actual.length; i++) {
      extra.push({
        path: childPath(path, i),
        expected: '(no extra item)',
        actual: actual[i],
      });
    }
    appendCappedMismatches(path, positional, extra, 'extra items');
    allMatch = false;
  }
  if (allMatch) return true;
  const aligned = realign ? alignedMismatches(expected, actual, path, options, items) : null;
  const report = aligned && aligned.length > 0 ? aligned : positional;
  appendCappedMismatches(path, mismatches, report, 'array differences');
  return false;
}

/** Longest arrays the report aligns by content (an alignment compares every pair of items). */
const MAX_ALIGNED_ARRAY_ITEMS = 200;

/**
 * The differences of two ordered arrays of different lengths, item by item after aligning them by content:
 * the longest run of items that match in order is kept in place, and between those, items are paired in
 * order (a changed item reports its fields), with an item left over reported as missing or extra.
 * Null when the arrays are too long to align or the comparison ran out of budget.
 */
function alignedMismatches(
  expected: unknown[],
  actual: unknown[],
  path: string,
  options: InternalComparisonOptions,
  items: ExactDiffArrayItems
): OutputComparisonMismatch[] | null {
  if (expected.length > MAX_ALIGNED_ARRAY_ITEMS || actual.length > MAX_ALIGNED_ARRAY_ITEMS)
    return null;
  const budget = options.alignmentBudget;
  if (budget.active) return alignWithin(expected, actual, path, options, items);
  if (expected.length * actual.length > budget.remainingOperations) return null;
  // The alignment only shapes the report: it runs on a budget of its own, and the verdict's budget
  // (unordered matching) is left as it was, so a report never changes a score.
  const verdict = { track: options.trackUnorderedWork, budget: options.unorderedBudget };
  const own = {
    remainingPairs: budget.remainingOperations,
    remainingOperations: budget.remainingOperations,
    exceeded: false,
  };
  options.trackUnorderedWork = true;
  options.unorderedBudget = own;
  budget.active = true;
  try {
    return alignWithin(expected, actual, path, options, items);
  } finally {
    budget.active = false;
    budget.remainingOperations = Math.max(0, own.remainingOperations);
    options.trackUnorderedWork = verdict.track;
    options.unorderedBudget = verdict.budget;
  }
}

function alignWithin(
  expected: unknown[],
  actual: unknown[],
  path: string,
  options: InternalComparisonOptions,
  items: ExactDiffArrayItems
): OutputComparisonMismatch[] | null {
  if (options.unorderedBudget.exceeded) return null;
  const n = expected.length;
  const m = actual.length;
  const same: boolean[][] = [];
  for (let i = 0; i < n; i++) {
    const row: boolean[] = [];
    for (let j = 0; j < m; j++) {
      row.push(
        probe(options, () => partialMatch(expected[i], actual[j], childPath(path, i), [], options))
      );
      if (options.unorderedBudget.exceeded) return null;
    }
    same.push(row);
  }
  // Longest common subsequence, filled from the end so the walk below goes forward.
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i]![j] = same[i]![j]
        ? lcs[i + 1]![j + 1]! + 1
        : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: OutputComparisonMismatch[] = [];
  const gap = (fromI: number, toI: number, fromJ: number, toJ: number) => {
    const paired = Math.min(toI - fromI, toJ - fromJ);
    for (let k = 0; k < paired; k++)
      partialMatch(
        expected[fromI + k],
        actual[fromJ + k],
        childPath(path, fromI + k),
        out,
        options
      );
    // `at_most` allows expected items the output leaves out at the end, `at_least` extra output items there.
    if (items !== 'at_most' || toI < n)
      for (let i = fromI + paired; i < toI; i++)
        out.push({ path: childPath(path, i), expected: expected[i], actual: '(missing item)' });
    for (let j = fromJ + paired; j < toJ; j++) {
      if (items === 'at_least' && toI >= n) break;
      out.push({ path: childPath(path, j), expected: '(no extra item)', actual: actual[j] });
    }
  };
  let i = 0;
  let j = 0;
  let gapI = 0;
  let gapJ = 0;
  while (i < n && j < m) {
    if (same[i]![j] && lcs[i]![j] === lcs[i + 1]![j + 1]! + 1) {
      gap(gapI, i, gapJ, j);
      i += 1;
      j += 1;
      gapI = i;
      gapJ = j;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) i += 1;
    else j += 1;
  }
  gap(gapI, n, gapJ, m);
  return options.unorderedBudget.exceeded ? null : out;
}

function identityAtom(value: unknown): IdentityAtom | null {
  if (value === null) return ['z'];
  if (typeof value === 'string') return ['s', value];
  if (typeof value === 'boolean') return ['b', value];
  if (typeof value === 'number' && Number.isFinite(value)) return ['n', value];
  return null;
}

function identityKey(atoms: IdentityAtom[]): string {
  return JSON.stringify(atoms);
}

function identityPreview(atoms: IdentityAtom[]): unknown[] {
  return atoms.map((atom) => {
    if (atom[0] === 's') {
      return atom[1].length > 80 ? `${atom[1].slice(0, 80)}...` : atom[1];
    }
    if (atom[0] === 'n') return atom[1];
    if (atom[0] === 'b') return atom[1];
    return null;
  });
}

function readRelativeObjectPath(
  item: Record<string, unknown>,
  relPath: string
): { kind: 'missing'; path: string } | { kind: 'ok'; value: unknown } {
  let current: unknown = item;
  let walked = '';
  for (const token of tokenizeEvalPath(relPath)) {
    walked = walked ? `${walked}.${token}` : token;
    if (
      token === '[]' ||
      /^\[\d+\]$/.test(token) ||
      !isRecord(current) ||
      !Object.hasOwn(current, token)
    ) {
      return { kind: 'missing', path: walked };
    }
    current = current[token];
  }
  if (current === undefined) return { kind: 'missing', path: relPath };
  return { kind: 'ok', value: current };
}

function extractItemIdentity(
  item: Record<string, unknown>,
  matchBy: string[],
  itemPath: string
):
  | { ok: true; key: string; atoms: IdentityAtom[] }
  | { ok: false; mismatches: OutputComparisonMismatch[] } {
  const atoms: IdentityAtom[] = [];
  const failures: OutputComparisonMismatch[] = [];
  for (const relPath of matchBy) {
    const read = readRelativeObjectPath(item, relPath);
    const fieldPath = `${itemPath}.${relPath}`;
    if (read.kind === 'missing') {
      failures.push({
        path: fieldPath,
        expected: IDENTITY_VALUE_MISSING,
        actual: '(missing)',
      });
      continue;
    }
    const atom = identityAtom(read.value);
    if (!atom) {
      failures.push({
        path: fieldPath,
        expected: IDENTITY_VALUE_NOT_SCALAR,
        actual: read.value,
      });
      continue;
    }
    atoms.push(atom);
  }
  if (failures.length > 0) return { ok: false, mismatches: failures };
  return { ok: true, key: identityKey(atoms), atoms };
}

function chargeIdentityMatchBudget(
  expected: unknown[],
  actual: unknown[],
  options: InternalComparisonOptions
): boolean {
  if (!withinUnorderedItemLimit(expected, actual, options)) return false;
  const requiredPairs = expected.length + actual.length;
  if (requiredPairs > options.unorderedBudget.remainingPairs) {
    exceedUnorderedBudget(options, 'candidate-pairs', {
      maxPairComparisons: MAX_UNORDERED_PAIR_COMPARISONS,
      requiredPairComparisons: requiredPairs,
      remainingPairComparisons: options.unorderedBudget.remainingPairs,
    });
    return false;
  }
  options.unorderedBudget.remainingPairs -= requiredPairs;
  return true;
}

type IndexedIdentity = { index: number; key: string; atoms: IdentityAtom[] };

type ClassifiedIdentity =
  | { kind: 'non-object'; index: number }
  | { kind: 'invalid'; index: number; mismatches: OutputComparisonMismatch[] }
  | { kind: 'ok'; identity: IndexedIdentity };

function classifyIdentityItems(
  items: unknown[],
  matchBy: string[],
  path: string
): ClassifiedIdentity[] {
  return items.map((item, index) => {
    if (!isRecord(item)) return { kind: 'non-object', index };
    const extracted = extractItemIdentity(item, matchBy, childPath(path, index));
    if (!extracted.ok) return { kind: 'invalid', index, mismatches: extracted.mismatches };
    return { kind: 'ok', identity: { index, key: extracted.key, atoms: extracted.atoms } };
  });
}

function okIdentities(classified: ClassifiedIdentity[]): IndexedIdentity[] {
  return classified.flatMap((entry) => (entry.kind === 'ok' ? [entry.identity] : []));
}

function groupIdentities(entries: IndexedIdentity[]): Map<string, IndexedIdentity[]> {
  const map = new Map<string, IndexedIdentity[]>();
  for (const entry of entries) {
    const group = map.get(entry.key) ?? [];
    group.push(entry);
    map.set(entry.key, group);
  }
  return map;
}

function requiredIdentityMismatches(
  classified: ClassifiedIdentity[],
  items: unknown[],
  path: string,
  matchBy: string[]
): OutputComparisonMismatch[] {
  const mismatches: OutputComparisonMismatch[] = [];
  const ok: IndexedIdentity[] = [];
  for (const entry of classified) {
    if (entry.kind === 'non-object') {
      mismatches.push({
        path: childPath(path, entry.index),
        expected: MATCH_BY_ONLY_UNORDERED_OBJECTS,
        actual: items[entry.index],
      });
      continue;
    }
    if (entry.kind === 'invalid') {
      mismatches.push(...entry.mismatches);
      continue;
    }
    ok.push(entry.identity);
  }
  const byKey = groupIdentities(ok);
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    const alsoAt = group.map((entry) => childPath(path, entry.index));
    for (const entry of group) {
      mismatches.push({
        path: childPath(path, entry.index),
        expected: DUPLICATE_IDENTITY,
        actual: {
          matchBy,
          identity: identityPreview(entry.atoms),
          alsoAt: alsoAt.slice(0, 20),
        },
      });
    }
  }
  return mismatches;
}

function pairRequiredIdentities(
  required: IndexedIdentity[],
  requiredItems: unknown[],
  optionalItems: unknown[],
  optionalByKey: Map<string, IndexedIdentity[]>,
  requiredIsExpected: boolean,
  path: string,
  extras: OutputComparisonMismatch[],
  options: InternalComparisonOptions
): boolean {
  const usedOptional = new Set<number>();
  for (const req of required) {
    const candidates = (optionalByKey.get(req.key) ?? []).filter(
      (candidate) => !usedOptional.has(candidate.index)
    );
    if (candidates.length === 0) {
      extras.push(
        requiredIsExpected
          ? {
              path: childPath(path, req.index),
              expected: requiredItems[req.index],
              actual: '(no matching item)',
            }
          : {
              path: childPath(path, req.index),
              expected: '(no extra item)',
              actual: requiredItems[req.index],
            }
      );
      continue;
    }

    let firstProbe: OutputComparisonMismatch[] | undefined;
    let paired = false;
    for (const candidate of candidates) {
      const probe: OutputComparisonMismatch[] = [];
      const expectedItem = requiredIsExpected
        ? requiredItems[req.index]
        : optionalItems[candidate.index];
      const actualItem = requiredIsExpected
        ? optionalItems[candidate.index]
        : requiredItems[req.index];
      const expectedPath = requiredIsExpected
        ? childPath(path, req.index)
        : childPath(path, candidate.index);
      if (partialMatch(expectedItem, actualItem, expectedPath, probe, options)) {
        usedOptional.add(candidate.index);
        paired = true;
        break;
      }
      if (options.unorderedBudget.exceeded) return false;
      firstProbe ??= probe;
    }
    if (paired) continue;
    if (firstProbe && firstProbe.length > 0) {
      extras.push(...firstProbe);
    } else {
      extras.push(
        requiredIsExpected
          ? {
              path: childPath(path, req.index),
              expected: requiredItems[req.index],
              actual: '(no matching item)',
            }
          : {
              path: childPath(path, req.index),
              expected: '(no extra item)',
              actual: requiredItems[req.index],
            }
      );
    }
  }
  return true;
}

/**
 * Pair unordered object-array items by exact composite identity, then
 * recursively compare each paired pair with inherited nested rules.
 *
 * `at_least` requires unique valid identities on expected items; extra actual
 * items may omit or duplicate identities. `at_most` requires unique valid
 * identities on actual items; missing expected identities are allowed.
 * `exactly` validates unique identities on both sides.
 */
function identityArrayMatch(
  expected: unknown[],
  actual: unknown[],
  path: string,
  mismatches: OutputComparisonMismatch[],
  options: InternalComparisonOptions,
  rule: EffectivePathRule
): boolean {
  const matchBy = rule.matchBy ?? [];
  if (!chargeIdentityMatchBudget(expected, actual, options)) {
    return false;
  }

  const extras: OutputComparisonMismatch[] = [];
  const requireExpectedIdentity = rule.items !== 'at_most';
  const requireActualIdentity = rule.items !== 'at_least';
  const expectedClass = classifyIdentityItems(expected, matchBy, path);
  const actualClass = classifyIdentityItems(actual, matchBy, path);

  if (requireExpectedIdentity) {
    extras.push(...requiredIdentityMismatches(expectedClass, expected, path, matchBy));
  }
  if (requireActualIdentity) {
    extras.push(...requiredIdentityMismatches(actualClass, actual, path, matchBy));
  }
  if (extras.length > 0) {
    appendCappedMismatches(path, mismatches, extras, 'identity mismatches');
    return false;
  }

  const expectedOk = okIdentities(expectedClass);
  const actualOk = okIdentities(actualClass);

  if (rule.items === 'at_most') {
    if (
      !pairRequiredIdentities(
        actualOk,
        actual,
        expected,
        groupIdentities(expectedOk),
        false,
        path,
        extras,
        options
      )
    ) {
      return false;
    }
  } else if (
    !pairRequiredIdentities(
      expectedOk,
      expected,
      actual,
      groupIdentities(actualOk),
      true,
      path,
      extras,
      options
    )
  ) {
    return false;
  } else if (rule.items === 'exactly') {
    const usedActualKeys = new Set(expectedOk.map((entry) => entry.key));
    for (const entry of actualOk) {
      if (usedActualKeys.has(entry.key)) continue;
      extras.push({
        path: childPath(path, entry.index),
        expected: '(no extra item)',
        actual: actual[entry.index],
      });
    }
  }

  appendCappedMismatches(path, mismatches, extras, 'unordered mismatches');
  return extras.length === 0;
}

/**
 * Match expected array items injectively against actual items. The bipartite
 * maximum matching avoids greedy false negatives when broad expected values
 * (for example `__any__` or partial objects) overlap with specific ones.
 */
function unorderedArrayMatch(
  expected: unknown[],
  actual: unknown[],
  path: string,
  mismatches: OutputComparisonMismatch[],
  options: InternalComparisonOptions,
  rule: EffectivePathRule
): boolean {
  if (rule.matchBy && rule.matchBy.length > 0) {
    return identityArrayMatch(expected, actual, path, mismatches, options, rule);
  }
  if (!withinUnorderedItemLimit(expected, actual, options)) return false;
  const everyActual = actual.map((_, index) => index);
  const candidateLists = options.indexUnorderedCandidates
    ? unorderedCandidates(expected, actual)
    : expected.map(() => everyActual);
  const requiredPairs = candidateLists.reduce((sum, list) => sum + list.length, 0);
  if (!chargeArrayMatchBudget(requiredPairs, options)) return false;

  const edges: number[][] = [];
  for (let expectedIndex = 0; expectedIndex < expected.length; expectedIndex++) {
    const expectedItem = expected[expectedIndex];
    const candidates: number[] = [];
    for (const actualIndex of candidateLists[expectedIndex]!) {
      const probeMismatches: OutputComparisonMismatch[] = [];
      if (
        probe(options, () =>
          partialMatch(
            expectedItem,
            actual[actualIndex],
            childPath(path, expectedIndex),
            probeMismatches,
            options
          )
        )
      ) {
        candidates.push(actualIndex);
      }
      if (options.unorderedBudget.exceeded) {
        return false;
      }
    }
    edges.push(candidates);
  }

  const expectedToActual = Array<number>(expected.length).fill(-1);
  const actualToExpected = Array<number>(actual.length).fill(-1);
  const distance = Array<number>(expected.length).fill(0);

  function findAugmentingLayers(): boolean {
    const queue: number[] = [];
    let cursor = 0;
    let foundFreeActual = false;
    for (let expectedIndex = 0; expectedIndex < expected.length; expectedIndex++) {
      if (expectedToActual[expectedIndex] === -1) {
        distance[expectedIndex] = 0;
        queue.push(expectedIndex);
      } else {
        distance[expectedIndex] = Number.POSITIVE_INFINITY;
      }
    }
    while (cursor < queue.length) {
      const expectedIndex = queue[cursor++];
      for (const actualIndex of edges[expectedIndex]) {
        const matchedExpected = actualToExpected[actualIndex];
        if (matchedExpected === -1) {
          foundFreeActual = true;
        } else if (distance[matchedExpected] === Number.POSITIVE_INFINITY) {
          distance[matchedExpected] = distance[expectedIndex] + 1;
          queue.push(matchedExpected);
        }
      }
    }
    return foundFreeActual;
  }

  function assignAugmentingPath(expectedIndex: number): boolean {
    for (const actualIndex of edges[expectedIndex]) {
      const matchedExpected = actualToExpected[actualIndex];
      if (
        matchedExpected === -1 ||
        (distance[matchedExpected] === distance[expectedIndex] + 1 &&
          assignAugmentingPath(matchedExpected))
      ) {
        expectedToActual[expectedIndex] = actualIndex;
        actualToExpected[actualIndex] = expectedIndex;
        return true;
      }
    }
    distance[expectedIndex] = Number.POSITIVE_INFINITY;
    return false;
  }

  while (findAugmentingLayers()) {
    for (let expectedIndex = 0; expectedIndex < expected.length; expectedIndex++) {
      if (expectedToActual[expectedIndex] === -1) {
        assignAugmentingPath(expectedIndex);
      }
    }
  }

  const extras: OutputComparisonMismatch[] = [];
  if (rule.items !== 'at_most') {
    for (let expectedIndex = 0; expectedIndex < expected.length; expectedIndex++) {
      if (expectedToActual[expectedIndex] !== -1) continue;
      extras.push({
        path: childPath(path, expectedIndex),
        expected: expected[expectedIndex],
        actual: '(no matching item)',
      });
    }
  }
  if (rule.items !== 'at_least') {
    for (let actualIndex = 0; actualIndex < actual.length; actualIndex++) {
      if (actualToExpected[actualIndex] !== -1) continue;
      extras.push({
        path: childPath(path, actualIndex),
        expected: '(no extra item)',
        actual: actual[actualIndex],
      });
    }
  }
  appendCappedMismatches(path, mismatches, extras, 'unordered mismatches');
  return extras.length === 0;
}

export function schemaFileUploadMatchesField(uploadBasename: string, fieldName: string): boolean {
  return uploadBasename === fieldName || uploadBasename.startsWith(`${fieldName}.`);
}

export function fileFieldNamesFromJsonSchema(schema: Record<string, unknown> | null): Set<string> {
  if (!schema || typeof schema !== 'object') return new Set();
  const props =
    (schema as { properties?: Record<string, { 'x-eigenpal-type'?: string }> }).properties ?? {};
  return new Set(
    Object.entries(props)
      .filter(([, p]) => p['x-eigenpal-type'] === 'file')
      .map(([k]) => k)
  );
}

export function suppressRequiredMissingErrorsForSchemaFileFields<
  T extends { path: string; message: string },
>(
  errors: T[],
  schema: Record<string, unknown> | null,
  mode:
    | { kind: 'inputEval'; uploadBasenames: string[] }
    | { kind: 'outputExpectedJson'; goldenBasenames: string[] }
): T[] {
  const fileFields = fileFieldNamesFromJsonSchema(schema);
  if (fileFields.size === 0) return errors;

  return errors.filter((e) => {
    if (!e.message.startsWith('Required field') || !fileFields.has(e.path)) return true;
    if (mode.kind === 'outputExpectedJson') {
      if (mode.goldenBasenames.length === 0) return true;
      return false;
    }
    return !mode.uploadBasenames.some((n) => schemaFileUploadMatchesField(n, e.path));
  });
}

export function fieldStemFromGoldenName(goldenBasename: string): string {
  const i = goldenBasename.indexOf('.');
  return i === -1 ? goldenBasename : goldenBasename.slice(0, i);
}

export function goldenFileSatisfiedInResult(
  goldenBasename: string,
  resultFileNames: string[]
): boolean {
  const stem = fieldStemFromGoldenName(goldenBasename);
  return resultFileNames.some((r) => r === goldenBasename || schemaFileUploadMatchesField(r, stem));
}

function omitRulePaths(
  tree: Record<string, unknown> | null | undefined,
  rules: ExactDiffRules | null
): Record<string, unknown> | null | undefined {
  const paths = rules
    ? Object.entries(rules)
        .filter(([, rule]) => rule.ignore === true)
        .map(([path]) => path)
    : [];
  if (!tree || paths.length === 0) return tree;
  if (paths.includes('$')) return {};
  const clone = structuredClone(tree);
  for (const path of paths) removeRulePath(clone, tokenizeEvalPath(path));
  return clone;
}

function removeRulePath(current: unknown, tokens: string[]): void {
  const [token, ...rest] = tokens;
  if (!token) return;
  if (token === '[]') {
    if (!Array.isArray(current)) return;
    if (rest.length === 0) current.length = 0;
    else for (const item of current) removeRulePath(item, rest);
    return;
  }
  const indexMatch = token.match(/^\[(\d+)\]$/);
  if (indexMatch) {
    if (!Array.isArray(current)) return;
    const index = Number(indexMatch[1]);
    if (index >= current.length) return;
    // Preserve indexes so multiple ignored numeric paths cannot shift one
    // another when rules are applied in declaration order.
    if (rest.length === 0) delete current[index];
    else removeRulePath(current[index], rest);
    return;
  }
  if (!isRecord(current) || !Object.hasOwn(current, token)) return;
  if (rest.length === 0) delete current[token];
  else removeRulePath(current[token], rest);
}

export function compareOutput(
  expectedData: Record<string, unknown> | null | undefined,
  actualData: Record<string, unknown> | null | undefined,
  fileFields?: string[],
  resultFileNames?: string[],
  expectedGoldenFileNames?: string[],
  options: OutputComparisonOptions = {},
  /** @internal Test seam: `indexUnorderedCandidates: false` probes every unordered pair. */
  internal: { indexUnorderedCandidates?: boolean } = {}
): OutputComparisonResult {
  const golden = (expectedGoldenFileNames ?? []).filter(
    (n) => typeof n === 'string' && n.length > 0 && !n.includes('/')
  );
  const fileFieldSet = new Set(fileFields ?? []);
  const results = resultFileNames ?? [];
  const rules = options.rules ?? null;
  expectedData = omitRulePaths(expectedData, rules);
  actualData = omitRulePaths(actualData, rules);
  const trackUnorderedWork =
    (options.unorderedPaths?.length ?? 0) > 0 ||
    (rules != null &&
      Object.values(rules).some((rule) => (rule.order ?? 'ordered') === 'unordered'));
  const comparisonOptions: InternalComparisonOptions = {
    unorderedPaths: new Set(options.unorderedPaths ?? []),
    numericTolerance: options.numericTolerance,
    allowExtraFields: options.allowExtraFields ?? true,
    rules,
    trackUnorderedWork,
    unorderedBudget: {
      remainingPairs: MAX_UNORDERED_PAIR_COMPARISONS,
      remainingOperations: MAX_UNORDERED_COMPARISON_OPERATIONS,
      exceeded: false,
    },
    indexUnorderedCandidates: internal.indexUnorderedCandidates ?? true,
    probing: false,
    alignmentBudget: { remainingOperations: MAX_ALIGNMENT_OPERATIONS, active: false },
    allowedExtraItems: [],
  };

  const data: Record<string, unknown> | null =
    expectedData && isRecord(expectedData) ? { ...expectedData } : null;
  if (data && golden.length > 0) {
    for (const k of fileFieldSet) {
      delete data[k];
    }
  }

  const mismatches: OutputComparisonMismatch[] = [];
  let matchedFields = 0;
  let totalFields = 0;

  for (const g of golden) {
    totalFields++;
    if (goldenFileSatisfiedInResult(g, results)) {
      matchedFields++;
    } else {
      mismatches.push({
        path: `output/${g}`,
        expected: '(golden file)',
        actual: '(no matching file in output/)',
      });
    }
  }

  if (!data || !isRecord(data)) {
    return {
      noExpectedData: totalFields === 0,
      passed: totalFields > 0 && mismatches.length === 0,
      matchedFields,
      totalFields,
      mismatches,
    };
  }

  const actual = isRecord(actualData) ? actualData : {};

  if (rules) {
    const diagnostics = diagnoseMisappliedRules(data, rules);
    if (diagnostics.length > 0) {
      return {
        noExpectedData: false,
        passed: false,
        matchedFields: 0,
        totalFields: diagnostics.length,
        mismatches: diagnostics,
      };
    }
  }

  for (const [field, expectedValue] of Object.entries(data)) {
    if (expectedValue === undefined) continue;

    if (fileFieldSet.has(field)) {
      // File fields are matched by generated file name, so a blank expected
      // value carries no file to look for.
      if (golden.length > 0 || expectedValue === null || expectedValue === '') {
        continue;
      }
      if (!results.length) continue;
      totalFields++;
      const hasFile = results.some((f) => schemaFileUploadMatchesField(f, field));
      if (hasFile) {
        matchedFields++;
      } else {
        mismatches.push({ path: field, expected: expectedValue, actual: '(no file generated)' });
      }
      continue;
    }

    totalFields++;
    if (partialMatch(expectedValue, actual[field], field, mismatches, comparisonOptions)) {
      matchedFields++;
    }
    if (comparisonOptions.unorderedBudget.exceeded) {
      const budget = comparisonOptions.unorderedBudget;
      const limit = budget.reason ?? 'recursive-operations';
      const path = budget.path || field;
      return {
        noExpectedData: false,
        passed: false,
        matchedFields,
        totalFields,
        mismatches,
        error: {
          message: unorderedLimitMessage(limit, path),
          path,
          limit,
          details: budget.details ?? {},
        },
      };
    }
  }

  const rootRule = effectiveRule('', comparisonOptions);
  if (!rootRule.allowExtraFields) {
    const extraEntries = Object.entries(actual).filter(
      ([field]) => !Object.hasOwn(data, field) && !fileFieldSet.has(field)
    );
    totalFields += extraEntries.length;
    appendExtraFieldMismatches(extraEntries, '', mismatches);
  }

  return {
    noExpectedData: totalFields === 0,
    passed: totalFields > 0 && mismatches.length === 0,
    matchedFields,
    totalFields,
    mismatches,
    ...(comparisonOptions.allowedExtraItems.length
      ? { allowedExtraItems: comparisonOptions.allowedExtraItems }
      : {}),
  };
}

const MAX_DIFF_VALUE_LENGTH = 500;

export function formatDiffValue(value: unknown): string {
  try {
    const str = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    if (str.length <= MAX_DIFF_VALUE_LENGTH) return str;
    return str.slice(0, MAX_DIFF_VALUE_LENGTH) + '...';
  } catch {
    return String(value);
  }
}
