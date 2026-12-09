/**
 * What a platform step of SDK 1.0.0 gives, made from what today's processor returned (the shapes in
 * `@eigenpal/automations` `StepOutputs`). Today's processors keep their shapes because the YAML engine still
 * runs them until an organization is cut over; an SDK run stores and reads only the 1.0.0 shape. The worker
 * applies it to every platform step of an SDK run; the migration replay applies it to recorded YAML outputs.
 *
 * - Every field is camelCase (`pageRange`, not `page_range`).
 * - A step that produces a file gives it as `file` ({ fileId, filename, mimeType, size }).
 * - What the platform keeps about a step (an extraction's grounding, the pages an inspection looked at, where a
 *   parsed document is stored) is never inside the output a workflow's code reads: it is the step's `metadata`.
 */
import { SDK_PAGE_REASONS, SDK_STEP_VALUES, sdkSpelling } from './sdk-values';

type Obj = Record<string, unknown>;

export interface SdkStepOutput {
  output: unknown;
  /** Kept on the step's row beside the output; read by the review and by the run views. */
  metadata?: Obj;
}

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** A produced file as every file step gives it. */
function fileOf(v: Obj): Obj | undefined {
  if (typeof v.fileId !== 'string') return undefined;
  return {
    fileId: v.fileId,
    ...(typeof v.filename === 'string' ? { filename: v.filename } : {}),
    ...(typeof v.mimeType === 'string' ? { mimeType: v.mimeType } : {}),
    ...(typeof v.size === 'number' ? { size: v.size } : {}),
  };
}
function without(v: Obj, keys: readonly string[]): Obj {
  return Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k)));
}
const FILE_KEYS = ['fileId', 'filename', 'mimeType', 'size'] as const;
/** `{ fileId, filename, mimeType, size, ...rest }` to `{ file, ...rest }`. */
function withFile(v: Obj): Obj {
  const file = fileOf(v);
  return { ...(file ? { file } : {}), ...without(v, FILE_KEYS) };
}

/** Start evidence of a section or document. */
function evidence(v: unknown): unknown {
  if (!isObj(v)) return v;
  const { start_heading_text, start_page, ...rest } = v;
  return {
    ...rest,
    ...(start_heading_text !== undefined ? { startHeadingText: start_heading_text } : {}),
    ...(start_page !== undefined ? { startPage: start_page } : {}),
  };
}
/** A section of `ai.split` or a document of `ai.segment`. */
function section(v: unknown): unknown {
  if (!isObj(v)) return v;
  const { page_range, pages_anchored, pages_inferred, evidence: start, end_evidence, ...rest } = v;
  const end = isObj(end_evidence)
    ? (({ end_page, ...e }) => ({
        ...e,
        ...(end_page !== undefined ? { endPage: end_page } : {}),
      }))(end_evidence)
    : end_evidence;
  return {
    ...rest,
    ...(page_range !== undefined ? { pageRange: page_range } : {}),
    ...(start !== undefined ? { evidence: evidence(start) } : {}),
    ...(end !== undefined ? { endEvidence: end } : {}),
    ...(pages_anchored !== undefined ? { pagesAnchored: pages_anchored } : {}),
    ...(pages_inferred !== undefined ? { pagesInferred: pages_inferred } : {}),
  };
}

function sdkPage(page: unknown): unknown {
  if (!isObj(page)) return page;
  const provenance = isObj(page.provenance)
    ? { ...page.provenance, reason: sdkSpelling(SDK_PAGE_REASONS, page.provenance.reason) }
    : page.provenance;
  return {
    ...page,
    status: sdkSpelling(SDK_STEP_VALUES, page.status),
    ...(page.provenance !== undefined ? { provenance } : {}),
  };
}

/** Today's output of a platform step (by its 1.0.0 type) to the 1.0.0 output and the step's metadata. */
export function sdkStepOutput(type: string, today: unknown): SdkStepOutput {
  if (!isObj(today)) return { output: today };
  switch (type) {
    case 'ai.parse': {
      const { parserVersion: _version, document, ...parsed } = today;
      // A page's status and reason in the SDK's spelling (`no-text` is `no_text`).
      const rest = Array.isArray(parsed.pages)
        ? { ...parsed, pages: parsed.pages.map(sdkPage) }
        : parsed;
      if (!isObj(document)) return { output: rest };
      const { storageRef, renderedPdfRef, ...doc } = document;
      const stored = {
        ...(typeof storageRef === 'string' ? { storageRef } : {}),
        ...(typeof renderedPdfRef === 'string' ? { renderedPdfRef } : {}),
      };
      return {
        output: { ...rest, document: doc },
        ...(Object.keys(stored).length ? { metadata: { document: stored } } : {}),
      };
    }
    case 'ai.extract': {
      const { _grounding, ...output } = today;
      return { output, ...(isObj(_grounding) ? { metadata: { grounding: _grounding } } : {}) };
    }
    case 'ai.inspect': {
      const { _vision, ...output } = today;
      return { output, ...(isObj(_vision) ? { metadata: { vision: _vision } } : {}) };
    }
    case 'ai.describeFigures': {
      const { _figureCrops, ...output } = today;
      return {
        output,
        ...(isObj(_figureCrops) ? { metadata: { figureCrops: _figureCrops } } : {}),
      };
    }
    case 'ai.split': {
      const splits = Array.isArray(today.splits) ? today.splits.map(section) : today.splits;
      const sections = isObj(today.sections)
        ? Object.fromEntries(Object.entries(today.sections).map(([k, s]) => [k, section(s)]))
        : today.sections;
      return { output: { ...today, splits, sections } };
    }
    case 'ai.segment': {
      const summary = isObj(today.summary)
        ? {
            ...today.summary,
            ...(Array.isArray(today.summary.needsReview)
              ? {
                  needsReview: today.summary.needsReview.map((n) => {
                    if (!isObj(n)) return n;
                    const { page_range, ...rest } = n;
                    return { ...rest, pageRange: page_range };
                  }),
                }
              : {}),
          }
        : today.summary;
      const documents = Array.isArray(today.documents)
        ? today.documents.map(section)
        : today.documents;
      return { output: { ...today, summary, documents } };
    }
    case 'file.fillTemplate':
    case 'file.embedText':
    case 'file.readSheet':
    case 'file.writeSheet':
    case 'file.extractArchive':
      return { output: withFile(today) };
    case 'file.crop':
      return {
        output: {
          ...today,
          ...(Array.isArray(today.regions)
            ? { regions: today.regions.map((r) => (isObj(r) ? withFile(r) : r)) }
            : {}),
        },
      };
    case 'email.send': {
      const { provider, ...output } = today;
      return { output, ...(provider != null ? { metadata: { provider } } : {}) };
    }
    default:
      return { output: today };
  }
}
