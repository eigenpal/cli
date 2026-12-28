import { ambiguousReading, parseTypedNumber } from './typed-number';

/** An amount written as text that a template filter must not count, because the total could be wrong. */
export class UnclearAmountError extends Error {
  override name = 'UnclearAmountError';
}

/** `1.303,50`, `12,5` and `1.303.500`: here a point splits thousands, so beside them `1.303` is not 1.303. */
const POINT_GROUPS = /^[^,]*,[^.,]*$|\..*\./;
const POINT_AND_THREE_DIGITS = /^[^\d.,]*[1-9]\d{0,2}\.\d{3}[^\d.,]*$/;

/**
 * The numbers a filter counts with. A number written as text is read as `parseTypedNumber` reads it, and
 * text without a digit (`N/A`) counts 0. Text that has two readings, or is not one number, is refused: a
 * total that leaves it out or guesses looks right and is wrong.
 */
function numbersOf(values: readonly unknown[]): number[] {
  const pointGroups = values.find(
    (value): value is string =>
      typeof value === 'string' && POINT_GROUPS.test(value) && parseTypedNumber(value) !== null
  );
  return values.map((value) => {
    if (typeof value !== 'string') {
      const number = Number(value);
      if (
        Number.isNaN(number) &&
        typeof value === 'object' &&
        /\p{Nd}/u.test(JSON.stringify(value))
      )
        throw new UnclearAmountError(
          'A list or an object with numbers in it cannot be counted as one number. Give the filter the numbers.'
        );
      return number || 0;
    }
    if (!/\p{Nd}/u.test(value)) return 0;
    const shown = JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}...` : value);
    if (pointGroups !== undefined && POINT_AND_THREE_DIGITS.test(value))
      throw new UnclearAmountError(
        `The number ${shown} has two readings: beside ${JSON.stringify(pointGroups.slice(0, 40))} its point can split thousands. Give the filter numbers instead of text.`
      );
    const plain = Number(value);
    if (Number.isFinite(plain)) return plain;
    const number = parseTypedNumber(value);
    if (number === null)
      throw new UnclearAmountError(
        `The text ${shown} cannot be read as one number. Give the filter numbers instead of text.`
      );
    if (ambiguousReading(value) !== null)
      throw new UnclearAmountError(
        `The number ${shown} has two readings: its separator can split thousands or start the decimals. Give the filter numbers instead of text.`
      );
    return number;
  });
}

const counting =
  (count: (...numbers: number[]) => number) =>
  (...values: unknown[]): number =>
    count(...numbersOf(values));

/** The template filters that count, for the worker and for the preview in the app. */
export const TEMPLATE_NUMBER_FILTERS: Readonly<Record<string, (...values: unknown[]) => number>> = {
  sum: (list) => (Array.isArray(list) ? numbersOf(list).reduce((sum, n) => sum + n, 0) : 0),
  plus: counting((a, b) => a + b),
  minus: counting((a, b) => a - b),
  times: counting((a, b) => a * b),
  divided_by: counting((a, b, whole) => (whole ? Math.floor(a / b) : a / b)),
  modulo: counting((a, b) => ((a % b) + b) % b),
  abs: counting(Math.abs),
  ceil: counting(Math.ceil),
  floor: counting(Math.floor),
  at_least: counting(Math.max),
  at_most: counting(Math.min),
};
