/**
 * Pagination (CLI_SPEC section 6): `--limit` (default 30, at most 100),
 * `--cursor`, `--all` (up to 10,000 items). The cursor is opaque. A server
 * list answers `{ data, nextCursor }` (`cursorSource`); a list the CLI pages
 * itself uses `offsetSource`.
 *
 *   const page = await paginate(ctx, cursorSource(async ({ limit, cursor }) => {
 *     const body = await client.get('/v1/reviews', { limit: String(limit), ...(cursor && { cursor }) });
 *     return { items: body.data, nextCursor: body.nextCursor };
 *   }));
 *   emitList(page, { noun: 'review tasks', columns });
 */
import { CliError } from './errors';
import { warning } from './output';
import type { HandlerContext } from './types';

export const DEFAULT_LIMIT = 30;
export const MAX_LIMIT = 100;
export const MAX_ALL = 10_000;

export interface PageRequest {
  limit: number;
  /** Opaque kernel cursor, or null for the first page. */
  cursor: string | null;
}

export interface FetchedPage<T> {
  items: T[];
  nextCursor: string | null;
  total?: number | null;
}

export type PageSource<T> = (request: PageRequest) => Promise<FetchedPage<T>>;

type CursorState = { o: number } | { c: string };

export function encodeCursor(state: CursorState): string {
  return Buffer.from(JSON.stringify(state)).toString('base64url');
}

export function decodeCursor(cursor: string): CursorState {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as CursorState;
    if (value && typeof value === 'object' && ('o' in value || 'c' in value)) return value;
  } catch {
    // falls through
  }
  throw new CliError('invalid_value', 'The --cursor is not one this CLI printed.', {
    hint: 'Pass the cursor exactly as the last page printed it, or leave --cursor out.',
  });
}

/** The page flags of a list command, checked. */
export function listOptions(ctx: Pick<HandlerContext, 'flags'>): {
  limit: number;
  cursor: string | null;
  all: boolean;
} {
  const raw = ctx.flags.limit;
  const limit = raw === undefined ? DEFAULT_LIMIT : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
    throw new CliError('invalid_value', `--limit must be between 1 and ${MAX_LIMIT}.`, {
      hint: `Use --all to follow every page (up to ${MAX_ALL.toLocaleString('en-US')} items).`,
    });
  const cursor = typeof ctx.flags.cursor === 'string' ? ctx.flags.cursor : null;
  return { limit, cursor, all: ctx.flags.all === true };
}

/** A list the CLI holds or merges itself, paged by `limit` and an offset. */
export function offsetSource<T>(
  fetch: (request: { limit: number; offset: number }) => Promise<{
    items: T[];
    total?: number | null;
    hasMore?: boolean;
  }>
): PageSource<T> {
  return async ({ limit, cursor }) => {
    const state = cursor ? decodeCursor(cursor) : { o: 0 };
    if (!('o' in state)) throw decodeCursor('');
    const offset = state.o;
    const page = await fetch({ limit, offset });
    const end = offset + page.items.length;
    const more =
      page.hasMore ??
      (typeof page.total === 'number' ? end < page.total : page.items.length === limit);
    return {
      items: page.items,
      total: page.total ?? null,
      nextCursor: more && page.items.length > 0 ? encodeCursor({ o: end }) : null,
    };
  };
}

/** A server list: `cursor` and `limit` in, `{ data, nextCursor }` out. */
export function cursorSource<T>(
  fetch: (request: { limit: number; cursor: string | null }) => Promise<{
    items: T[];
    nextCursor: string | null;
    total?: number | null;
  }>
): PageSource<T> {
  return async ({ limit, cursor }) => {
    const state = cursor ? decodeCursor(cursor) : null;
    if (state && !('c' in state)) throw decodeCursor('');
    const page = await fetch({ limit, cursor: state ? state.c : null });
    return {
      items: page.items,
      total: page.total ?? null,
      nextCursor: page.nextCursor ? encodeCursor({ c: page.nextCursor }) : null,
    };
  };
}

/** One page, or with `--all` every page up to 10,000 items, as `{ items, nextCursor, total }`. */
export async function paginate<T>(
  ctx: Pick<HandlerContext, 'flags'>,
  source: PageSource<T>
): Promise<FetchedPage<T>> {
  const { limit, cursor, all } = listOptions(ctx);
  if (!all) return source({ limit, cursor });
  const items: T[] = [];
  let next: string | null = cursor;
  let total: number | null | undefined;
  do {
    const page = await source({ limit: MAX_LIMIT, cursor: next });
    items.push(...page.items);
    total = page.total;
    next = page.nextCursor;
  } while (next && items.length < MAX_ALL);
  if (next)
    warning(
      'list_truncated',
      `Stopped at ${items.length.toLocaleString('en-US')} items; continue with --cursor ${next}.`
    );
  return { items: items.slice(0, MAX_ALL), nextCursor: next, total };
}

/** A list read whole (from the server or this machine), paged by the kernel cursor. */
export function localSource<T>(load: () => Promise<T[]> | T[]): PageSource<T> {
  let all: Promise<T[]> | null = null;
  return offsetSource(async ({ limit, offset }) => {
    all ??= Promise.resolve(load());
    const items = await all;
    return { items: items.slice(offset, offset + limit), total: items.length };
  });
}
