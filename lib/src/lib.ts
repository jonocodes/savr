import { ArticleAndRender, ArticleRenderExtra, Article } from "./models";
// import { version } from '../package.json' with { type: "json" };

import { DEFAULT_WPM } from "./readingSpeed";
import { getLocale, t } from "./messages";
export const DB_FILE_NAME = "db.json";

// TODO: maybe dont need this mapping since the subtype is the extension
export const mimeToExt: Record<string, string> = {
  "text/html": "html",
  "image/jpeg": "jpg", // TODO: add 'jpeg ?
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  // application/epub+zip
};

/** Whether `value` is an absolute http(s) URL — the only kind Savr opens or links. */
export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The URL to store on an article: a web URL, or the `file://<name>` label an
 * upload carries. Anything else (`javascript:`, `data:`, ...) becomes null, so
 * a delivered page can never plant a script URL in the library.
 */
export function safeArticleUrl(url: string | null | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("file://") || isHttpUrl(trimmed)) return trimmed;
  return null;
}

export function extractDomain(url: string): string | null {
  try {
    const parsedUrl = new URL(url);
    let domain = parsedUrl.hostname;

    if (domain.startsWith("www.")) {
      domain = domain.substring(4);
    }

    return domain;
  } catch (error) {
    console.error("Invalid URL:", error);
    return null;
  }
}

export function calcWordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function calcReadingTime(text: string, wordsPerMinute: number = DEFAULT_WPM): number {
  return Math.max(1, Math.ceil(calcWordCount(text) / wordsPerMinute));
}

export function humanReadableSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${bytes.toFixed(2)} ${units[index]}`;
}

/**
 * Formats minutes as a human-readable reading time string.
 * Examples:
 *   22 -> "22 min"
 *   60 -> "1 hr"
 *   150 -> "2 hr 30 min"
 *   1500 -> "1 day 1 hr"
 *   3000 -> "2 days 2 hr"
 */
export function formatReadTime(minutes: number): string {
  const totalHours = Math.floor(minutes / 60);
  const mins = minutes % 60;

  if (totalHours === 0) {
    return `${mins} ${t("min")}`;
  }

  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    const dayLabel = days === 1 ? t("day") : t("days");
    return hours > 0 ? `${days} ${dayLabel} ${hours} ${t("hr")}` : `${days} ${dayLabel}`;
  }

  return mins > 0 ? `${totalHours} ${t("hr")} ${mins} ${t("min")}` : `${totalHours} ${t("hr")}`;
}

// Publication date as shown on cards/article info. English keeps the historic
// toDateString() format ("Jan 15 2023"); other locales get the equivalent
// short localized form.
function formatDate(date: Date): string {
  const currentLocale = getLocale();
  if (currentLocale.toLowerCase().startsWith("en")) return date.toDateString();
  return date.toLocaleDateString(currentLocale, {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function generateInfoForCard(article: Article, wpm: number = DEFAULT_WPM): string {
  var result = "";

  if (article.author != null && article.author != "") {
    result = article.author;
  }

  if (article.publishedDate != null && article.publishedDate != undefined) {
    const pubDate = new Date(article.publishedDate);

    if (result == "") {
      result = formatDate(pubDate);
    } else {
      result = result + ", " + formatDate(pubDate);
    }
  }

  if (article.wordCount != null && article.wordCount > 0) {
    let read = formatReadTime(Math.ceil(article.wordCount / wpm));

    if (article.progress != null && article.progress != 0) {
      read = `${read} • ${article.progress}%`;
    }

    if (result == "") {
      result = read;
    } else {
      result = `${result} • ${read}`;
    }
  }

  return result;
}

// export function upsertArticleToList(articles: Article[], article: Article) {
//   const existingArticleIndex = articles.findIndex((a) => a.slug === article.slug);
//   if (existingArticleIndex !== -1) {
//     articles[existingArticleIndex] = article;
//   } else {
//     articles.unshift(article);
//   }
// }

// export function getArticleBySlug(articles: Article[], slug: string): Article | undefined {
//   return articles.find((article: Article) => article.slug === slug);
// }

export function generateInfoForArticle(article: Article): string {
  var result = "";

  if (article.url != null) {
    const domain = extractDomain(article.url);

    if (domain != null) {
      // Link only web URLs, and use the parsed href: URL serialization
      // percent-encodes `"`, `<` and `>`, so the attribute cannot be broken out of.
      result = isHttpUrl(article.url)
        ? `<a href="${new URL(article.url).href}">${domain}</a>`
        : domain;
    }
  }

  if (article.publishedDate != null && article.publishedDate != undefined) {
    const pubDate = new Date(article.publishedDate);

    if (result == "") {
      result = formatDate(pubDate);
    } else {
      result = result + " &#x2022; " + formatDate(pubDate);
    }
  }

  return result;
}

// export function filterAndPrepareArticles(articles: Article[]): ArticleAndRender[] {
//   const readable: ArticleAndRender[] = [];

//   for (const article of articles) {
//     const articleAndRender = toArticleAndRender(article);

//     if (article.state != "deleted") readable.push(articleAndRender);
//   }

//   return readable;
// }

// export function toArticleAndRender(article: Article): ArticleAndRender {
//   // const mimeType = new MIMEType(article.mimeType)
//   let ext = mimeToExt[article.mimeType];

//   // if (mimeType.type == "text") {
//   if (article.mimeType.startsWith("text/")) {
//     ext = "html";
//   }

//   const newValues: ArticleRenderExtra = {
//     infoForCard: generateInfoForCard(article),
//     fileName: `index.${ext}`,
//   };

//   return {
//     article: article,
//     extra: newValues,
//   };
// }

// export function articlesToRender(articles: Article[]): [ArticleAndRender[], ArticleAndRender[]] {
//   const readable: ArticleAndRender[] = [];
//   const archived: ArticleAndRender[] = [];

//   for (const article of articles) {
//     const articleAndRender = toArticleAndRender(article);

//     if (article.state === "archived") archived.push(articleAndRender);
//     else if (article.state != "deleted") readable.push(articleAndRender);
//   }

//   return [readable, archived];
// }

export function getFilePathContent(slug: string): string {
  return `saves/${slug}/index.html`;
}

export function getFilePathMetadata(slug: string): string {
  return `saves/${slug}/article.json`;
}

export function getFilePathRaw(slug: string): string {
  return `saves/${slug}/raw.html`;
}

export function getFileFetchLog(slug: string): string {
  return `saves/${slug}/fetch.log`;
}

export function getFilePathThumbnail(slug: string): string {
  return `saves/${slug}/resources/thumbnail.webp.data`;
}

export function getFilePathPdf(slug: string): string {
  return `saves/${slug}/document.pdf`;
}

export function getFilePathImage(slug: string, extension: string): string {
  return `saves/${slug}/image.${extension}`;
}
