import { Readability } from "@mozilla/readability";
import * as uri from "uri-js";
import { Article } from "./models";
import { version } from "../../package.json" with { type: "json" };
import mime from "mime";
import BaseClient from "remotestoragejs/release/types/baseclient";
import ArticleTemplate, { createArticleObject } from "./article";
import {
  generateInfoForArticle,
  calcWordCount,
  getFilePathRaw,
  getFilePathContent,
  getFilePathMetadata,
  getFileFetchLog,
  getFilePathPdf,
  getFilePathImage,
  mimeToExt,
} from "./lib";
import { DEFAULT_WPM } from "./readingSpeed";
import { saveResource } from "~/utils/sync/storage";
import { imageToDataUrl, FetchError } from "~/utils/article/tools";
import {
  downloadImage,
  formatAttempts,
  ImageDownloadError,
  proxyImageSource,
  type DownloadAttempt,
  type ImageSource,
} from "~/utils/net/imageSources";
import { downloadPage, PageDownloadError, proxyPageSource, type PageSource } from "~/utils/net/pageSources";
import { md5 } from "js-md5";
import {
  summarizeText,
  buildSummaryMeta,
  buildSummarySettings,
  coveragePercent,
  getEffectiveSummaryModel,
  type SummaryProvider,
} from "~/utils/ai/summarization";
import {
  getSummarizationEnabledFromCookie,
  getSummaryProviderFromCookie,
  getApiKeyForProvider,
} from "~/utils/cookies";
import { convertToHtml, detectContentType } from "./contentType";
import { recordLog, errorMessage } from "~/utils/logging";
import { t } from "./messages";

export const maxDimensionImage = 1024;
export const maxDimensionThumb = 256;

/**
 * Extract plain text from HTML content
 */
function extractTextFromHtml(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  return doc.body?.textContent?.trim() || "";
}

type ImageData = [string, string, HTMLImageElement, number, number]; // url, path, image, width, height

function getBaseDirectory(articleUrl: string): string {
  const parsedUrl = uri.parse(articleUrl);
  const path = parsedUrl.path;
  if (!path) return "";
  return path.endsWith("/") ? articleUrl : uri.resolve(articleUrl, ".");
}

// Parse srcset attribute and return the largest image URL
export function getLargestImageFromSrcset(srcset: string): string | null {
  if (!srcset || srcset.trim() === '') {
    return null;
  }

  // Parse srcset format: "url1 1x, url2 2x" or "url1 100w, url2 200w"
  const candidates = srcset.split(',').map(candidate => {
    const parts = candidate.trim().split(/\s+/);
    const url = parts[0];
    const descriptor = parts[1] || '1x';

    // Extract numeric value from descriptor (e.g., "2x" -> 2, "100w" -> 100)
    const numericValue = parseFloat(descriptor);
    const unit = descriptor.endsWith("w") ? "w" : "x";

    return { url, descriptor, numericValue, unit };
  });

  // Width (w) and density (x) descriptors aren't comparable. If any width
  // descriptors are present, choose among those; otherwise compare densities.
  const widthCandidates = candidates.filter((c) => c.unit === "w");
  const pool = widthCandidates.length > 0 ? widthCandidates : candidates;

  const largest = pool.reduce((max, current) => {
    return current.numericValue > max.numericValue ? current : max;
  }, pool[0]);

  return largest?.url || null;
}

// Extract a usable file extension from an image URL, ignoring query strings
// and hashes. Falls back to jpg for extensionless URLs.
function getImageExtensionFromUrl(imgUrl: string): string {
  try {
    const pathname = new URL(imgUrl).pathname;
    const filename = pathname.split("/").pop() ?? "";
    const dotIndex = filename.lastIndexOf(".");
    if (dotIndex > 0 && dotIndex < filename.length - 1) {
      return filename.slice(dotIndex + 1).toLowerCase();
    }
  } catch {
    // unparseable URL — use fallback
  }
  return "jpg";
}

// Lazy-loaded images (Medium and others) often render as a <picture> whose
// real image URL lives only in the <source> elements, with the <img> carrying
// no src at all. Readability discards such "empty" <img> elements before we
// ever see them, so the article ends up with no images. Hoist the largest
// <source> srcset onto a srcless <img> *before* Readability runs so the image
// survives parsing; extractImageUrls then downloads it and strips the sources.
//
// This is a workaround for a long-standing upstream gap (Readability's
// _fixLazyImages only inspects an element's own attributes, never child
// <source> elements). Background, history, and removal criteria:
// docs/readability-lazy-picture-workaround.md
export function hoistPictureSources(doc: Document): number {
  let hoisted = 0;
  doc.querySelectorAll("picture").forEach((picture) => {
    const img = picture.querySelector("img");
    if (!img) return;
    // Already has a usable src — nothing to hoist.
    if (img.getAttribute("src")) return;

    for (const source of Array.from(picture.querySelectorAll("source"))) {
      const srcset = source.getAttribute("srcset");
      if (!srcset) continue;
      const largest = getLargestImageFromSrcset(srcset);
      if (largest) {
        img.setAttribute("src", largest);
        hoisted += 1;
        break;
      }
    }
  });
  return hoisted;
}

