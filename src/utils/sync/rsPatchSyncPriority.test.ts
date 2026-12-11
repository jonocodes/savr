import { readFileSync } from "node:fs";
import path from "node:path";
import {
  patchSyncFetchesMetadataFirst,
  patchSyncPrototype,
  prioritizeTaskPaths,
  prioritizedCollectDiffTasks,
  prioritizedDoTasks,
} from "./rsPatchSyncPriority";

describe("prioritizeTaskPaths", () => {
  it("puts article.json first, then folders, then the rest, keeping queue order in each group", () => {
    expect(
      prioritizeTaskPaths([
        "/savr/saves/a/index.html",
        "/savr/saves/a/article.json",
        "/savr/saves/a/resources/",
        "/savr/saves/b/raw.html",
        "/savr/saves/b/",
        "/savr/saves/b/article.json",
        "/savr/saves/a/raw.html",
      ])
    ).toEqual([
      "/savr/saves/a/article.json",
      "/savr/saves/b/article.json",
      "/savr/saves/a/resources/",
      "/savr/saves/b/",
      "/savr/saves/a/index.html",
      "/savr/saves/b/raw.html",
      "/savr/saves/a/raw.html",
    ]);
  });
});

/** The parts of RS's Sync that doTasks touches, with tasks that never finish. */
class FakeSync {
  _tasks: Record<string, unknown[]> = {};
  _running: Record<string, Promise<unknown>> = {};
  _timeStarted: Record<string, number> = {};
  done = false;
  started: string[] = [];
  emitted: string[] = [];
  rs = {
    _emit: (event: string) => this.emitted.push(event),
    local: { forAllNodes: (cb: (node: { path: string }) => void) => this.local.forAllNodes(cb) },
    access: { checkPathPermission: () => true },
  };
  constructor(private threads: number) {}
  tasksWanted() {
    return this.threads;
  }
  hasTasks() {
    return Object.keys(this._tasks).length > 0;
  }
  now() {
    return 0;
  }
  doTask(path: string) {
    this.started.push(path);
    return new Promise(() => {});
  }
  finishTask() {}
  doTasks() {
    return false;
  }
  // Collection: a fake local cache of nodes, each due for fetch or push.
  nodes: { path: string; due: "fetch" | "push" | "none" }[] = [];
  local = {
    forAllNodes: async (cb: (node: { path: string }) => void) => {
      for (const node of this.nodes) cb(node);
    },
  };
  access = { checkPathPermission: () => true };
  isCorrupt() {
    return false;
  }
  needsFetch(node: { due: string }) {
    return node.due === "fetch";
  }
  needsPush(node: { due: string }) {
    return node.due === "push";
  }
  addTask(path: string) {
    this._tasks[path] = [];
  }
  collectDiffTasks() {
    return Promise.resolve(0);
  }
}

describe("prioritizedDoTasks", () => {
  it("starts metadata ahead of bodies queued before it, up to the thread count", () => {
    const sync = new FakeSync(3);
    for (const p of ["/s/a/index.html", "/s/a/raw.html", "/s/a/article.json", "/s/b/", "/s/b/article.json"]) {
      sync._tasks[p] = [];
    }
    sync._running["/s/a/raw.html"] = new Promise(() => {});

    expect(prioritizedDoTasks.call(sync as never)).toBe(true);
    // One thread was busy, so two start: both metadata files.
    expect(sync.started).toEqual(["/s/a/article.json", "/s/b/article.json"]);
    expect(sync.emitted).toEqual(["sync-started"]);

    sync.started = [];
    sync._running = {};
    prioritizedDoTasks.call(sync as never);
    expect(sync.started).toEqual(["/s/a/article.json", "/s/b/article.json", "/s/b/"]);
  });

  it("starts nothing when every thread is busy", () => {
    const sync = new FakeSync(1);
    sync._tasks["/s/a/article.json"] = [];
    sync._running["/s/x"] = new Promise(() => {});
    expect(prioritizedDoTasks.call(sync as never)).toBe(true);
    expect(sync.started).toEqual([]);
  });
});

