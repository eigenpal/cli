/** How many examples of a dataset are read or written at once. */
export const DATASET_CONCURRENCY = 8;

/**
 * `fn` for every item, at most `limit` at once, with the results in the order of `items`. After a failure no other
 * item is started, and the ones that run end before the first failure (in the order of `items`) is thrown: a caller
 * that undoes the work then finds all of it.
 */
export async function mapInOrder<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const failures: Array<{ index: number; error: unknown }> = [];
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (!failures.length && next < items.length) {
        const index = next++;
        try {
          results[index] = await fn(items[index]!);
        } catch (error) {
          failures.push({ index, error });
        }
      }
    })
  );
  if (failures.length) throw failures.sort((a, b) => a.index - b.index)[0]!.error;
  return results;
}
