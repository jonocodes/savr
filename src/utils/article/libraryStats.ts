import type { Article } from "../../../lib/src/models";

export interface LibraryStats {
  total: number;
  unreadCount: number;
  archivedCount: number;
  /** Sum of wordCount over unread articles (missing counts as 0). */
  unreadWordCountSum: number;
  /** Sum of wordCount over archived articles (missing counts as 0). */
  archivedWordCountSum: number;
}

/**
 * Counts and reading-time totals for the whole library, in one pass over the
 * rows a screen already has. (Screens used to run a live query per number;
 * every article write re-runs every live query.)
 */
export function libraryStats(articles: readonly Pick<Article, "state" | "wordCount">[]): LibraryStats {
  const stats: LibraryStats = {
    total: articles.length,
    unreadCount: 0,
    archivedCount: 0,
    unreadWordCountSum: 0,
    archivedWordCountSum: 0,
  };
  for (const article of articles) {
    if (article.state === "unread") {
      stats.unreadCount++;
      stats.unreadWordCountSum += article.wordCount || 0;
    } else if (article.state === "archived") {
      stats.archivedCount++;
      stats.archivedWordCountSum += article.wordCount || 0;
    }
  }
  return stats;
}