describe("prioritizedCollectDiffTasks", () => {
  it("queues every due article.json ahead of the bodies listed before it, capped per round", async () => {
    const sync = new FakeSync(10);
    for (let i = 0; i < 40; i++) {
      sync.nodes.push(
        { path: `/s/${i}/`, due: "none" },
        { path: `/s/${i}/article.json`, due: "fetch" },
        { path: `/s/${i}/index.html`, due: "fetch" },
        { path: `/s/${i}/raw.html`, due: "fetch" },
        { path: `/s/${i}/resources/`, due: "fetch" }
      );
    }
    sync.nodes.push({ path: "/s/edited/article.json", due: "push" }, { path: "/s/x/", due: "push" });

    const queued = await prioritizedCollectDiffTasks.call(sync as never);

    expect(queued).toBe(101);
    const paths = Object.keys(sync._tasks);
    // All 41 metadata files (40 fetches + 1 local edit), then the 40 folders, then 20 bodies.
    expect(paths.slice(0, 41).every((p) => p.endsWith("/article.json"))).toBe(true);
    expect(paths.slice(41, 81).every((p) => p.endsWith("/resources/"))).toBe(true);
    expect(paths.slice(81)).toHaveLength(20);
    // A folder is never pushed (as upstream).
    expect(paths).not.toContain("/s/x/");
  });
});

describe("patchSyncPrototype", () => {
  it("replaces doTasks on a Sync-shaped prototype", () => {
    class LocalSync extends FakeSync {}
    const sync = new LocalSync(1);
    expect(patchSyncPrototype(sync)).toBe(true);
    expect(sync.doTasks).toBe(prioritizedDoTasks);
    expect(sync.collectDiffTasks).toBe(prioritizedCollectDiffTasks);
  });

  it("leaves anything else alone", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    class NotSync {
      doTasks() {
        return true;
      }
    }
    const other = new NotSync();
    const original = other.doTasks;
    expect(patchSyncPrototype(other)).toBe(false);
    expect(other.doTasks).toBe(original);
    warn.mockRestore();
  });
});

describe("patchSyncFetchesMetadataFirst", () => {
  it("patches the Sync instance RS assigns later, and stays a plain property", () => {
    class LateSync extends FakeSync {}
    const rs = {} as { sync?: object };
    patchSyncFetchesMetadataFirst(rs as never);
    const sync = new LateSync(1);
    rs.sync = sync;
    expect(rs.sync).toBe(sync);
    expect((sync as FakeSync).doTasks).toBe(prioritizedDoTasks);
    delete rs.sync;
    expect(rs.sync).toBeUndefined();
  });
});

describe("the remotestoragejs this patch was written against", () => {
  it("still has the doTasks and collectDiffTasks the patch replaces (re-check the patch after an RS upgrade)", () => {
    const release = readFileSync(
      path.join(path.dirname(require.resolve("remotestoragejs/package.json")), "release/remotestorage.js"),
      "utf8"
    );
    expect(release).toContain(
      'doTasks(){const e=this.tasksWanted()-Object.keys(this._running).length;if(e<=0)return!0;this.hasTasks()&&!this.done&&this.rs._emit("sync-started");let t,r=0;for(t in this._tasks)if(!this._running[t]&&(this._timeStarted[t]=this.now(),this._running[t]=this.doTask(t).then(this.finishTask.bind(this)),r++,r>=e))break;return r>=e}'
    );
    expect(release).toContain(
      'collectDiffTasks(){return o(this,void 0,void 0,function*(){let e=0;return this.rs.local.forAllNodes(t=>{e>100||(this.isCorrupt(t)?((0,c.default)("[Sync] WARNING: corrupt node in local cache",t),"object"==typeof t&&t.path&&(this.addTask(t.path),e++)):(this.needsFetch(t)&&this.rs.access.checkPathPermission(t.path,"r")||(0,d.isDocument)(t.path)&&this.needsPush(t)&&this.rs.access.checkPathPermission(t.path,"rw"))&&(this.addTask(t.path),e++))}).then(()=>e)})}'
    );
  });
});
