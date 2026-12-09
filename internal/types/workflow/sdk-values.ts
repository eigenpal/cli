/**
 * Values a 1.0 author writes or reads are snake_case. The engine of today keeps its own spelling
 * (`reading-order`, `strip-spaces`, ...) until the cutover retires it, so each surface has one table, SDK
 * spelling to engine spelling, read both ways at the boundary: the worker translates settings on the way in
 * (`engineStepSettings`) and outputs on the way out (`sdkStepOutput`), the SDK's registry and helpers are
 * generated or checked against the engine through it, and the converter writes 0.25 values in the SDK
 * spelling. Only the named fields are translated: a value in the author's own data is never touched.
 */

/** Step setting and output values. */
export const SDK_STEP_VALUES: Readonly<Record<string, string>> = {
  reading_order: 'reading-order',
  empty_string: 'empty-string',
  no_text: 'no-text',
};

/**
 * Why `ai.parse` read a page the way it did (`pages[].provenance.reason`), output only. The keys are what an
 * SDK run reads; the parser writes the values.
 */
export const SDK_PAGE_REASONS = {
  usable_native_text: 'usable-native-text',
  native_empty: 'native-empty',
  native_suspect: 'native-suspect',
  native_extraction_failed: 'native-extraction-failed',
  image_reading_required: 'image-reading-required',
  embedded_raster_content: 'embedded-raster-content',
  required_evidence_missing: 'required-evidence-missing',
  verified_blank: 'verified-blank',
} as const satisfies Record<string, string>;
export type SdkPageReason = keyof typeof SDK_PAGE_REASONS;

/** The settings that hold one of {@link SDK_STEP_VALUES}, by step type: dotted paths. */
export const SDK_STEP_VALUE_SETTINGS: Readonly<Record<string, readonly string[]>> = {
  'ai.parse': ['output.nativeWhitespace'],
  'file.readSheet': ['blankCells'],
};

/** The `regexExtract` helper's `normalize` and `format` values (the engine step `transform.regex-extract`). */
export const SDK_REGEX_VALUES: Readonly<Record<string, string>> = {
  strip_spaces: 'strip-spaces',
  strip_punct: 'strip-punct',
  collapse_whitespace: 'collapse-whitespace',
  iso_date: 'iso-date',
  iso_number: 'iso-number',
};

/** A value in the engine's spelling (`reading_order` is `reading-order`); others unchanged. */
export const engineSpelling = (table: Readonly<Record<string, string>>, value: unknown): unknown =>
  typeof value === 'string' && Object.hasOwn(table, value) ? table[value] : value;

/** A value in the SDK's spelling (`reading-order` is `reading_order`); others unchanged. */
export function sdkSpelling(table: Readonly<Record<string, string>>, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const found = Object.entries(table).find(([, engine]) => engine === value);
  return found ? found[0] : value;
}

/** A step's settings with the values {@link SDK_STEP_VALUE_SETTINGS} names in the engine's spelling. */
export const engineStepSettings = (type: string, settings: Record<string, unknown>) =>
  mapStepSettings(type, settings, (value) => engineSpelling(SDK_STEP_VALUES, value));

/** The same in the SDK's spelling: what the converter writes for a 0.25 step. */
export const sdkStepSettings = (type: string, settings: Record<string, unknown>) =>
  mapStepSettings(type, settings, (value) => sdkSpelling(SDK_STEP_VALUES, value));

/** A path segment that would reach an object's prototype instead of its own data. */
export const isUnsafePathKey = (key: string): boolean =>
  key === '__proto__' || key === 'constructor' || key === 'prototype';

function mapStepSettings(
  type: string,
  settings: Record<string, unknown>,
  spell: (value: unknown) => unknown
): Record<string, unknown> {
  let out = settings;
  for (const path of SDK_STEP_VALUE_SETTINGS[type] ?? []) {
    const keys = path.split('.');
    const parents: Record<string, unknown>[] = [];
    let node: unknown = out;
    if (keys.some(isUnsafePathKey)) continue;
    for (const key of keys.slice(0, -1)) {
      if (!node || typeof node !== 'object' || !Object.hasOwn(node, key)) {
        node = undefined;
        break;
      }
      parents.push(node as Record<string, unknown>);
      // An own key that is not a prototype name (refused above); nothing is written through it.
      node = (node as Record<string, unknown>)[key]; // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop
    }
    const last = keys.at(-1)!;
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, last)) continue;
    const value = (node as Record<string, unknown>)[last];
    const next = spell(value);
    if (next === value) continue;
    // Copy the objects on the way: the caller's settings are not changed.
    let copy: Record<string, unknown> = { ...(node as Record<string, unknown>), [last]: next };
    for (let i = parents.length - 1; i >= 0; i--) copy = { ...parents[i]!, [keys[i]!]: copy };
    out = copy;
  }
  return out;
}
