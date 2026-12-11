import { libraryStats } from "./libraryStats";

describe("libraryStats", () => {
  it("counts and sums words per state in one pass", () => {
    expect(
      libraryStats([
        { state: "unread", wordCount: 100 },
        { state: "unread", wordCount: null },
        { state: "archived", wordCount: 50 },
        { state: "reading", wordCount: 999 },
      ])
    ).toEqual({
      total: 4,
      unreadCount: 2,
      archivedCount: 1,
      unreadWordCountSum: 100,
      archivedWordCountSum: 50,
    });
  });

  it("is all zeros for an empty library", () => {
    expect(libraryStats([])).toEqual({
      total: 0,
      unreadCount: 0,
      archivedCount: 0,
      unreadWordCountSum: 0,
      archivedWordCountSum: 0,
    });
  });
});
