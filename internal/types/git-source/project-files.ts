/**
 * Project files used by import (SDK 1.0): a workflow or agent imports a non-code file of its project
 * (`import offerLetter from './offer-letter.docx'`, `import style from './style.md'`, a skill's
 * `./invoice-check/SKILL.md`) and gets a {@link ProjectFileReference}. Where it passes the value says what
 * the file is: a File template (`file.fillTemplate`), `instructions` of an AI step or agent (text the model
 * always reads), or `files` of an agent (documents and skills it looks up when it needs them). There is no
 * resource concept and no marker file.
 *
 * The build stores every imported file with the build, keyed by path ({@link StoredProjectFiles}); a run
 * reads it by path from its own build.
 */
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { z } from 'zod';

/** The extensions an import turns into a {@link ProjectFileReference} (`@eigenpal/automations/files` types them). */
export const PROJECT_FILE_EXTENSIONS = ['docx', 'xlsx', 'pdf', 'md', 'txt', 'csv'] as const;
export type ProjectFileExtension = (typeof PROJECT_FILE_EXTENSIONS)[number];
const PROJECT_FILE = new RegExp(`\\.(${PROJECT_FILE_EXTENSIONS.join('|')})$`, 'i');

/** A skill's entry file: importing it brings the whole folder. */
export const SKILL_ENTRY = 'SKILL.md';

/** Whether a module path (a file, or an import specifier) is a project file an import turns into a reference. */
export function isProjectFileImport(path: string): boolean {
  return PROJECT_FILE.test(path);
}

/** Whether a project file is a skill's entry (`<folder>/SKILL.md`): its import is a skill, the folder comes along. */
export function isSkillEntry(path: string): boolean {
  return posix.basename(path) === SKILL_ENTRY;
}

/** Longest project-relative path a reference may carry. */
export const PROJECT_FILE_PATH_MAX_LENGTH = 256;

/** A project-relative path: forward slashes, no traversal, no hidden or dependency folders. */
export const ProjectFilePathSchema = z
  .string()
  .min(1)
  .max(PROJECT_FILE_PATH_MAX_LENGTH)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
      value
        .split('/')
        .every(
          (part) => !!part && part !== '..' && !part.startsWith('.') && part !== 'node_modules'
        ),
    'A project-relative path without "..", hidden folders or node_modules'
  );

/**
 * What a workflow or agent gets when it imports a non-code file of its project: the build replaces the module
 * with this frozen value. `{ kind: 'file', path }` names the file (`letters/offer-letter.docx`);
 * `{ kind: 'skill', path }` names the folder of an imported `SKILL.md` (`skills/invoice-check`). Paths are
 * project-relative.
 */
export type ProjectFileReference =
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'skill'; readonly path: string };
export const ProjectFileReferenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('file'), path: ProjectFilePathSchema }),
  z.strictObject({ kind: z.literal('skill'), path: ProjectFilePathSchema }),
]);
export function isProjectFileReference(value: unknown): value is ProjectFileReference {
  return ProjectFileReferenceSchema.safeParse(value).success;
}

/** The reference an import of the project file `path` (project-relative) compiles to. */
export function projectFileReferenceOf(path: string): ProjectFileReference {
  return isSkillEntry(path) ? { kind: 'skill', path: posix.dirname(path) } : { kind: 'file', path };
}

/** The file types `file.fillTemplate` fills. */
export const TEMPLATE_FILE = /\.(docx|xlsx)$/i;
export const TEMPLATE_FILE_NAMES = 'a Word .docx or Excel .xlsx file';

/** Text files that can be instructions (of an AI step or an agent): the model always reads them. */
export const TEXT_FILE = /\.(md|txt|csv)$/i;
export const TEXT_FILE_NAMES = 'Markdown .md, text .txt or CSV .csv';

/**
 * What an agent's `files` may be, besides a skill (a `SKILL.md`, whose folder comes along): text, and the
 * documents it reads (PDF), reads and fills (Word, Excel).
 */
