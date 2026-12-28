/**
 * One pattern that explains why a field is wrong in most examples of a finished experiment: always 1,000 times
 * the expected value, day and month swapped, text against a number. Such a field is rarely hard to extract:
 * the expected values were made another way (a spreadsheet read wrongly), or the automation makes one
 * systematic mistake. The numbers cannot say which, so this is a suspicion, never a verdict.
 *
 * It reads only the differences the exact comparisons stored, and says nothing when they are too few, when some
 * of a field's differences were not stored, or when they do not agree.
 */

import { plainText } from '../search-text';
import { MAX_COMPARISON_MISMATCHES } from './compare-output';
import { fieldOf } from './experiment-field-changes';

/** Fewer examples than this can agree by accident. */
const MIN_EXAMPLES = 5;
/** The pattern explains more than this share of the examples compared. */
const MIN_EXPLAINED = 1 / 2;
/**
 * Swapped dates are enough in fewer: only the first 12 days of a month have a swap, about a third of all dates.
 * A spreadsheet that reads dates month first leaves the others as they are.
 */
const MIN_SWAPPED = 1 / 4;
/** Of the examples that have the field wrong, the share the pattern must explain. */
const MIN_SHARE = 0.8;
/**
 * With fewer different expected values than this, a factor or a swapped date is no rule (for a factor 1, 10
 * and 100 are one value: any two of them are a factor apart), and the other patterns need more examples:
 * "yes" against "Yes" is easily a coincidence.
 */
const DIFFERENT_VALUES = 3;
const MIN_EXAMPLES_OF_FEW_VALUES = 10;
const MAX_SAMPLES = 3;
const FACTORS = [10, 100, 1000];

export type SuspicionPattern =
  /** `output`: against the expected value. `exact` is false when the smaller number lost decimals. */
  | { kind: 'factor'; factor: number; output: 'larger' | 'smaller'; exact: boolean }
  | { kind: 'day_month_swapped' }
  /** The same number, as text on this side only. */
  | { kind: 'number_as_text'; textIn: 'expected' | 'output' }
  | { kind: 'spelling'; differsIn: Array<'spaces' | 'capitals' | 'accents'> }
  /** An empty text, no value (null) and an absent field, one against the other. */
  | { kind: 'empty_value'; expected: 'empty_text' | 'no_value' | 'left_out' };

export interface SuspicionSample {
  example: string;
  runId: string;
  path: string;
  expected: unknown;
  actual: unknown;
}

export interface ExpectedValueSuspicion {
  /** The path without array positions, such as `lines[].amount`; `$` is the whole value compared. */
  field: string;
  evaluator: string;
  pattern: SuspicionPattern;
  /** The examples the pattern explains. */
  examples: number;
  /** The examples the evaluator compared. */
  of: number;
  samples: SuspicionSample[];
  /** Another evaluator found other values under the same field name, so the sentence names this one. */
  fieldOfOthers?: boolean;
}

export interface EvaluatedExample {
  example: string;
  runId: string;
  results: ReadonlyArray<{ evaluator: string; details: unknown }>;
}

interface Difference {
  path: string;
  expected: unknown;
  actual: unknown;
}

/** What one difference says: a pattern it fits (by key), and whether it says nothing about dates. */
interface Reading {
  key: string | null;
  pattern?: SuspicionPattern;
  /** The same difference read another way. */
  other?: Reading;
  /** Expected 25 March and the output is no date: a swap cannot be seen here, nor ruled out. */
  noDateEvidence?: 'no_date' | 'same_date';
}

/** Stored as the expected value of an output field the expected values leave out. */
export const NO_EXTRA_FIELD = '(no extra field)';
/** Longer texts are not read: stored ones may be cut, and comparing the letters of thousands takes seconds. */
const MAX_TEXT_CHARS = 200;

/** Not any three capitals: "INV1001" is not the number 1001. */
const CURRENCY =
  '\\p{Sc}|(?:EUR|USD|GBP|CHF|CZK|PLN|HUF|RON|BGN|SEK|NOK|DKK|ISK|UAH|TRY|CAD|AUD|NZD|JPY|CNY|INR|BRL|MXN|ZAR|Kč|zł|Ft|kr|lei)';
