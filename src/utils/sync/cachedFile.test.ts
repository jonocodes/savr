import { watchCachedFile } from "./cachedFile";

type Handler = (event: unknown) => void;

/** A stand-in for a RemoteStorage client: a local cache plus change events. */
function fakeClient(cached: Record<string, unknown> = {}) {
  const handlers = new Set<Handler>();
  let releaseRead: () => void = () => {};
  let readGate: Promise<void> = Promise.resolve();
  return {
    on: (_event: string, handler: Handler) => handlers.add(handler),
    removeEventListener: (_event: string, handler: Handler) => handlers.delete(handler),
    getFile: async (path: string) => {
      await readGate;
      return { data: cached[path] };
    },
    /** Hold reads until release(), to order a change event before the read. */
    holdReads() {
      readGate = new Promise((resolve) => (releaseRead = resolve));
      return () => releaseRead();
    },
    emit(relativePath: string, newValue: unknown) {
      for (const handler of handlers) handler({ relativePath, newValue });
    },
    listenerCount: () => handlers.size,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const PATH = "saves/a/index.html";

describe("watchCachedFile", () => {
  it("reports a cached file", async () => {
    const seen: unknown[] = [];
    watchCachedFile(fakeClient({ [PATH]: "<p>hi</p>" }), PATH, (d) => seen.push(d));
    await flush();
    expect(seen).toEqual(["<p>hi</p>"]);
  });

  it("reports null, then the file when sync delivers it", async () => {
    const client = fakeClient();
    const seen: unknown[] = [];
    watchCachedFile(client, PATH, (d) => seen.push(d));
    await flush();
    client.emit("saves/other/index.html", "<p>other</p>");
    client.emit(PATH, "<p>hi</p>");
    expect(seen).toEqual([null, "<p>hi</p>"]);
  });

  it("reports null when the file is removed", async () => {
    const client = fakeClient({ [PATH]: "<p>hi</p>" });
    const seen: unknown[] = [];
    watchCachedFile(client, PATH, (d) => seen.push(d));
    await flush();
    client.emit(PATH, undefined);
    expect(seen).toEqual(["<p>hi</p>", null]);
  });

  it("keeps a change that lands before the cache read returns", async () => {
    const client = fakeClient();
    const release = client.holdReads();
    const seen: unknown[] = [];
    watchCachedFile(client, PATH, (d) => seen.push(d));
    client.emit(PATH, "<p>hi</p>");
    release();
    await flush();
    expect(seen).toEqual(["<p>hi</p>"]);
  });

  it("reports nothing after it is stopped", async () => {
    const client = fakeClient();
    const release = client.holdReads();
    const seen: unknown[] = [];
    const stop = watchCachedFile(client, PATH, (d) => seen.push(d));
    stop();
    release();
    await flush();
    client.emit(PATH, "<p>hi</p>");
    expect(seen).toEqual([]);
    expect(client.listenerCount()).toBe(0);
  });
});