export const AGENT_FILE = /\.(md|txt|csv|pdf|docx|xlsx)$/i;
export const AGENT_FILE_NAMES = 'Markdown, text, CSV, PDF, Word or Excel';

/** The largest imported file a build stores: 5 MiB. */
export const PROJECT_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** The most imported project files one build stores (skill folder files included). */
export const PROJECT_FILES_MAX_COUNT = 200;
/** The most bytes of imported project files one build stores, all files together: 100 MiB. */
export const PROJECT_FILES_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
/** The largest File template (an imported .docx or .xlsx): any imported file's limit. */
export const FILE_TEMPLATE_MAX_BYTES = PROJECT_FILE_MAX_BYTES;

/**
 * The most characters of `instructions` one AI step or one agent takes: its texts and the text of the files it
 * imports, joined. Checked by the build, by `eigenpal check` and at run time.
 */
export const INSTRUCTIONS_MAX_CHARS = 200_000;

/** Why a project file cannot be instructions, or undefined when it can (a text file). */
export function instructionsFileProblem(path: string): string | undefined {
  if (TEXT_FILE.test(path)) return undefined;
  return `instructions take text files (${TEXT_FILE_NAMES}); ${path} is not one. An agent reads other documents when it needs them: give them to it in files.`;
}

/** One part of `instructions`: a text, or an imported text file with its content. */
export type InstructionsPart = string | { path: string; text: string };

/**
 * One part of `instructions` as the model reads it: a text as written, trimmed; a file's text under a
 * `### <project path>` heading, so the model can tell the files apart and name the one it follows. Empty when
 * the text is blank.
 */
export function instructionsPartText(part: InstructionsPart): string {
  if (typeof part === 'string') return part.trim();
  const text = part.text.trim();
  return text ? `### ${part.path}\n\n${text}` : '';
}

/**
 * The text of `instructions`: its parts in the order written (see {@link instructionsPartText}), joined by a
 * blank line. Throws a clear error for a file that is not text, and for text over
 * {@link INSTRUCTIONS_MAX_CHARS}.
 */
export function joinInstructions(parts: readonly InstructionsPart[]): string {
  for (const part of parts)
    if (typeof part !== 'string') {
      const problem = instructionsFileProblem(part.path);
      if (problem) throw new Error(problem);
    }
  const text = parts.map(instructionsPartText).filter(Boolean).join('\n\n');
  if (text.length > INSTRUCTIONS_MAX_CHARS)
    throw new Error(
      `The instructions are ${text.length} characters, over the ${INSTRUCTIONS_MAX_CHARS} an AI step or agent takes. Shorten them, or give long documents to an agent in files: it reads them when it needs them.`
    );
  return text;
}

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * The project files a build stores (`projectResourcesS3Path`, by publication commit): every file a workflow or
 * agent imports, and every file of an imported skill folder, by project-relative path. Each file's bytes are
 * their own object (`projectResourceFileS3Path`, by the same commit and their SHA-256), up to
 * {@link PROJECT_FILE_MAX_BYTES}.
 */
export const StoredProjectFilesSchema = z.strictObject({
  format: z.literal(3),
  files: z.array(
    z.strictObject({
      path: ProjectFilePathSchema,
      sha256: Sha256Schema,
      size: z.number().int().nonnegative().max(PROJECT_FILE_MAX_BYTES),
    })
  ),
});
export type StoredProjectFiles = z.infer<typeof StoredProjectFilesSchema>;
export type StoredProjectFile = StoredProjectFiles['files'][number];

/** The SHA-256 of bytes, hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The digest of a set of imported project files (`path` and content SHA-256, sorted by path), or undefined
 * for none. A workflow definition carries it (`filesDigest`): a version is written only when the definition
 * changes, so a commit that changes only a .docx or .md must change the definitions that import it.
 */
export function projectFilesDigest(
  files: ReadonlyArray<{ path: string; sha256: string }>
): string | undefined {
  if (!files.length) return undefined;
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)))
    hash.update(`${file.path}\0${file.sha256}\n`);
  return hash.digest('hex');
}