const AROUND_NUMBER = new RegExp(`^(?:${CURRENCY})|(?:${CURRENCY}|%)$`, 'gu');

/** The numbers a text can mean: "1.303,50" is 1303.5, and "1.303" is 1.303 or 1303. */
function numbersIn(text: string): number[] {
  const bare = text
    .trim()
    .replace(AROUND_NUMBER, '')
    .replace(/[\s'’]/g, '')
    .replace(/^−/, '-');
  if (!/^-?\d[\d.,]*$/.test(bare)) return [];
  const found = new Set<number>();
  for (const [group, decimal] of [
    [',', '.'],
    ['.', ','],
  ] as const) {
    const [whole = '', fraction, ...more] = bare.replace('-', '').split(decimal);
    const groups = whole.split(group);
    const grouped =
      groups.length === 1 ||
      (/^[1-9]\d{0,2}$/.test(groups[0]!) && groups.slice(1).every((part) => /^\d{3}$/.test(part)));
    if (more.length || !grouped || (fraction !== undefined && !/^\d+$/.test(fraction))) continue;
    const value = Number(`${groups.join('')}.${fraction ?? 0}`);
    found.add(bare.startsWith('-') ? -value : value);
  }
  return [...found];
}

const sameNumber = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b));

/** A number, or a text that is a plain number (the comparison takes both as numbers). */
function asNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** The digits of a number without its size: 1.5, 15 and 1500 are all "15". */
const digitsOf = (value: unknown) =>
  String(Math.abs(asNumber(value) ?? 0))
    .replace(/\.|e.*$/g, '')
    .replace(/^0+|0+$/g, '');

function factorOf(expected: number, actual: number): Reading | null {
  if (expected === 0 || actual === 0 || expected > 0 !== actual > 0) return null;
  const larger = Math.max(Math.abs(expected), Math.abs(actual));
  const smaller = Math.min(Math.abs(expected), Math.abs(actual));
  // "1.303,50" read as 1.303: its last decimals are gone, so the factor is not exact. Only a thousand and a
  // number with decimals: an id without its last digit is no tenth, and 1 no thousandth of 1,303.
  const decimals = /^[1-9]\d*\.(\d{2,})$/.exec(String(smaller))?.[1]?.length;
  for (const factor of FACTORS) {
    const exact = sameNumber(larger, smaller * factor);
    const cut =
      factor === 1000 &&
      decimals !== undefined &&
      Math.abs(larger / factor - smaller) < 10 ** -decimals;
    if (!exact && !cut) continue;
    const output = Math.abs(actual) > Math.abs(expected) ? 'larger' : 'smaller';
    return {
      key: `factor ${factor} ${output}`,
      pattern: { kind: 'factor', factor, output, exact },
    };
  }
  return null;
}

interface DateParts {
  form: string;
  day: number;
  month: number;
  valid: boolean;
}

/** A date written `2026-04-03` (a time may follow) or `3.4.2026`; for the second, day first is a guess. */
function dateIn(value: unknown): DateParts | null {
  if (typeof value !== 'string') return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?!\d)(.*)$/.exec(value.trim());
  const local = iso ? null : /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/.exec(value.trim());
  if (!iso && !local) return null;
  const [year, month, day] = iso
    ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
    : [Number(local![4]), Number(local![3]), Number(local![1])];
  const real = (m: number, d: number) =>
    m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(year, m, 0)).getUTCDate();
  return {
    // Only two dates written the same way, of one year and one time, can be each other's swap.
    form: iso ? `iso ${year} ${iso[4]}` : `local ${local![2]} ${year}`,
    day,
    month,
    valid: real(month, day) || (!iso && real(day, month)),
  };
}

function readDates(expected: unknown, actual: unknown): Reading | null {
  const want = dateIn(expected);
  if (!want?.valid) return null;
  const got = dateIn(actual);
  const canSwap = want.day <= 12 && want.month <= 12 && want.day !== want.month;
  const swapped = got?.form === want.form && got.day === want.month && got.month === want.day;
  // 24/03/2026 against 03/24/2026 is one date in two ways of writing, which proves nothing either.
  if (!canSwap)
    return {
      key: null,
      noDateEvidence: swapped ? 'same_date' : got?.valid ? undefined : 'no_date',
    };
  if (swapped) return { key: 'dates', pattern: { kind: 'day_month_swapped' } };
  return { key: null };
}