export async function extractImageUrls(doc: Document, articleUrl: string | null): Promise<ImageData[]> {
  const imgElements = doc.querySelectorAll("img");
  const imgData: ImageData[] = [];

  let baseDirectory = null;

  if (articleUrl !== null) {
    baseDirectory = getBaseDirectory(articleUrl);
  }

  imgElements.forEach((img) => {
    let imgUrl = img.src;

    // Images are frequently wrapped in <picture> with one or more <source>
    // elements (Medium does this for every article image). The browser gives
    // <source> precedence over the <img>'s own src/srcset, so we must (a) use
    // a <source> srcset when the <img> has no usable srcset of its own, and
    // (b) strip the <source> elements afterward. Otherwise the rendered
    // article keeps loading the original remote images and ignores the local
    // copies we write into <img src> below.
    const picture = img.closest("picture");

    let srcset = img.getAttribute("srcset");
    if (!srcset && picture) {
      for (const source of Array.from(picture.querySelectorAll("source"))) {
        const sourceSrcset = source.getAttribute("srcset");
        if (sourceSrcset) {
          srcset = sourceSrcset;
          break;
        }
      }
    }

    if (srcset) {
      const largestFromSrcset = getLargestImageFromSrcset(srcset);
      if (largestFromSrcset) {
        imgUrl = largestFromSrcset;
        // Remove srcset attribute since we're replacing it with a single src
        img.removeAttribute('srcset');
        // Also remove sizes attribute if present, as it's only used with srcset
        img.removeAttribute('sizes');
      }
    }

    // Drop any <source> siblings so the browser falls back to the <img src>
    // we rewrite to the downloaded image.
    if (picture) {
      picture.querySelectorAll("source").forEach((source) => source.remove());
    }

    // If the imgUrl is a relative URL or starts with '/', prepend the baseDirectory
    if (baseDirectory !== null && !imgUrl.match(/^[a-zA-Z]+:\/\//)) {
      imgUrl = new URL(imgUrl, baseDirectory).href;
    }

    const ext = getImageExtensionFromUrl(imgUrl);

    const hash = md5(imgUrl);

    const localPath = `${hash}.${ext}`;

    imgData.push([imgUrl, localPath, img, img.width, img.height]);
  });

  return imgData;
}

/**
 * A neutral inline placeholder for an image that could not be downloaded.
 * Preserves the element's intended box so layout doesn't jump, and keeps the
 * saved article fully offline: a failed <img> must never keep a remote URL, or
 * every read would re-request it from a third party.
 */
export function imagePlaceholderDataUrl(width?: number, height?: number): string {
  const w = width && width > 0 ? Math.round(width) : 640;
  const h = height && height > 0 ? Math.round(height) : 360;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="#e6e6e6"/>` +
    `<path d="M${w * 0.35} ${h * 0.6}l${w * 0.12} -${h * 0.18}l${w * 0.1} ${h * 0.14}` +
    `l${w * 0.08} -${h * 0.1}l${w * 0.18} ${h * 0.24}z" fill="#bdbdbd"/>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Swap a failed <img> for the local placeholder. The original URL is kept in
 * `data-orig-src` so a future retry can find it without re-parsing the page.
 */
export function applyImagePlaceholder(
  img: HTMLImageElement,
  originalUrl: string,
  width?: number,
  height?: number
): void {
  img.dataset.origSrc = originalUrl;
  img.src = imagePlaceholderDataUrl(width, height);
}

// Download all the images and create a thumbnail. Save them to dataUrls in storage.
async function downloadAndResizeImages(
  imageData: ImageData[],
  article: Article,
  sendMessage: (percent: number | null, message: string | null) => void,
  imageSources: ImageSource[]
): Promise<{ successfulDownloads: number; savedBytes: number; savedFileCount: number }> {
  let successfulDownloads = 0;
  let savedBytes = 0;
  let savedFileCount = 0;
  let percent = 25;
  const endPercent = 93;

  const step = Math.round((endPercent - percent) / imageData.length / 2);

  let thumbnailPath: string | null = null;
  let thumbnailBlob: Blob | null = null;
  let maxArea = 0;

  for (const [url, localPath] of imageData) {
    sendMessage(
      percent,
      t("downloadingImage", { current: successfulDownloads + 1, total: imageData.length })
    );

    const ext = getImageExtensionFromUrl(url);

    // TODO: add support for .avif as on dgt.is
    const mimeType = mime.getType(ext) ?? "image/jpeg";

    let attempts: DownloadAttempt[] = [];
    try {
      const download = await downloadImage(url, imageSources);
      attempts = download.attempts;
      // Every download names the downloader that delivered it (and any
      // fallback before it) in the fetch log and the Diagnostics log.
      const downloader = formatAttempts(attempts);
      sendMessage(null, t("imageDownloadedVia", { downloader, url }));
      recordLog("info", "image", `Downloaded image via ${download.source}: ${url}`, {
        slug: article.slug,
        downloader,
      });

      const { blob, width, height } = await resizeImage(download.blob, maxDimensionImage);

      const dataUrl = await imageToDataUrl(blob);

      percent = percent + step;

      sendMessage(
        percent,
        t("resizingImage", { current: successfulDownloads + 1, total: imageData.length })
      );

      const outputFilePath = await saveResource(localPath, article.slug, dataUrl, mimeType);

      savedBytes += dataUrl.length;
      savedFileCount += 1;

      const relativePath = outputFilePath.replace("saves/" + article.slug + "/", "");

      const imgElement = imageData.find(([imgUrl]) => imgUrl === url)![2];
      imgElement.dataset.localPath = relativePath;
      imgElement.dataset.origSrc = url;

      imgElement.src = dataUrl;

      // Reserve the image's space up front. web.css styles article images as
      // `max-width: 100%; height: auto`, so without these attributes there is
      // no aspect ratio to go on and every image is a zero-height box until it
      // decodes — then it pops to full size and shoves the text below it. With
      // them the browser lays out the correct box immediately and the article
      // never reflows, however late the decode lands.
      imgElement.setAttribute("width", String(width));
      imgElement.setAttribute("height", String(height));

      successfulDownloads += 1;

      percent = percent + step;

      // thumbnail: ignore small images; otherwise prefer the one with the
      // most pixels (likely the highest quality).
      const area = width * height;
      if (area >= 5000 && area > maxArea) {
        maxArea = area;
        thumbnailPath = localPath;
        thumbnailBlob = blob;
      }
    } catch (e) {
      console.error("THUMB error downloading and saving image", e);
      // Replace the dead <img> with a local placeholder so the saved article
      // never points at a remote URL (and never re-requests it on every read).
      const entry = imageData.find(([imgUrl]) => imgUrl === url);
      if (entry) {
        const [, , imgElement, width, height] = entry;
        applyImagePlaceholder(imgElement, url, width, height);
      }
      if (e instanceof ImageDownloadError) {
        attempts = e.attempts;
        sendMessage(null, t("imageFailedVia", { attempts: formatAttempts(attempts), url }));
      } else {
        // Downloaded, but the bytes could not be decoded/resized or saved.
        sendMessage(null, t("imageFailedAfterDownload", { error: errorMessage(e), url }));
      }
      const meta: Record<string, unknown> = { slug: article.slug, error: errorMessage(e) };
      if (attempts.length > 0) meta.downloader = formatAttempts(attempts);
      const cause = e instanceof ImageDownloadError ? e.cause : e;
      if (cause instanceof FetchError) {
        meta.requestUrl = cause.requestUrl;
        meta.status = cause.status;
      }
      recordLog("warn", "image", `Failed to download image: ${url}`, meta);
    }
  }

  if (thumbnailBlob !== null) {
    const [url, localPath, img] = imageData.find(
      ([url, localPath]) => localPath === thumbnailPath
    )!;

    const { blob: resizedBlob } = await resizeImage(thumbnailBlob, maxDimensionThumb);

    const webpBlob = await convertToWebP(resizedBlob);

    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (reader.result) {
          resolve(reader.result as string);
        } else {
          reject(new Error("Failed to read blob as data URL"));
        }
      };
      reader.onerror = reject;
      reader.readAsDataURL(webpBlob);
    });

    const outputFilePath = await saveResource(
      "thumbnail.webp.data",
      article.slug,
      dataUrl,
      webpBlob.type
    );

    savedBytes += dataUrl.length;
    savedFileCount += 1;
  }

  return { successfulDownloads, savedBytes, savedFileCount };
}

async function processHtmlAndImages(
  article: Article,
  htmlText: string,
  sendMessage: (percent: number | null, message: string | null) => void,
  imageSources: ImageSource[]
): Promise<{ html: string; successfulDownloads: number; totalImages: number; savedImageBytes: number; savedImageFileCount: number }> {
  const parser = new DOMParser();
  const document = parser.parseFromString(htmlText, "text/html");
  // console.log(doc.querySelector('title').textContent);

  // const { document } = parseHTML(htmlText);

  // assigning a url allows relative paths to be resolved for images
  // const base = document.createElement("base");
  // base.href = article.url ?? ""; // Set your desired base URL here. will this work for all paths?

  const imageData = await extractImageUrls(document, article.url);

  sendMessage(25, t("downloadingImages"));

  const { successfulDownloads, savedBytes, savedFileCount } = await downloadAndResizeImages(
    imageData,
    article,
    sendMessage,
    imageSources
  );

  sendMessage(95, t("creatingThumbnail"));

  // const artObj = createArticleObject(article);

  return {
    html: document.documentElement.outerHTML,
    successfulDownloads,
    totalImages: imageData.length,
    savedImageBytes: savedBytes,
    savedImageFileCount: savedFileCount,
  };
}

const MAX_SLUG_LENGTH = 80;

function stringToSlug(str: string): string {
  str = str.replace(/^\s+|\s+$/g, ""); // trim
  str = str.toLowerCase();

  // remove accents, swap ñ for n, etc
  var from = "àáäâèéëêìíïîòóöôùúüûñç·/_,:;";
  var to = "aaaaeeeeiiiioooouuuunc------";
  for (var i = 0, l = from.length; i < l; i++) {
    str = str.replace(new RegExp(from.charAt(i), "g"), to.charAt(i));
  }

  str = str
    .replace(/[^a-z0-9 -]/g, "") // remove invalid chars
    .replace(/\s+/g, "-") // collapse whitespace and replace by -
    .replace(/-+/g, "-"); // collapse dashes

  return str.slice(0, MAX_SLUG_LENGTH).replace(/^-+|-+$/g, "");
}

// Slugs are derived from the title, which has two failure modes: titles with
// no Latin characters slugify to "" (article would be written to "saves//"
// and dropped by the reconciler), and two different articles with the same
// title would silently overwrite each other. Empty slugs fall back to the
// plain base "article"; a hash suffix is only appended when the slug is
// already taken by a different article. Re-ingesting the same URL keeps the
// same slug (idempotent).
export async function finalizeSlug(
  storageClient: BaseClient | null,
  article: Article
): Promise<void> {
  if (!article.slug) {
    article.slug = "article";
  }

  if (!storageClient) return;

  try {
    const existing = (await storageClient.getFile(
      getFilePathMetadata(article.slug),
      false
    )) as { data?: unknown } | null;
    if (existing?.data) {
      const meta =
        typeof existing.data === "string" ? JSON.parse(existing.data) : existing.data;
      const existingUrl = (meta as Article | null)?.url;
      // Same URL means we're re-ingesting the same article — keep the slug.
      if (article.url && existingUrl === article.url) return;
      article.slug = `${article.slug}-${md5(article.url ?? article.title ?? article.ingestDate).slice(0, 6)}`;
    }
  } catch {
    // No readable metadata at this slug — it's free to use.
  }
}

// Helper function to resize image to max dimension
export async function resizeImage(
  blob: Blob,
  maxDimension: number
): Promise<{ blob: Blob; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");

      if (!ctx) {
        reject(new Error("Failed to get canvas context"));
        return;
      }

      // Calculate new dimensions maintaining aspect ratio
      let { width, height } = img;
      if (width > height) {
        if (width > maxDimension) {
          height = (height * maxDimension) / width;
          width = maxDimension;
        }
      } else {
        if (height > maxDimension) {
          width = (width * maxDimension) / height;
          height = maxDimension;
        }
      }

      canvas.width = width;
      canvas.height = height;

      // Draw the resized image
      ctx.drawImage(img, 0, 0, width, height);

      // Convert to blob
      canvas.toBlob(
        (resizedBlob) => {
          if (resizedBlob) {
            // Report the canvas's own dimensions, not the pre-truncation
            // floats: assigning to canvas.width/height truncates, so these are
            // the real pixel dimensions of the blob we just produced. Callers
            // write them onto the <img> as width/height attributes, where a
            // sub-pixel aspect-ratio mismatch would reintroduce layout shift.
            resolve({ blob: resizedBlob, width: canvas.width, height: canvas.height });
          } else {
            reject(new Error("Failed to resize image"));
          }
        },
        blob.type || "image/jpeg",
        0.8
      ); // Use original type or default to JPEG with 0.8 quality
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Failed to load image for resizing"));
    };
    img.src = objectUrl;
  });
}

export async function convertToWebP(blob: Blob): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");

      if (!ctx) {
        reject(new Error("Failed to get canvas context"));
        return;
      }

      canvas.width = img.width;
      canvas.height = img.height;
      ctx.drawImage(img, 0, 0);

      canvas.toBlob(
        (webpBlob) => {
          if (webpBlob) {
            resolve(webpBlob);
          } else {
            reject(new Error("Failed to convert to WebP"));
          }
        },
        "image/webp",
        0.8
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Failed to load image for WebP conversion"));
    };
    img.src = objectUrl;
  });
}

// function guessContentType(input: string): string {
//   // Trim input to remove leading/trailing whitespace
//   const trimmedInput = input.trim();

//   // Simplified HTML check: match any tag or <!DOCTYPE html>
//   const htmlTagRegex = /^(<!DOCTYPE html>|<\s*[a-zA-Z][^>]*>.*<\/\s*[a-zA-Z][^>]*>)$/s;
//   if (htmlTagRegex.test(trimmedInput)) {
//     return "text/html";
//   }

//   // Markdown check: only look for headings
//   const markdownHeadingRegex = /^#{1,6}\s+/m; // Match lines starting with 1-6 # symbols
//   if (markdownHeadingRegex.test(trimmedInput)) {
//     return "text/markdown";
//   }

//   // TODO: this does not work well. try htmlparser2 and markdown-it/showdown parsing test

//   // // Check for HTML
//   // if (/<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>(.*?)<\/\1>/.test(trimmedInput)) {
//   //   return 'text/html';
//   // }

//   // // Check for Markdown
//   // if (
//   //   /^(#{1,6}\s|[*_~]{1,3}.*[*_~]{1,3}|!\[.*\]\(.*\)|\[.*\]\(.*\))/.test(
//   //     trimmedInput
//   //   )
//   // ) {
//   //   return 'text/markdown';
//   // }

//   // Default to plain text
//   return "text/plain";
// }

/**
 * Optional caller-supplied metadata that overrides what Readability derives.
 * Used by the advanced "Save raw content" form so the user can set the title/
 * author explicitly rather than relying on extraction.
 */
export type IngestOverrides = {
  title?: string | null;
  author?: string | null;
};

export type IngestOptions = {
  /**
   * Image sources tried before the proxy/direct fetch — e.g. the browser
   * extension for an extension-initiated save. Any image they fail on falls
   * back to the proxy (or the placeholder).
   */
  imageSources?: ImageSource[];
  /** Lines recorded at the top of the fetch log (e.g. how the page was downloaded). */
  fetchLogPrelude?: string[];
};

export function readabilityToArticle(
  html: string,
  contentType: string,
  url: string | null,
  overrides?: IngestOverrides
): [Article, string] {
  // var options = {};

  // if (url !== null) {
  //   options = { url, contentType };
  // }

  const parser = new DOMParser();
  const document = parser.parseFromString(html, "text/html");

  // assigning a url allows relative paths to be resolved for images
  const base = document.createElement("base");
  base.href = url ?? ""; // Set your desired base URL here. will this work for all paths?

  // Append the base element into the head
  document.head.appendChild(base);

  // Recover lazy-loaded <picture> images before Readability strips srcless
  // <img> elements (see hoistPictureSources).
  hoistPictureSources(document);

  let reader = new Readability(document);
  let readabilityResult = reader.parse();

  if (readabilityResult === null) {
    throw new Error("Readability did not parse");
  }

  const content = readabilityResult.content;
  if (!content) {
    throw new Error("Readability did not return article content");
  }

  const title = readabilityResult.title || `${mimeToExt[contentType]} ${Date.now()}`;
  const slug = stringToSlug(title);

  // sendMessage(15, "collecting images");

  // create a page with the html

  var pubDate: Date | null = null;

  if (readabilityResult.publishedTime) {
    pubDate = new Date(readabilityResult.publishedTime);

    if (isNaN(pubDate.getTime())) {
      pubDate = null;
    }
  }

  const wordCount = calcWordCount(content);

  const author = readabilityResult.byline ?? null;

  const article: Article = {
    slug: slug,
    title,
    url: url,
    state: "unread", // unread, reading, finished, archived, deleted, ingesting
    publication: null,
    author: author,
    publishedDate: pubDate?.toISOString(),
    ingestDate: new Date().toISOString(),
    ingestPlatform: `typescript/web (${version})`,
    ingestSource: "bookmarklet",
    mimeType: contentType,
    wordCount: wordCount,
    readingWpm: null,
    progress: 0,
  };

  // Apply caller-supplied overrides (advanced form). A provided title also drives
  // the slug so the stored folder name matches what the user chose.
  if (overrides?.title != null && overrides.title.trim() !== "") {
    article.title = overrides.title.trim();
    article.slug = stringToSlug(article.title);
  }
  if (overrides?.author != null && overrides.author.trim() !== "") {
    article.author = overrides.author.trim();
  }

  return [article, content];
}

export async function ingestHtml(
  storageClient: BaseClient | null,
  html: string,
  contentType: string,
  url: string | null,
  sendMessage: (percent: number | null, message: string | null) => void,
  overrides?: IngestOverrides,
  options?: IngestOptions
): Promise<{ article: Article; successfulDownloads: number; totalImages: number }> {
  const [article, content] = readabilityToArticle(html, contentType, url, overrides);
  return persistArticle(storageClient, article, content, html, sendMessage, {
    ...options,
    startMessage: `readability finished for ${article.slug}`,
  });
}

/**
 * Ingest already-extracted "raw" content, bypassing Readability entirely.
 *
 * The caller (e.g. a site-specific bookmarklet) is responsible for producing the
 * body and metadata; Savr stores them verbatim and runs the normal downstream
 * pipeline (image download, offline render, optional AI summary, sync). This is
 * the path for content Savr cannot extract itself — e.g. a YouTube transcript,
 * which isn't present in the statically-fetched page and which Readability would
 * reject.
 */
export async function ingestRaw(
  storageClient: BaseClient | null,
  params: {
    content: string;
    contentType?: "auto" | "text/html" | "text/markdown" | "text/plain";
    title: string;
    author?: string | null;
    url?: string | null;
    publishedDate?: string | null;
  },
  sendMessage: (percent: number | null, message: string | null) => void,
  options?: IngestOptions
): Promise<{ article: Article; successfulDownloads: number; totalImages: number }> {
  const requestedType = params.contentType ?? "auto";
  const actualContentType =
    requestedType === "auto" ? detectContentType(params.content) : requestedType;
  const bodyHtml = convertToHtml(params.content, actualContentType);

  const title = params.title.trim() || `raw ${Date.now()}`;

  const article: Article = {
    slug: stringToSlug(title),
    title,
    url: params.url?.trim() || null,
    state: "unread",
    publication: null,
    author: params.author?.trim() || null,
    publishedDate: params.publishedDate?.trim() || undefined,
    ingestDate: new Date().toISOString(),
    ingestPlatform: `typescript/web (${version})`,
    ingestSource: "raw",
    mimeType: "text/html",
    wordCount: calcWordCount(bodyHtml),
    readingWpm: null,
    progress: 0,
  };

  return persistArticle(storageClient, article, bodyHtml, bodyHtml, sendMessage, {
    ...options,
    startMessage: `raw content received for ${article.slug}`,
  });
}

/**
 * Shared downstream pipeline for every ingest path: finalize the slug, store the
 * raw source, download/resize images for offline use, render the reader view,
 * optionally summarize, and persist metadata for sync.
 *
 * @param content  body HTML used for image processing and rendering
 * @param rawHtml  the source stored verbatim as raw.html
 */
async function persistArticle(
  storageClient: BaseClient | null,
  article: Article,
  content: string,
  rawHtml: string,
  sendMessage: (percent: number | null, message: string | null) => void,
  opts?: IngestOptions & { startMessage?: string }
): Promise<{ article: Article; successfulDownloads: number; totalImages: number }> {
  const logMessages: string[] = [...(opts?.fetchLogPrelude ?? [])];

  // Wrapper to collect log messages while still calling the original sendMessage
  const sendMessageWithLog = (percent: number | null, message: string | null) => {
    if (message) {
      logMessages.push(message);
    }
    sendMessage(percent, message);
  };

  await finalizeSlug(storageClient, article);

  if (opts?.startMessage) {
    sendMessageWithLog(null, opts.startMessage);
  }

  // TODO: sanitize out the js before saving raw
  await storageClient?.storeFile("text/html", getFilePathRaw(article.slug), rawHtml);

  sendMessageWithLog(20, t("collectingImages"));

  const { html: processedHtml, successfulDownloads, totalImages, savedImageBytes, savedImageFileCount } = await processHtmlAndImages(
    article,
    content,
    sendMessageWithLog,
    // Supplied sources (the browser extension) first; the proxy/direct fetch
    // stays as the per-image fallback.
    [...(opts?.imageSources ?? []), proxyImageSource()]
  );

  sendMessageWithLog(
    null,
    t("imagesDownloadedForOfflineUse", { downloaded: successfulDownloads, total: totalImages })
  );

  const rendered = ArticleTemplate({
    title: article.title,
    byline: article.author || "",
    published: generateInfoForArticle(article),
    readTime: t("minuteRead", { count: Math.ceil((article.wordCount ?? 0) / DEFAULT_WPM) }),
    content: processedHtml,
  });

  await storageClient?.storeFile("text/html", getFilePathContent(article.slug), rendered);

  // Generate AI summary (if enabled in preferences and API key is configured)
  const summarizationEnabled = getSummarizationEnabledFromCookie();
  const provider = getSummaryProviderFromCookie() as SummaryProvider;
  const apiKey = getApiKeyForProvider(provider);

  if (summarizationEnabled && apiKey) {
    sendMessageWithLog(80, t("generatingSummary"));
    try {
      const plainText = extractTextFromHtml(content);
      if (plainText.length > 100) {
        const model = getEffectiveSummaryModel(provider);
        const settings = buildSummarySettings();
        const { summary, coverage, cutOff } = await summarizeText(
          plainText,
          settings,
          provider,
          apiKey,
          model
        );
        if (summary) {
          article.summary = summary;
          // Kept in summaryMeta so the article screen flags an incomplete summary.
          article.summaryMeta = buildSummaryMeta({
            model,
            provider,
            detailLevel: settings.detailLevel,
            coverage,
            cutOff,
          });
          sendMessageWithLog(
            null,
            coverage < 1
              ? t("summaryGeneratedPartial", { percent: coveragePercent(coverage) })
              : t("summaryGenerated")
          );
        }
        if (cutOff) sendMessageWithLog(null, t("summaryCutOff"));
      }
    } catch (error) {
      console.error("Failed to generate summary during ingestion:", error);
      recordLog("error", "summary", "Failed to generate summary during ingestion", {
        slug: article.slug,
        provider,
        error: errorMessage(error),
      });
      sendMessageWithLog(null, t("summaryGenerationSkipped"));
    }
  }

  // Write the fetch log at the end with all collected messages
  const fetchLogPath = getFileFetchLog(article.slug);
  const fetchLogContent = logMessages.join('\n');
  await storageClient?.storeFile("text/plain", fetchLogPath, fetchLogContent);

  // Track asset count and total size
  // Files: raw.html, index.html (rendered), fetch.log, article.json, plus image resources
  const baseFileCount = 4; // raw.html, index.html, fetch.log, article.json
  article.assetCount = baseFileCount + savedImageFileCount;
  const articleJson = JSON.stringify(article);
  article.sizeBytes = rawHtml.length + rendered.length + fetchLogContent.length + articleJson.length + savedImageBytes;

  // Save article metadata to RemoteStorage for cross-device sync
  // This is critical: without article.json, other devices cannot sync this article
  // and the directory will appear as "dangling" in diagnostics
  await storageClient?.storeFile(
    "application/json",
    getFilePathMetadata(article.slug),
    JSON.stringify(article)
  );

  return { article, successfulDownloads, totalImages };
}

/**
 * Extract a title from a PDF URL, using the filename without extension
 */
function getTitleFromPdfUrl(url: string): string {
  try {
    const parsedUrl = new URL(url);
    const pathname = parsedUrl.pathname;
    // Get the filename from the path
    const filename = pathname.split("/").pop() || "";
    // Remove .pdf extension if present
    const title = filename.replace(/\.pdf$/i, "");
    // If we got a valid title, return it decoded
    if (title) {
      return decodeURIComponent(title).replace(/[-_]/g, " ");
    }
  } catch (e) {
    // URL parsing failed
  }
  // Fallback to timestamp-based title
  return `pdf ${Date.now()}`;
}

export async function ingestPdf(
  storageClient: BaseClient | null,
  pdfBlob: Blob,
  url: string,
  sendMessage: (percent: number | null, message: string | null) => void,
  options?: Pick<IngestOptions, "fetchLogPrelude">
): Promise<Article> {
  const logMessages: string[] = [...(options?.fetchLogPrelude ?? [])];

  const sendMessageWithLog = (percent: number | null, message: string | null) => {
    if (message) {
      logMessages.push(message);
    }
    sendMessage(percent, message);
  };

  sendMessageWithLog(20, t("processingPdf"));

  const title = getTitleFromPdfUrl(url);
  const slug = stringToSlug(title);

  const article: Article = {
    slug: slug,
    title: title,
    url: url,
    state: "unread",
    publication: null,
    author: null,
    publishedDate: null,
    ingestDate: new Date().toISOString(),
    ingestPlatform: `typescript/web (${version})`,
    ingestSource: "url",
    mimeType: "application/pdf",
    wordCount: null,
    readingWpm: null,
    progress: 0,
  };

  await finalizeSlug(storageClient, article);

  sendMessageWithLog(40, t("savingPdf"));

  // Convert blob to ArrayBuffer for storage
  const arrayBuffer = await pdfBlob.arrayBuffer();

  // Store the PDF binary
  await storageClient?.storeFile(
    "application/pdf",
    getFilePathPdf(article.slug),
    arrayBuffer
  );

  sendMessageWithLog(70, t("savingMetadata"));

  // Write the fetch log
  const fetchLogPath = getFileFetchLog(article.slug);
  const fetchLogContent = logMessages.join('\n');
  await storageClient?.storeFile("text/plain", fetchLogPath, fetchLogContent);

  // Track asset count and total size
  // Files: document.pdf, fetch.log, article.json
  article.assetCount = 3;
  const articleJson = JSON.stringify(article, null, 2);
  article.sizeBytes = arrayBuffer.byteLength + fetchLogContent.length + articleJson.length;

  // Save article metadata
  await storageClient?.storeFile(
    "application/json",
    getFilePathMetadata(article.slug),
    JSON.stringify(article, null, 2)
  );

  sendMessageWithLog(90, t("done"));

  return article;
}

/**
 * Extract a title from an image URL, using the filename without extension
 */
function getTitleFromImageUrl(url: string): string {
  try {
    const parsedUrl = new URL(url);
    const pathname = parsedUrl.pathname;
    const filename = pathname.split("/").pop() || "";
    // Remove extension
    const title = filename.replace(/\.[^/.]+$/, "");
    if (title) {
      return decodeURIComponent(title).replace(/[-_]/g, " ");
    }
  } catch (e) {
    // URL parsing failed
  }
  return t("imageFallback", { timestamp: Date.now() });
}

export async function ingestImage(
  storageClient: BaseClient | null,
  imageBlob: Blob,
  mimeType: string,
  url: string,
  sendMessage: (percent: number | null, message: string | null) => void,
  options?: Pick<IngestOptions, "fetchLogPrelude">
): Promise<Article> {
  const logMessages: string[] = [...(options?.fetchLogPrelude ?? [])];

  const sendMessageWithLog = (percent: number | null, message: string | null) => {
    if (message) {
      logMessages.push(message);
    }
    sendMessage(percent, message);
  };

  sendMessageWithLog(20, t("processingImage"));

  const title = getTitleFromImageUrl(url);
  const slug = stringToSlug(title);
  const extension = mimeToExt[mimeType] || "jpg";

  const article: Article = {
    slug: slug,
    title: title,
    url: url,
    state: "unread",
    publication: null,
    author: null,
    publishedDate: null,
    ingestDate: new Date().toISOString(),
    ingestPlatform: `typescript/web (${version})`,
    ingestSource: "url",
    mimeType: mimeType,
    wordCount: null,
    readingWpm: null,
    progress: 0,
  };

  await finalizeSlug(storageClient, article);

  sendMessageWithLog(40, t("savingImage"));

  // Convert blob to ArrayBuffer for storage
  const arrayBuffer = await imageBlob.arrayBuffer();

  // Store the image binary
  await storageClient?.storeFile(
    mimeType,
    getFilePathImage(article.slug, extension),
    arrayBuffer
  );

  // Also create a thumbnail from the image
  sendMessageWithLog(60, t("creatingThumbnail"));
  let thumbnailBytes = 0;
  let thumbnailFileCount = 0;
  try {
    const { blob: resizedBlob } = await resizeImage(imageBlob, maxDimensionThumb);
    const webpBlob = await convertToWebP(resizedBlob);
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (reader.result) {
          resolve(reader.result as string);
        } else {
          reject(new Error("Failed to read blob as data URL"));
        }
      };
      reader.onerror = reject;
      reader.readAsDataURL(webpBlob);
    });
    await saveResource("thumbnail.webp.data", article.slug, dataUrl, webpBlob.type);
    thumbnailBytes = dataUrl.length;
    thumbnailFileCount = 1;
  } catch (e) {
    console.error("Failed to create thumbnail:", e);
  }

  sendMessageWithLog(80, t("savingMetadata"));

  // Write the fetch log
  const fetchLogPath = getFileFetchLog(article.slug);
  const fetchLogContent = logMessages.join('\n');
  await storageClient?.storeFile("text/plain", fetchLogPath, fetchLogContent);

  // Track asset count and total size
  // Files: image.ext, fetch.log, article.json, plus optionally thumbnail.webp.data
  article.assetCount = 3 + thumbnailFileCount;
  const articleJson = JSON.stringify(article, null, 2);
  article.sizeBytes = arrayBuffer.byteLength + thumbnailBytes + fetchLogContent.length + articleJson.length;

  // Save article metadata
  await storageClient?.storeFile(
    "application/json",
    getFilePathMetadata(article.slug),
    JSON.stringify(article, null, 2)
  );

  sendMessageWithLog(90, t("done"));

  return article;
}

export type IngestUrlOptions = {
  /**
   * Page sources tried before the proxy/direct fetch — the browser extension,
   * when the app detected one. Any failure falls back to the proxy.
   */
  pageSources?: PageSource[];
  /** Image sources tried before the proxy/direct fetch (see IngestOptions). */
  imageSources?: ImageSource[];
  /** Told which source supplied the page (e.g. to count extension saves). */
  onPageDownloaded?: (source: string) => void;
};

export async function ingestUrl(
  storageClient: BaseClient | null,
  url: string,
  sendMessage: (percent: number | null, message: string | null) => void,
  opts?: IngestUrlOptions
) {
  sendMessage(0, t("starting"));

  sendMessage(10, t("fetchingArticle"));

  // Supplied sources (the extension) first; the proxy/direct fetch is the
  // fallback. The winner is named in both logs.
  const proxySource = proxyPageSource();
  const sources = [...(opts?.pageSources ?? []), proxySource];

  // TODO: create error if fetch times out. this happens if you are offline
  let response: Response;
  let downloader: string;
  let downloadChain = "";
  try {
    const download = await downloadPage(url, sources);
    response = download.response;
    downloader = download.source;
    if (download.attempts.length > 1) downloadChain = formatAttempts(download.attempts);
  } catch (chainError) {
    // Callers expect the proxy/direct fetch's own error (FetchError carries
    // the request URL and status), so that is what is logged and rethrown.
    const error = chainError instanceof PageDownloadError ? chainError.cause : chainError;
    const attempts = chainError instanceof PageDownloadError ? chainError.attempts : [];

    // The article never got far enough to have a slug, so the per-article
    // fetch.log cannot capture this — record it in the app log instead.
    const meta: Record<string, unknown> = {
      url,
      downloader: attempts.length > 1 ? formatAttempts(attempts) : proxySource.label,
      error: errorMessage(error),
    };

    if (error instanceof FetchError) {
      // requestUrl is the resolved URL (proxy included). status is only set
      // when the browser exposed it — a CORS-filtered response hides it.
      meta.requestUrl = error.requestUrl;
      if (error.status !== undefined) {
        meta.status = error.status;
      }
    }

    recordLog("error", "ingest", "Failed to download article", meta);
    throw error;
  }

  opts?.onPageDownloaded?.(downloader);
  recordLog("info", "ingest", `Downloaded article via ${downloader}: ${url}`, {
    url,
    downloader: downloadChain || downloader,
  });
  const options: IngestOptions = {
    fetchLogPrelude: [
      `article downloaded via ${downloader}: ${url}${downloadChain ? ` (${downloadChain})` : ""}`,
    ],
    imageSources: opts?.imageSources,
  };

  const contentTypeHeader = response.headers.get("content-type");

  if (!contentTypeHeader) {
    recordLog("error", "ingest", `Failed to determine content type`, { url });
    throw new Error("cant determine content type");
  }

  sendMessage(15, t("scrapingContent"));

  var article: Article | null = null;
  var successfulDownloads = 0;
  var totalImages = 0;

  try {
    const extension = mime.getExtension(contentTypeHeader);
    const mimeType = mime.getType(extension ?? "");

    if (!mimeType || !mimeToExt.hasOwnProperty(mimeType)) {
      throw new Error(`Unsupported content type: ${contentTypeHeader}`);
    }

    if (mimeType === "text/html") {
      const result = await ingestHtml(
        storageClient,
        await response.text(),
        contentTypeHeader,
        url,
        sendMessage,
        undefined,
        options
      );
      article = result.article;
      successfulDownloads = result.successfulDownloads;
      totalImages = result.totalImages;
    } else if (mimeType === "application/pdf") {
      const pdfBlob = await response.blob();
      article = await ingestPdf(storageClient, pdfBlob, url, sendMessage, options);
    } else if (mimeType === "text/plain" || mimeType === "text/markdown") {
      // Handle plain text and markdown files - convert to HTML and ingest
      const textContent = await response.text();
      const htmlContent = convertToHtml(textContent, mimeType);
      const result = await ingestHtml(
        storageClient,
        htmlContent,
        "text/html",
        url,
        sendMessage,
        undefined,
        options
      );
      article = result.article;
      successfulDownloads = result.successfulDownloads;
      totalImages = result.totalImages;
    } else if (mimeType.startsWith("image/")) {
      // Handle image files
      const imageBlob = await response.blob();
      article = await ingestImage(storageClient, imageBlob, mimeType, url, sendMessage, options);
    } else {
      throw new Error(`No handler for content type ${contentTypeHeader}`);
    }

    article.ingestSource = "url";
    article.mimeType = mimeType;
  } catch (error) {
    console.error(error);
    recordLog("error", "ingest", `Failed to process article`, {
      url,
      error: errorMessage(error),
    });
    // Preserve the original error so the UI can show an actionable message
    // (unsupported content type vs. proxy down vs. parse failure, etc.)
    throw error instanceof Error ? error : new Error(String(error));
  }

  // Save article metadata with updated ingestSource="url" (overwrites the one saved by ingestHtml)
  await storageClient?.storeFile(
    "application/json",
    getFilePathMetadata(article.slug),
    JSON.stringify(article, null, 2)
  );

  const imageMessage =
    totalImages > 0
      ? `. ${t("imagesDownloadedForOfflineUse", {
          downloaded: successfulDownloads,
          total: totalImages,
        })}`
      : "";

  sendMessage(
    100,
    `Finished saving: ${article.title.substring(0, 65)}${article.title.length > 65 ? "..." : ""}${imageMessage}`
  );

  return article;
}

// export async function ingestCurrentPage(
//   storageClient: BaseClient | null,
//   html: string,
//   contentType: string,
//   url: string | null,
//   sendMessage: (percent: number | null, message: string | null) => void
// ) {
//   sendMessage(0, "start");

//   // const response = await fetch(`${corsProxy}${url}`);

//   const contentTypeHeader = "text/html"; //response.headers.get("content-type")

//   if (!contentTypeHeader) {
//     throw new Error("cant determine content type");
//   }

//   // sendMessage(10, "scraping article");

//   var article: Article | null = null;

//   console.log(`contentTypeHeader = ${contentTypeHeader}`);

//   try {
//     const extension = mime.getExtension(contentTypeHeader);
//     const mimeType = mime.getType(extension ?? "");

//     // const mimeType = new MIMEType(contentTypeHeader);

//     if (!mimeType || !mimeToExt.hasOwnProperty(mimeType)) {
//       throw new Error(`Unsupported content type: ${contentTypeHeader}`);
//     }

//     if (mimeType === "text/html") {
//       article = await ingestHtml2(storageClient, html, contentTypeHeader, url, sendMessage);

//       // } else if (mimeType.subtype === 'pdf') {

//       //   let [tempLocalPath, checksum] = await storeBinary(mimeType, getReadableStream(response))

//       //   article = await articleFromPdf(checksum, url)

//       //   finalizeFileLocation(tempLocalPath, article)

//       //   // TODO: thumbnail

//       // } else if (mimeType.type === 'image') {

//       //   let [tempLocalPath, checksum] = await storeBinary(mimeType, getReadableStream(response))

//       //   article = articleFromImage(mimeType, checksum, url)

//       //   finalizeFileLocation(tempLocalPath, article)

//       //   createThumbnail([getFilePath(article)], getSaveDirPath(article.slug))
//     } else {
//       throw new Error(`No handler for content type ${contentTypeHeader}`);
//     }

//     article.ingestSource = "url";
//     article.mimeType = mimeType;
//   } catch (error) {
//     console.error(error);
//     throw new Error("error during ingestion");
//   }

//   storageClient?.storeFile(
//     "application/json",
//     getFilePathMetadata(article.slug),
//     JSON.stringify(article, null, 2)
//   );

//   // TODO: dbManager.upsertArticle(article);

//   // if (existingArticleIndex != -1) {
//   //   db.data.articles[existingArticleIndex] = article;
//   // } else {
//   //   // keep the most recent at the top since its easier to read that way
//   //   db.data.articles.unshift(article);
//   // }

//   // await db.write();

//   // TODO: await createLocalHtmlList(dbManager);

//   sendMessage(100, `Finished saving: ${article.title.length > 200 ? article.title.substring(0, 200) + '...' : article.title}`);

//   return article;
// }

// function ingestPlainText(text: string, url: string|null): Article {

//   const title = `txt ${Date.now() + 0}`
//   const slug = stringToSlug(title)

//   const article: Article = {
//     slug: slug,
//     title: title,
//     url: url,
//     state: "unread",
//     publication: null,
//     author: null,
//     publishedDate: null,
//     ingestDate: new Date().toISOString(),
//     ingestPlatform: `typescript/web (${version})`,
//     ingestSource: "????",
//     mimeType: "text/plain",
//     defaultReadTimeMinutes: 1,  // TODO: set this correctly
//     progress: 0,
//   };

//   const content = `<pre>${text}</pre>`

//   // let [article, content] = readabilityToArticle(html, url)

//   const saveDir = "saves/" + article.slug;

//   const rendered = ArticleTemplate({
//     title: article.title,
//     byline: article.author || 'unknown author',
//     published: generateInfoForArticle(article),
//     readTime: `${article.defaultReadTimeMinutes} minute read`,
//     content: content,
//     // metadata: JSON.stringify({ ingestPlatform: version }, null, 2)
//     // namespace: rootPath,

//   })

//   // const rendered = renderTemplate("article", {
//   //   title: article.title,
//   //   byline: article.author,
//   //   published: generateInfoForArticle(article),
//   //   readTime: `${article.defaultReadTimeMinutes} minute read`,
//   //   content: content,
//   //   metadata: JSON.stringify({ ingestPlatform: version }, null, 2)
//   //   // namespace: rootPath,
//   // });

//   if (!fs.existsSync(saveDir)) {
//     fs.mkdirSync(saveDir, { recursive: true });
//   }

//   fs.writeFileSync(saveDir + "/index.html", rendered);

//   return article
// }
