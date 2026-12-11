import { forEachConcurrently } from "../src/concurrency";

const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

describe("forEachConcurrently", () => {
  it("runs every item, in start order, never more than `limit` at once", async () => {
    const started: number[] = [];
    let running = 0;
    let peak = 0;
    await forEachConcurrently([0, 1, 2, 3, 4, 5, 6], 3, async (item, index) => {
      expect(item).toBe(index);
      started.push(item);
      running++;
      peak = Math.max(peak, running);
      await tick();
      running--;
    });
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(3);
  });

  it("handles an empty list and a limit larger than the list", async () => {
    const seen: number[] = [];
    await forEachConcurrently([], 4, async () => {
      seen.push(1);
    });
    await forEachConcurrently([7], 4, async (item) => {
      seen.push(item);
    });
    expect(seen).toEqual([7]);
  });

  it("rejects when a task throws", async () => {
    await expect(
      forEachConcurrently([1, 2], 2, async (item) => {
        if (item === 2) throw new Error("boom");
      })
    ).rejects.toThrow("boom");
  });
});