/** The text without spaces, and which of its letters are capitals. */
const capitalsOf = (text: string) =>
  [
    ...text
      .normalize('NFC')
      .replace(/[\s\p{M}]/gu, '')
      .replace(/ß/g, 'ss')
      .replace(/ẞ/g, 'SS'),
  ]
    .map((char) => (char === char.toLowerCase() ? '-' : 'A'))
    .join('');

function spellingOf(expected: string, actual: string): SuspicionPattern | null {
  const bare = (text: string) => text.replace(/\s+/g, '');
  if (!bare(expected) || plainText(bare(expected)) !== plainText(bare(actual))) return null;
  const lower = (text: string) => bare(text).normalize('NFC').toLowerCase();
  const spaces = plainText(expected) !== plainText(actual);
  const capitals = capitalsOf(expected) !== capitalsOf(actual);
  const accents = lower(expected) !== lower(actual);
  // The same letters stored in two ways: nothing a person could see.
  if (!spaces && !capitals && !accents) return null;
  return {
    kind: 'spelling',
    differsIn: [
      ...(spaces ? (['spaces'] as const) : []),
      ...(capitals ? (['capitals'] as const) : []),
      ...(accents ? (['accents'] as const) : []),
    ],
  };
}

function sameNumberAsText(expected: unknown, actual: unknown): Reading | null {
  const [text, number] = typeof expected === 'string' ? [expected, actual] : [actual, expected];
  if (typeof text !== 'string' || typeof number !== 'number') return null;
  if (!numbersIn(text).some((n) => sameNumber(n, number))) return null;
  const textIn = typeof expected === 'string' ? 'expected' : 'output';
  return { key: `text ${textIn}`, pattern: { kind: 'number_as_text', textIn } };
}

function read({ expected, actual }: Difference): Reading {
  const isText = (value: unknown) => typeof value === 'string';
  if ([expected, actual].some((value) => isText(value) && String(value).length > MAX_TEXT_CHARS))
    return { key: null };

  const leftOut = expected === NO_EXTRA_FIELD;
  const emptyOutput = actual === '';
  if (actual == null && expected === '')
    return { key: 'empty expected', pattern: { kind: 'empty_value', expected: 'empty_text' } };
  if (emptyOutput && (expected == null || leftOut))
    return { key: 'empty output', pattern: { kind: 'empty_value', expected: 'no_value' } };
  if (actual == null && leftOut)
    return { key: 'left out', pattern: { kind: 'empty_value', expected: 'left_out' } };

  if (isText(expected) && isText(actual)) {
    const pattern = spellingOf(String(expected), String(actual));
    if (pattern) return { key: 'spelling', pattern };
  }

  const dates = readDates(expected, actual);
  if (dates) return dates;

  const [want, got] = [asNumber(expected), asNumber(actual)];
  const factor = want !== null && got !== null ? factorOf(want, got) : null;
  const text = sameNumberAsText(expected, actual);
  if (!factor) return text ?? { key: null };
  // "1.250" against 1250 is a thousand times 1.25, or 1,250 as text: the other examples decide.
  return { ...factor, other: text ?? undefined };
}

/** The differences of one exact comparison by field; null for another evaluator or when it compared nothing. */
function differencesOf(details: unknown): Map<string, Difference[] | null> | null {
  if (!details || typeof details !== 'object') return null;
  const d = details as Record<string, unknown>;
  if (!Array.isArray(d.mismatches) || d.mode === 'failure-expected' || d.noExpectedData === true)
    return null;
  const fields = new Map<string, Difference[] | null>();
  const shown = new Set<string>();
  // At its own limit the comparison leaves differences out; the note that says so may not be stored.
  const counted = d.mismatches.length + (Number(d.omittedMismatches) || 0);
  let allKnown =
    counted < MAX_COMPARISON_MISMATCHES &&
    (!d.omittedMismatches || Array.isArray(d.mismatchedPaths));
  for (const item of d.mismatches as Array<Record<string, unknown> | null>) {
    if (typeof item?.path !== 'string') continue;
    // The comparison's own note that it left differences out, without saying of which fields.
    if (item.actual === '(details truncated)') {
      allKnown = false;
      continue;
    }
    const path = item.path || '$';
    shown.add(path);
    const field = fieldOf(path);
    const listed = fields.get(field) ?? [];
    fields.set(field, listed);
    listed.push({ path, expected: item.expected, actual: item.actual });
  }
  // A field with a difference whose values were not stored is wrong here, and nobody can say how.
  if (d.omittedMismatches && Array.isArray(d.mismatchedPaths))
    for (const path of d.mismatchedPaths)
      if (typeof path === 'string' && !shown.has(path || '$'))
        fields.set(fieldOf(path || '$'), null);
  if (!allKnown) for (const field of fields.keys()) fields.set(field, null);
  return fields;
}

