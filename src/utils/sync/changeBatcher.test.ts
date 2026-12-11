import { createChangeBatcher, type ChangeBatch } from "./changeBatcher";

type Row = { slug: string; v: number };

function setup() {
  const writes: ChangeBatch<Row>[] = [];
  let resolveWrite: (() => void) | null = null;
  let holdWrites = false;
  const write = jest.fn(async (batch: ChangeBatch<Row>) => {
    writes.push(batch);
    if (holdWrites) await new Promise<void>((r) => (resolveWrite = r));
  });
  let scheduled: (() => void) | null = null;
  const batcher = createChangeBatcher<Row>(write, 50, {
    set: (fn) => {
      scheduled = fn;
      return 1;
    },
    clear: () => {
      scheduled = null;
    },
  });
  return {
    batcher,
    writes,
    write,
    fireTimer: () => scheduled?.(),
    hold: () => (holdWrites = true),
    // Lets the held write finish, and every later one through.
    release: () => {
      holdWrites = false;
      resolveWrite?.();
    },
  };
}

describe("createChangeBatcher", () => {
  it("writes everything queued within the delay as one batch", async () => {
    const { batcher, writes, fireTimer } = setup();
    batcher.queue("a", { slug: "a", v: 1 });
    batcher.queue("b", { slug: "b", v: 1 });
    batcher.queue("c", null);
    expect(writes).toHaveLength(0);

    fireTimer();
    await batcher.flush();

    expect(writes).toEqual([{ puts: [{ slug: "a", v: 1 }, { slug: "b", v: 1 }], deletes: ["c"] }]);
    expect(batcher.pending).toBe(0);
  });

  it("keeps only the last change per key: a delete is never undone by an earlier put", async () => {
    const { batcher, writes } = setup();
    batcher.queue("a", { slug: "a", v: 1 });
    batcher.queue("a", null);
    batcher.queue("b", null);
    batcher.queue("b", { slug: "b", v: 2 });
    await batcher.flush();

    expect(writes).toEqual([{ puts: [{ slug: "b", v: 2 }], deletes: ["a"] }]);
  });

  it("commits batches in order, even when a write is slow", async () => {
    const { batcher, writes, hold, release } = setup();
    hold();
    batcher.queue("a", { slug: "a", v: 1 });
    const first = batcher.flush();
    batcher.queue("a", null);
    const second = batcher.flush();

    // The second batch waits for the first write to finish.
    await new Promise((r) => setTimeout(r, 0));
    expect(writes).toHaveLength(1);
    release();
    await first;
    await second;
    expect(writes.map((b) => b.deletes)).toEqual([[], ["a"]]);
  });

  it("flush with nothing queued resolves after any write in progress", async () => {
    const { batcher, write } = setup();
    await batcher.flush();
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps going after a failed write", async () => {
    const { batcher, write, writes } = setup();
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    write.mockRejectedValueOnce(new Error("quota"));
    batcher.queue("a", { slug: "a", v: 1 });
    await batcher.flush();
    batcher.queue("b", { slug: "b", v: 1 });
    await batcher.flush();
    expect(writes).toHaveLength(1); // the rejected call isn't recorded by the mock's push
    expect(write).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });
});
