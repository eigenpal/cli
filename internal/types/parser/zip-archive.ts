/**
 * ZIP is a workflow *input container*, not a parseable document MIME.
 * Keep this list next to the parser registry so search-files and uploads
 * recognize the same variants without putting ZIP in ParserCategory.
 */
export const ZIP_ARCHIVE_MIME_TYPES = [
  'application/zip',
  'application/x-zip',
  'application/x-zip-compressed',
  'application/zip-compressed',
  'multipart/x-zip',
] as const;

/** Canonical MIME written for native ZIP uploads. */
export const ZIP_CANONICAL_MIME_TYPE = 'application/zip';

/**
 * ASiC containers (ETSI EN 319 162): ZIP files that hold documents next to their electronic signatures.
 * Types and extensions as registered with IANA. The long extension comes first: it is the canonical one.
 * They open like any ZIP. Nothing here, or in any caller, verifies a signature.
 */
export const ASIC_MIME_TYPE_BY_EXTENSION = {
  asice: 'application/vnd.etsi.asic-e+zip',
  sce: 'application/vnd.etsi.asic-e+zip',
  asics: 'application/vnd.etsi.asic-s+zip',
  scs: 'application/vnd.etsi.asic-s+zip',
} as const;

const ASIC_MIME_SET: ReadonlySet<string> = new Set(Object.values(ASIC_MIME_TYPE_BY_EXTENSION));
const ZIP_ARCHIVE_MIME_SET: ReadonlySet<string> = new Set([
  ...ZIP_ARCHIVE_MIME_TYPES,
  ...ASIC_MIME_SET,
]);

const baseMimeType = (mimeType: string): string =>
  mimeType.split(';')[0]?.trim().toLowerCase() ?? '';

export function isAsicContainerMimeType(mimeType: string): boolean {
  return ASIC_MIME_SET.has(baseMimeType(mimeType));
}

export function isAsicContainerFilename(filename: string): boolean {
  return /\.(asice|sce|asics|scs)$/i.test(filename);
}

/**
 * True for the container's own files: the root `mimetype` marker and everything in `META-INF/`, where
 * EN 319 162-1 puts signatures, time-stamps and manifests. The signed documents are outside that folder.
 */
export function isAsicMetadataPath(path: string): boolean {
  return path === 'mimetype' || /^META-INF\//i.test(path);
}

/** True for every type that opens as a ZIP: the ZIP variants and ASiC containers. */
export function isZipArchiveMimeType(mimeType: string): boolean {
  return ZIP_ARCHIVE_MIME_SET.has(baseMimeType(mimeType));
}

export function isZipArchiveFilename(filename: string): boolean {
  return filename.toLowerCase().endsWith('.zip') || isAsicContainerFilename(filename);
}

/** True when the declared MIME or the filename identifies a ZIP archive or an ASiC container. */
export function isZipArchive(filename: string, mimeType: string): boolean {
  if (isZipArchiveMimeType(mimeType)) return true;
  return isZipArchiveFilename(filename);
}

/**
 * MIME for a file extracted from a ZIP. Nested ZIPs are `application/zip`
 * via this helper — never ParserCategory, which does not list ZIP.
 */
export function mimeTypeForArchiveEntry(
  filename: string,
  mimeTypeForExtension: (extension: string) => string | undefined
): string {
  const base = filename.split('/').pop() ?? filename;
  if (base.toLowerCase().endsWith('.zip')) return ZIP_CANONICAL_MIME_TYPE;
  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot + 1) : '';
  return mimeTypeForExtension(ext) || 'application/octet-stream';
}