type Fit = { example: EvaluatedExample; readings: Array<Reading & Difference> };
type WrongExample = { example: EvaluatedExample; readings: Array<Reading & Difference> | null };

/** What counts as one expected value for a pattern. */
function valueOf(key: string, expected: unknown): string {
  if (key.startsWith('factor')) return digitsOf(expected);
  return key === 'spelling' ? plainText(String(expected).replace(/\s+/g, '')) : String(expected);
}

/** The pattern of the examples that have one field wrong, when there is one. */
function patternOf(wrong: readonly WrongExample[], compared: number) {
  const keys = new Set<string>(
    wrong.flatMap(
      ({ readings }) => readings?.flatMap((r) => [r.key ?? [], r.other?.key ?? []].flat()) ?? []
    )
  );
  let best: { pattern: SuspicionPattern; fits: Fit[] } | null = null;
  for (const key of keys) {
    const as = (r: Reading) => [r, r.other].find((reading) => reading?.key === key);
    const fits: Fit[] = [];
    let against = 0;
    for (const { example, readings } of wrong) {
      const telling = readings?.filter((r) => key !== 'dates' || !r.noDateEvidence);
      if (telling?.length === 0) continue;
      if (!telling?.every(as)) against++;
      // Beside swapped items one that is no date: "each wrong date is swapped" is not true here.
      else if (key !== 'dates' || !readings?.some((r) => r.noDateEvidence === 'no_date'))
        fits.push({ example, readings: telling });
    }
    const often =
      key === 'dates'
        ? fits.length >= MIN_SWAPPED * compared
        : fits.length > MIN_EXPLAINED * compared;
    if (!often) continue;
    // Every number as text could be a factor too: too few values to be one do not make it the other.
    if (key.startsWith('text') && fits.every(({ readings }) => readings.every((r) => r.other)))
      continue;
    if (fits.length < MIN_EXAMPLES || fits.length < MIN_SHARE * (fits.length + against)) continue;
    const values = new Set(
      fits.flatMap(({ readings }) => readings.map((r) => valueOf(key, r.expected)))
    );
    const needsValues = key === 'dates' || key.startsWith('factor');
    if (values.size < DIFFERENT_VALUES && (needsValues || fits.length < MIN_EXAMPLES_OF_FEW_VALUES))
      continue;
    const all = fits.flatMap(({ readings }) => readings.map((r) => as(r)!.pattern!));
    const pattern = { ...all[0]! };
    if (pattern.kind === 'factor') pattern.exact = all.every((p) => p.kind === 'factor' && p.exact);
    if (pattern.kind === 'spelling')
      pattern.differsIn = (['spaces', 'capitals', 'accents'] as const).filter((what) =>
        all.some((p) => p.kind === 'spelling' && p.differsIn.includes(what))
      );
    if (!best || fits.length > best.fits.length) best = { pattern, fits };
  }
  return best;
}

/** Three examples, with different values where there are any. */
function samplesOf(fits: ReadonlyArray<{ example: EvaluatedExample; readings: Difference[] }>) {
  const samples = fits.map(({ example, readings: [first] }) => ({
    example: example.example,
    runId: example.runId,
    path: first!.path,
    expected: first!.expected ?? null,
    actual: first!.actual ?? null,
  }));
  const seen = new Set<string>();
  const [different, repeated] = [[] as SuspicionSample[], [] as SuspicionSample[]];
  for (const sample of samples) {
    const values = JSON.stringify([sample.expected, sample.actual]);
    (seen.has(values) ? repeated : different).push(sample);
    seen.add(values);
  }
  return [...different, ...repeated].slice(0, MAX_SAMPLES);
}

