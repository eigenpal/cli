/**
 * The number a text stands for, or undefined when the text would lose something as a number: the zeros of
 * `00123`, the plus of `+421903123456`, the last digits of a 20 digit account number, or the letter of the
 * code `12E4`. For values whose type nobody declared; `1.303,50` is no number here either.
 */
export function plainNumber(text: string): number | undefined {
  const value = Number(text);
  if (text === '' || !Number.isFinite(value)) return undefined;
  if (String(value) === text) return value;
  // `1303.50` is 1303.5. A number holds 15 digits exactly.
  const plain = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text);
  return plain && text.replace(/\D/g, '').length <= 15 ? value : undefined;
}
