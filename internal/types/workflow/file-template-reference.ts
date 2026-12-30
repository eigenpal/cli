import { ID_PREFIXES } from '../core/common';
import { ProjectFileReferenceSchema, TEMPLATE_FILE } from '../git-source/project-files';

/** What a `file.fillTemplate` `template` names: an imported project file, or a deprecated templates-table id. */
export type FileTemplateReference =
  | { kind: 'file'; path: string }
  | { kind: 'template-id'; id: string }
  | { kind: 'revision-id'; id: string }
  | { kind: 'path'; path: string }
  /** An imported project file of a type file.fillTemplate does not fill (`style.md`), or a skill. */
  | { kind: 'wrong-file'; path: string }
  | { kind: 'invalid'; value: unknown };

/**
 * Read a `file.fillTemplate` `template`. The value a workflow gets when it imports a .docx or .xlsx file
 * (`import offerLetter from './offer-letter.docx'`, a `ProjectFileReference`) names the file by its project
 * path; `tmpl_...` and `tmpr_...` are ids of the deprecated templates table, kept so that converted 0.25
 * workflows run. A path string is not a reference: the workflow imports the file.
 */
// TODO(1.3.0): remove with the 0.25 API layer: tmpl_/tmpr_ ids and the /v1/templates routes (docs/VUB_1_0_HANDOVER.md section 8).
export function parseFileTemplateReference(value: unknown): FileTemplateReference {
  const reference = ProjectFileReferenceSchema.safeParse(value);
  if (reference.success)
    return reference.data.kind === 'file' && TEMPLATE_FILE.test(reference.data.path)
      ? { kind: 'file', path: reference.data.path }
      : { kind: 'wrong-file', path: reference.data.path };
  if (typeof value !== 'string') return { kind: 'invalid', value };
  if (value.startsWith(`${ID_PREFIXES.TEMPLATE}_`)) return { kind: 'template-id', id: value };
  if (value.startsWith(`${ID_PREFIXES.TEMPLATE_REVISION}_`))
    return { kind: 'revision-id', id: value };
  if (/\.(docx|xlsx)$/i.test(value) || value.startsWith('./') || value.startsWith('../'))
    return { kind: 'path', path: value };
  return { kind: 'invalid', value };
}
