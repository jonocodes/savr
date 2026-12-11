import type RemoteStorage from "remotestoragejs";

/**
 * Make remotestoragejs fetch article metadata before article bodies.
 *
 * RS syncs by queueing one task per path and running up to `numThreads` (10)
 * of them at a time, in the order they were queued. A folder listing queues
 * its items, so `saves/a/`'s files (article.json, index.html with every image
 * inlined, raw.html, resources/…) all go ahead of `saves/b/article.json`. On a
 * new device the list only fills in as fast as the whole library downloads:
 * the last article appears when nearly every byte has arrived.
 *
 * RS also collects new tasks only when its queue is empty, at most ~100 per
 * round, in cache-key order (an article's folder, its article.json, then its
 * bodies), so the list filled in waves of about a dozen articles.
 *
 * This patch keeps RS's own `collectDiffTasks` and `doTasks` logic, but both
 * pick tasks in priority order: `article.json` files (all the list needs),
 * then folder listings (they discover the rest), then everything else.
 * Nothing is skipped, the per-round cap is unchanged, and `sync-done` still
 * fires only when the queue is empty, so offline caching and the reconcile are
 * unchanged.
 *
 * Written against remotestoragejs 2.0.0-beta.10's `Sync#collectDiffTasks`
 * and `Sync#doTasks`. If the
 * internals it relies on are missing, it leaves RS alone and logs a warning.
 */

interface RSNodeLike {
  path?: string;
}

interface SyncInternals {
  _tasks: Record<string, unknown>;
  _running: Record<string, Promise<unknown>>;
  _timeStarted: Record<string, number>;
  done: boolean;
  rs: {
    _emit(event: string): void;
    local: { forAllNodes(cb: (node: RSNodeLike) => void): Promise<unknown> };
    access: { checkPathPermission(path: string, mode: "r" | "rw"): boolean };
  };
  isCorrupt(node: RSNodeLike): boolean;
  needsFetch(node: RSNodeLike): boolean;
  needsPush(node: RSNodeLike): boolean | undefined;
  addTask(path: string): void;
  tasksWanted(): number;
  hasTasks(): boolean;
  now(): number;
  doTask(path: string): Promise<unknown>;
  finishTask(result: unknown): unknown;
  doTasks(): boolean;
  collectDiffTasks(): Promise<number>;
}

/** 0: article metadata, 1: folders, 2: everything else. */
export function taskRank(path: string): 0 | 1 | 2 {
  if (path.endsWith("/article.json")) return 0;
  if (path.endsWith("/")) return 1;
  return 2;
}

/** Article metadata, then folders, then the rest; stable within each group. */
export function prioritizeTaskPaths(paths: string[]): string[] {
  const groups: [string[], string[], string[]] = [[], [], []];
  for (const path of paths) groups[taskRank(path)].push(path);
  return groups.flat();
}

/** Upstream queues at most this many tasks per collection round (`num > 100`). */
const TASKS_PER_ROUND = 101;

/**
 * RS's `Sync#collectDiffTasks` (which tasks a sync round queues), choosing
 * the round's tasks in `prioritizeTaskPaths` order instead of cache-key order.
 */
export async function prioritizedCollectDiffTasks(this: SyncInternals): Promise<number> {
  const due: string[] = [];
  await this.rs.local.forAllNodes((node) => {
    if (this.isCorrupt(node)) {
      console.warn("[Sync] WARNING: corrupt node in local cache", node);
      if (typeof node === "object" && node.path) due.push(node.path);
    } else if (
      (this.needsFetch(node) && this.rs.access.checkPathPermission(node.path!, "r")) ||
      (!node.path!.endsWith("/") &&
        this.needsPush(node) &&
        this.rs.access.checkPathPermission(node.path!, "rw"))
    ) {
      due.push(node.path!);
    }
  });
  const round = prioritizeTaskPaths(due).slice(0, TASKS_PER_ROUND);
  for (const path of round) this.addTask(path);
  return round.length;
}

/** RS's `Sync#doTasks`, starting tasks in `prioritizeTaskPaths` order. */
export function prioritizedDoTasks(this: SyncInternals): boolean {
  const numToAdd = this.tasksWanted() - Object.keys(this._running).length;
  if (numToAdd <= 0) return true;

  if (this.hasTasks() && !this.done) {
    this.rs._emit("sync-started");
  }

  let numAdded = 0;
  for (const path of prioritizeTaskPaths(Object.keys(this._tasks))) {
    if (!this._running[path]) {
      this._timeStarted[path] = this.now();
      this._running[path] = this.doTask(path).then(this.finishTask.bind(this));
      numAdded++;
      if (numAdded >= numToAdd) break;
    }
  }
  return numAdded >= numToAdd;
}

const REQUIRED = [
  "doTasks",
  "collectDiffTasks",
  "tasksWanted",
  "hasTasks",
  "now",
  "doTask",
  "finishTask",
  "isCorrupt",
  "needsFetch",
  "needsPush",
  "addTask",
] as const;

/** Patch a Sync instance's prototype; false (and RS untouched) if it doesn't look like one. */
export function patchSyncPrototype(sync: object): boolean {
  const proto = Object.getPrototypeOf(sync) as Record<string, unknown> | null;
  if (!proto) return false;
  if (proto.doTasks === prioritizedDoTasks && proto.collectDiffTasks === prioritizedCollectDiffTasks) {
    return true;
  }
  const internals = sync as Partial<SyncInternals>;
  if (
    REQUIRED.some((name) => typeof proto[name] !== "function") ||
    typeof internals._tasks !== "object" ||
    typeof internals._running !== "object" ||
    typeof internals._timeStarted !== "object"
  ) {
    console.warn("[rsPatch] RS Sync internals not as expected; metadata-first sync not applied.");
    return false;
  }
  proto.doTasks = prioritizedDoTasks;
  proto.collectDiffTasks = prioritizedCollectDiffTasks;
  return true;
}

/**
 * Apply the patch as soon as RS creates its Sync instance (on "ready", inside
 * RS). Call right after `new RemoteStorage(...)`.
 */
export function patchSyncFetchesMetadataFirst(rs: RemoteStorage): void {
  const target = rs as unknown as { sync?: object };
  if (target.sync) {
    patchSyncPrototype(target.sync);
    return;
  }
  let current: object | undefined;
  Object.defineProperty(target, "sync", {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (value: object | undefined) => {
      current = value;
      if (value) {
        patchSyncPrototype(value);
        // Patched once on the prototype, which covers later instances too, so
        // become a plain property again (RS also `delete`s it on cleanup).
        Object.defineProperty(target, "sync", {
          configurable: true,
          enumerable: true,
          writable: true,
          value,
        });
      }
    },
  });
}
