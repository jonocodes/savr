/**
 * Coalesces remote change events into batched writes.
 *
 * Remote change events arrive one per article.json — hundreds in a row on a
 * new device. Each Dexie write re-runs every live query (the whole article
 * list) and re-renders it, so writing them one by one made the list fill in at
 * the speed of those re-renders. Changes are held for `delayMs` and written
 * together: articles still appear live, several per write.
 *
 * Ordering: the last change queued for a key wins (a delete replaces a pending
 * put and vice versa), and batches are written one after another, so a later
 * batch never lands before an earlier one.
 */
export interface ChangeBatch<T> {
  puts: T[];
  deletes: string[];
}

export interface ChangeBatcher<T> {
  /** Queue `value` for `key`; `null` queues a delete. */
  queue(key: string, value: T | null): void;
  /** Write everything queued now; resolves once it (and any earlier batch) is written. */
  flush(): Promise<void>;
  /** Changes queued but not yet handed to `write`. */
  readonly pending: number;
}

export function createChangeBatcher<T>(
  write: (batch: ChangeBatch<T>) => Promise<void>,
  delayMs: number,
  timers: {
    set: (fn: () => void, ms: number) => unknown;
    clear: (handle: unknown) => void;
  } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  }
): ChangeBatcher<T> {
  const pending = new Map<string, T | null>();
  let timer: unknown = null;
  let lastWrite: Promise<void> = Promise.resolve();

  function flush(): Promise<void> {
    if (timer !== null) {
      timers.clear(timer);
      timer = null;
    }
    if (pending.size === 0) return lastWrite;
    const entries = [...pending];
    pending.clear();
    const batch: ChangeBatch<T> = {
      puts: entries.flatMap(([, value]) => (value === null ? [] : [value])),
      deletes: entries.flatMap(([key, value]) => (value === null ? [key] : [])),
    };
    // Chain on the previous write, so batches commit in order.
    lastWrite = lastWrite.then(() => write(batch)).catch((error) => {
      console.error("Failed to apply remote changes:", error);
    });
    return lastWrite;
  }

  return {
    queue(key, value) {
      // Re-insert so the map's order follows the latest change.
      pending.delete(key);
      pending.set(key, value);
      if (timer === null) timer = timers.set(() => void flush(), delayMs);
    },
    flush,
    get pending() {
      return pending.size;
    },
  };
}
