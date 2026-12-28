/**
 * Search in text people write: part of it, ignoring case and accents on both sides, so "prijata" finds
 * "Prijatá" and "PRIJATÁ" finds "prijata". The database (`containsText` in `@eigenpal/db`) and the lists the
 * browser filters search with the same pattern, so they find the same.
 */

/** Characters searched for. The rest is ignored: a long pattern costs time on every row. */
const MAX_LENGTH = 200;

/** Accents stored as characters of their own after the letter, as macOS writes file names. */
const MARKS = '[\u0300-\u036f]*';

/** The accented forms of each Latin letter, in both cases: a database with the C locale folds only ASCII. */
const ACCENTED = new Map([...'abcdefghijklmnopqrstuvwxyz'].map((letter) => [letter, '']));
/** The plain letter of every form. */
const PLAIN = new Map(
  [...ACCENTED.keys()].flatMap((letter) => [
    [letter, letter],
    [letter.toUpperCase(), letter],
  ])
);
function addForms(letter: string, forms: string) {
  if (!ACCENTED.has(letter)) return;
  ACCENTED.set(letter, ACCENTED.get(letter) + forms);
  for (const form of forms) PLAIN.set(form, letter);
}
// Latin-1 Supplement to Latin Extended-B, and Latin Extended Additional.
for (const [first, last] of [
  [0xc0, 0x24f],
  [0x1e00, 0x1eff],
] as const)
  for (let code = first; code <= last; code++) {
    const form = String.fromCharCode(code);
    const parts = form.normalize('NFD');
    if (parts !== form) addForms(parts[0]!.toLowerCase(), form);
  }
// Not a letter and an accent to Unicode. "ß" is apart, below.
addForms('d', 'đĐ');
addForms('l', 'łŁ');
addForms('o', 'øØ');

const anyForm = (letter: string, more = '') => `[${letter}${ACCENTED.get(letter)}${more}]${MARKS}`;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The regular expression that finds `text`, the same for Postgres (`~*`) and JavaScript (flag `i`). */
export function searchPattern(text: string): string {
  return (
    [...text.normalize('NFC')]
      .slice(0, MAX_LENGTH)
      .map((char) => PLAIN.get(char) ?? char)
      .join('')
      // An accent no single character has with this letter.
      .replace(/([a-z])[\u0300-\u036f]+/g, '$1')
      .replace(/ss|[ßẞ]|[^]/gu, (part) => {
        // German: "strasse" finds "Straße" and the other way round. The two "s" leave "ß" out: with more than one
        // way to read it, JavaScript would try them all.
        if (/ss|[ßẞ]/.test(part)) return `(?:${anyForm('s')}${anyForm('s')}|[ßẞ])`;
        if (part === 's') return anyForm('s', 'ßẞ');
        if (ACCENTED.has(part)) return anyForm(part);
        const parts = part.normalize('NFD');
        return parts === part ? escaped(part) : `(?:${part}|${parts})`;
      })
  );
}

/** `text` in small letters without accents, for a search that scores text itself. */
export function plainText(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u0080-\uffff]/g, (char) => (char === 'ß' ? 'ss' : (PLAIN.get(char) ?? char)))
    .replace(/([a-z])[\u0300-\u036f]+/g, '$1');
}

/** How well an item answers a search, the best first. */
export const EXACT_NAME = 0;
export const IN_NAME = 1;
export const IN_OTHER_TEXT = 2;

export interface TextSearch {
  /** Where the match is, to mark it; null without one. */
  find(text: string): { start: number; end: number } | null;
  /** `EXACT_NAME`, `IN_NAME` or `IN_OTHER_TEXT` (a description, an id); null when it does not match. */
  rank(name: string, ...others: readonly (string | null | undefined)[]): number | null;
}

/** What a person typed into a search box; null when that is nothing. */
export function textSearch(typed: string): TextSearch | null {
  const query = typed.trim();
  if (!query) return null;
  const pattern = searchPattern(query);
  const part = new RegExp(pattern, 'i');
  const whole = new RegExp(`^${pattern}$`, 'i');
  return {
    find(text) {
      const match = part.exec(text);
      return match && { start: match.index, end: match.index + match[0].length };
    },
    rank(name, ...others) {
      if (part.test(name)) return whole.test(name) ? EXACT_NAME : IN_NAME;
      return others.some((text) => text && part.test(text)) ? IN_OTHER_TEXT : null;
    },
  };
}

/**
 * The items that answer what was typed: exactly that name, then names with it, then other text with it, each in
 * the order given. Every item, unchanged, when nothing is typed.
 */
export function searchItems<T>(
  items: readonly T[],
  typed: string,
  texts: (item: T) => readonly [name: string, ...others: (string | null | undefined)[]]
): T[] {
  const search = textSearch(typed);
  if (!search) return [...items];
  const ranked: [T[], T[], T[]] = [[], [], []];
  for (const item of items) {
    const rank = search.rank(...texts(item));
    if (rank !== null) ranked[rank]!.push(item);
  }
  return ranked.flat();
}