/**
 * The fields wrong in most of the examples an exact comparison scored, whose differences all but a few follow
 * one pattern; most examples first. Call it for a finished experiment, with every example.
 */
export function suspectExpectedValues(
  examples: readonly EvaluatedExample[]
): ExpectedValueSuspicion[] {
  const evaluators = new Map<string, { compared: number; fields: Map<string, WrongExample[]> }>();
  const inOrder = [...examples].sort((a, b) =>
    a.example.localeCompare(b.example, undefined, { numeric: true })
  );
  for (const example of inOrder)
    for (const { evaluator, details } of example.results) {
      const differences = differencesOf(details);
      if (!differences) continue;
      const seen = evaluators.get(evaluator) ?? { compared: 0, fields: new Map() };
      evaluators.set(evaluator, seen);
      seen.compared++;
      for (const [field, list] of differences) {
        const wrong = seen.fields.get(field) ?? [];
        seen.fields.set(field, wrong);
        wrong.push({ example, readings: list?.map((d) => ({ ...d, ...read(d) })) ?? null });
      }
    }

  const found = new Map<string, ExpectedValueSuspicion>();
  for (const [evaluator, { compared, fields }] of evaluators)
    for (const [field, wrong] of fields) {
      const match = patternOf(wrong, compared);
      if (!match) continue;
      const suspicion = {
        field,
        evaluator,
        pattern: match.pattern,
        examples: match.fits.length,
        of: compared,
        samples: samplesOf(match.fits),
      };
      // Two evaluators can compare the same field: once is enough. Other values are another `total`.
      const key = JSON.stringify([field, match.pattern, suspicion.samples]);
      if (field === '$' || !found.has(key))
        found.set(field === '$' ? evaluator + key : key, suspicion);
    }
  for (const suspicion of found.values())
    suspicion.fieldOfOthers = [...found.values()].some(
      (other) => other.field === suspicion.field && other.evaluator !== suspicion.evaluator
    );
  // Otherwise in the order of the output.
  return [...found.values()].sort((a, b) => b.examples - a.examples);
}

function clauseOf(pattern: SuspicionPattern): string {
  switch (pattern.kind) {
    case 'factor': {
      const factor = pattern.factor.toLocaleString('en-US');
      const about = pattern.exact ? '' : 'about ';
      return pattern.output === 'larger'
        ? `is ${about}${factor} times the expected value`
        : `is ${about}the expected value divided by ${factor}`;
    }
    case 'day_month_swapped':
      return 'is the expected date with day and month swapped';
    case 'number_as_text':
      return pattern.textIn === 'expected'
        ? 'is a number, and the expected value is the same number as text'
        : 'is text, and the expected value is the same number';
    case 'spelling':
      return `differs from the expected value only in ${pattern.differsIn.join(', ').replace(/, ([^,]*)$/, ' and $1')}`;
    case 'empty_value':
      return pattern.expected === 'empty_text'
        ? 'has no value, and the expected value is an empty text'
        : pattern.expected === 'no_value'
          ? 'is an empty text, and no value is expected'
          : 'is null, and the expected values leave it out';
  }
}

/**
 * A suspicion as a sentence, in parts so the name can stand out: "In 47 of 50 examples ", "total", " is 1,000
 * times the expected value." Items that are right are not stored, so of an array only the wrong ones are meant.
 */
export function suspicionParts(suspicion: ExpectedValueSuspicion): {
  before: string;
  name: string;
  after: string;
} {
  const { field, evaluator, examples, of, pattern, fieldOfOthers } = suspicion;
  const count = `In ${examples} of ${of} examples `;
  const after = ` ${clauseOf(pattern)}.`;
  if (field === '$')
    return { before: `${count}the value `, name: evaluator, after: ` compares${after}` };
  return {
    before: field.includes('[]') ? `${count}each wrong ` : count,
    name: field,
    after: fieldOfOthers ? ` (${evaluator})${after}` : after,
  };
}

/** What to do about a suspicion. */
export const SUSPICION_ADVICE = 'Check the expected values first.';

/** Why, for all of them: the numbers cannot say which side is wrong. */
export const SUSPICION_REASON =
  'One difference in this many examples often comes from how the expected values were made, for example from a spreadsheet. If they are right, the automation makes this mistake each time.';
