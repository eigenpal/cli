/**
 * The Git LFS pointer file (https://github.com/git-lfs/git-lfs/blob/main/docs/spec.md), byte for byte
 * what git-lfs writes: three lines, `version`, `oid sha256:<64 hex>`, `size <bytes>`. Nothing is added to
 * it, so every Git host and every git-lfs client reads it.
 */

export const LFS_POINTER_VERSION = 'version https://git-lfs.github.com/spec/v1';
/** git-lfs refuses to read a pointer larger than this; so do we. */
export const LFS_POINTER_MAX_BYTES = 1024;
const OID_RX = /^[0-9a-f]{64}$/;

export interface LfsObjectId {
  /** Lowercase hex SHA-256 of the object's bytes. */
  oid: string;
  size: number;
}

export function isLfsOid(value: string): boolean {
  return OID_RX.test(value);
}

/** The pointer file Git keeps in place of an LFS object's bytes. */
export function lfsPointer(oid: string, size: number): string {
  if (!isLfsOid(oid)) throw new Error('An LFS object id is a lowercase hex SHA-256');
  if (!Number.isSafeInteger(size) || size < 0)
    throw new Error('An LFS object size is a byte count');
  return `${LFS_POINTER_VERSION}\noid sha256:${oid}\nsize ${size}\n`;
}

/**
 * The object a pointer names, or null when the blob is not a pointer. Strict on purpose: the platform
 * trusts the content of a file, never `.gitattributes`, so a file is a pointer only when it is one.
 * Extension keys (`ext-0-...`) that git-lfs allows between the version and the oid are accepted.
 */
export function parseLfsPointer(blob: Uint8Array | string): LfsObjectId | null {
  const bytes = typeof blob === 'string' ? new TextEncoder().encode(blob) : blob;
  const size = bytes.byteLength;
  if (size === 0 || size > LFS_POINTER_MAX_BYTES) return null;
  const text = typeof blob === 'string' ? blob : new TextDecoder().decode(bytes);
  if (!text.endsWith('\n')) return null;
  const lines = text.slice(0, -1).split('\n');
  if (lines[0] !== LFS_POINTER_VERSION) return null;
  let oid: string | null = null;
  let length: number | null = null;
  for (const line of lines.slice(1)) {
    const space = line.indexOf(' ');
    if (space <= 0) return null;
    const key = line.slice(0, space);
    const value = line.slice(space + 1);
    if (key === 'oid') {
      if (!value.startsWith('sha256:') || !isLfsOid(value.slice(7))) return null;
      oid = value.slice(7);
    } else if (key === 'size') {
      if (!/^(0|[1-9]\d*)$/.test(value)) return null;
      length = Number(value);
      if (!Number.isSafeInteger(length)) return null;
    } else if (!/^ext-\d+-[a-z0-9-]+$/.test(key)) return null;
  }
  return oid !== null && length !== null ? { oid, size: length } : null;
}

/** Whether a blob starts like a pointer (cheap check before reading it whole). */
export function looksLikeLfsPointer(head: Uint8Array | string): boolean {
  const text = typeof head === 'string' ? head : new TextDecoder().decode(head.subarray(0, 64));
  return text.startsWith(`${LFS_POINTER_VERSION}\n`);
}
