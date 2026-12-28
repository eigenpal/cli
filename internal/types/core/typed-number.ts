/**
 * The number a person typed or pasted, written the way documents print it: `1303.5`, `1,303.50`,
 * `1 303,50`, `1.303,50`, `1 303,-`, `1303,50-`, `(1303,50)`. Null when it cannot be read as one number, so nothing
 * is guessed.
 *
 * With one kind of separator a point is the decimal point (values are shown with one). A comma is the
 * decimal comma, unless it splits the number into thousands (`1,303`, `1,303,500`). In a field for whole
 * numbers (`integer`) a point that splits thousands does the same: `1.303` is 1303.
 */
export function parseTypedNumber(text: string, integer = false): number | null {
  // `1 303,-` is how many countries print an amount without cents: the dash is no minus.
  const typed = text.trim().replace(/(?<=\d[.,])\s?([-–—−])\1?$/, '0');
  // No number is this long, and a pasted page must not keep the matching busy.
  if (typed.length > 64) return null;
  const match =
    /^(?:([+\-−]?)\s*([\d.,\s'’]*?)(e[+-]?\d+)?|([\d.,\s'’]+?)\s*([-−])|\(\s*([\d.,\s'’]+?)\s*\))$/i.exec(
      typed
    );
  if (!match) return null;
  const [, sign, leading, exponent = '', trailing, trailingMinus, bracketed] = match;
  const negative = Boolean((sign && sign !== '+') || trailingMinus || bracketed);
  // Spaces and apostrophes only ever group digits, and only before the decimal separator.
  const digits = (leading ?? trailing ?? bracketed ?? '').replace(
    /^\d{1,3}(?:[\s'’]\d{3})+(?=[.,]|$)/,
    (whole) => whole.replace(/[\s'’]/g, '')
  );
  if (!/^[\d.,]+$/.test(digits)) return null;
  const comma = digits.lastIndexOf(',');
  const point = digits.lastIndexOf('.');
  const commas = digits.split(',').length - 1;
  const points = digits.split('.').length - 1;

  let decimal: ',' | '.' | null;
  if (commas > 0 && points > 0) decimal = comma > point ? ',' : '.';
  else if (points > 0) decimal = points === 1 && !(integer && ONE_GROUP.test(digits)) ? '.' : null;
  else decimal = commas === 1 && !ONE_GROUP.test(digits) ? ',' : null;

  const at = decimal ? digits.lastIndexOf(decimal) : -1;
  const whole = at < 0 ? digits : digits.slice(0, at);
  const fraction = at < 0 ? '' : digits.slice(at + 1);
  const group = decimal === ',' ? '.' : decimal === '.' ? ',' : commas > 0 ? ',' : '.';
  if (/[.,]/.test(fraction) || !isGrouped(whole, group)) return null;
  const plain = whole.replaceAll(group, '');
  if (!plain && !fraction) return null;
  const value = Number(`${negative ? '-' : ''}${plain || '0'}.${fraction || '0'}${exponent}`);
  return Number.isFinite(value) ? value : null;
}

/** `1,303` or `12.500`: thousands to one reader, three decimals to another. */
const ONE_GROUP = /^[1-9]\d{0,2}[.,]\d{3}$/;

/** Says how a number that has two common readings was read, or null when there is only one. */
export function ambiguousReading(text: string, integer = false): string | null {
  const value = parseTypedNumber(text, integer);
  if (value === null || !ONE_GROUP.test(text.replace(/[\s\-−+()]/g, ''))) return null;
  // `1.500` is 1.5, so the value alone does not tell: `12.000` reads as 12.
  return text.includes('.') && !integer
    ? `Read as ${value}, with a decimal point. For thousands, type ${Math.round(value * 1000)}.`
    : `Read as ${value}, without decimals.`;
}

/** Only digits, or digits in threes split by `separator`. */
function isGrouped(whole: string, separator: ',' | '.'): boolean {
  if (/^\d*$/.test(whole)) return true;
  const [first = '', ...rest] = whole.split(separator);
  return /^\d{1,3}$/.test(first) && rest.every((part) => /^\d{3}$/.test(part));
}
