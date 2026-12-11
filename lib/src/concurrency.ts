/**
 * Run `task` over `items` with at most `limit` running at once, resolving
 * once all have settled. Tasks are started in order. A task that throws
 * rejects the whole run (as Promise.all would) — callers that want to keep
 * going should catch inside the task.
 */
export async function forEachConcurrently<T>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<void>
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      await task(items[index], index);
    }
  };
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, worker));
}
