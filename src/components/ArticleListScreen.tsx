import React, { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { getCorsProxyValue } from "~/utils/net/corsProxy";
import {
  Box,
  List,
  ListItem,
  ListItemText,
  ListItemAvatar,
  IconButton,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  Typography,
  Menu,
  MenuItem,
  ListItemIcon,
  Tooltip,
  LinearProgress,
  CircularProgress,
  ToggleButtonGroup,
  ToggleButton,
  Container,
  Paper,
} from "@mui/material";
import {
  AddCircle as AddIcon,
  MoreVert as MoreVertIcon,
  Archive as ArchiveIcon,
  Unarchive as UnarchiveIcon,
  Share as ShareIcon,
  Delete as DeleteIcon,
  Settings as SettingsIcon,
  Article as ArticleIcon,
  Archive as ArchiveIcon2,
  ArrowForward,
  Star as StarIcon,
  StarBorder as StarBorderIcon,
  Search as SearchIcon,
  Close as CloseIcon,
} from "@mui/icons-material";
import { db } from "~/utils/db";
import { SAVE_DONE_LINGER_MS } from "~/utils/ui/saveFeedback";
import type { IngestOptions } from "../../lib/src/ingestion";

// Ingestion (Readability, image processing, markdown/PDF handling) is only
// needed once the user saves something, so it stays out of the startup bundle.
const loadIngestion = () => import("../../lib/src/ingestion");
import {
  createExtensionImageSource,
  detectExtension,
  extensionFetchSources,
  extensionFromMessageEvent,
  externalCaptureSource,
  type ExtensionInfo,
} from "~/utils/extension/extensionBridge";
import { trackCapture, trackCaptureFailed } from "~/utils/telemetry";
import {
  removeArticle,
  patchArticleMetadata,
  loadThumbnail,
  proxyHealth,
} from "~/utils/article/tools";
import { proxyProblemSummary } from "~/utils/net/proxyHealth";
import { useRemoteStorage } from "./RemoteStorageProvider";
import { useSyncStatus } from "./SyncStatusProvider";
import { useLiveQuery } from "dexie-react-hooks";
import { libraryStats } from "~/utils/article/libraryStats";
import { Article } from "../../lib/src/models";
import { useSnackbar } from "notistack";
import { isDebugMode } from "~/config/environment";
import { generateInfoForCard, formatReadTime, mimeToExt } from "../../lib/src/lib";
import { useReadingWpm, bootstrapReadingSpeedIfUnseeded } from "../utils/readingSpeed";
import { getAfterExternalSaveFromCookie } from "~/utils/cookies";
import { AFTER_EXTERNAL_SAVE_ACTIONS, AfterExternalSaveAction } from "~/utils/cookies";
import { shouldShowWelcome } from "../config/environment";
import { useSyncProgress } from "~/hooks/useSyncProgress";
import { useFailureReport } from "~/hooks/useFailureReport";
import { errorMessage } from "~/utils/logging";
import { normalizeUrl } from "~/utils/net/url";
import { shareArticle } from "~/utils/share";
import FailureReportDialog from "./FailureReportDialog";
import { useTranslation } from "react-i18next";
import ProxyHealthBanner from "./ProxyHealthBanner";
import {
  classifyDelivery,
  deliveryPrompt,
  type DeliveryOutcome,
  type DeliveryPrompt,
} from "~/utils/net/delivery";

import { keyframes } from "@mui/material/styles";

const pulse = keyframes`
  0% { transform: translateX(0) scale(1); opacity: 1; }
  50% { transform: translateX(10px) scale(1.2); opacity: 0.7; }
  100% { transform: translateX(0) scale(1); opacity: 1; }
`;

// Payload delivered by a site-specific bookmarklet via postMessage({action:"savr-raw", ...}).
type RawIngestPayload = {
  content: string;
  contentType?: "auto" | "text/html" | "text/markdown" | "text/plain";
  title: string;
  author?: string | null;
  url?: string | null;
};

/**
 * A page delivered by another site, held until the user confirms the save
 * (#150). The extension's deliveries never need this.
 */
type AskedDelivery = DeliveryPrompt & (
  | { kind: "html"; html: string; url: string }
  | { kind: "raw"; payload: RawIngestPayload }
);

function htmlTitle(html: string): string {
  return new DOMParser().parseFromString(html, "text/html").title;
}

/** Drop the delivery query params so a reload doesn't wait for a page again. */
function clearDeliveryParams(): void {
  const params = new URLSearchParams(window.location.search);
  params.delete("bookmarklet");
  params.delete("rawIngest");
  const search = params.toString();
  window.history.replaceState({}, "", search ? `?${search}` : window.location.pathname);
}

/**
 * Announce that this page is ready to receive an externally delivered payload
 * (bookmarklet or browser extension). Sent to the opener — bookmarklets open a
 * window and listen there — and to this window itself, because the browser
 * extension opens the tab through the tabs API, so there is no opener and its
 * injected bridge only hears messages on the page's own window.
 */
function announceSavrReady(): void {
  window.opener?.postMessage({ action: "savr-ready" }, "*");
  window.postMessage({ action: "savr-ready" }, window.location.origin);
}

/**
 * An extension-initiated save downloads its images through the extension
 * first (CORS-exempt, no proxy request); any image it cannot supply falls back
 * to the proxy. Bookmarklet and URL saves are unchanged.
 */
function extensionIngestOptions(extension: ExtensionInfo | null): IngestOptions | undefined {
  return extension ? { imageSources: [createExtensionImageSource(extension)] } : undefined;
}

const sampleArticleUrls = [
  "https://www.apalrd.net/posts/2023/network_ipv6/",
  "https://getpocket.com/explore/item/is-matter-conscious",
  "https://medium.com/androiddevelopers/jetnews-for-every-screen-4d8e7927752",
  "https://theconversation.com/records-of-pompeiis-survivors-have-been-found-and-archaeologists-are-starting-to-understand-how-they-rebuilt-their-lives-230641",
  "https://en.m.wikipedia.org/wiki/Dune:_Part_Two",
  "https://lifehacker.com/home/how-to-make-more-kitchen-counter-space",
  "http://leejo.github.io/2024/09/01/off_by_one/",
  "https://www.troyhunt.com/inside-the-3-billion-people-national-public-data-breach/",
  "https://medium.com/airbnb-engineering/rethinking-text-resizing-on-web-1047b12d2881",
  "https://leejo.github.io/2024/09/29/holding_out_for_the_heros_to_fuck_off/",
  "https://www.cbc.ca/news/canada/nova-scotia/1985-toyota-tercel-high-mileage-1.7597168",
  "https://www.princexml.com/samples/usenix/example.pdf",
  "https://cdn.jsdelivr.net/gh/jonocodes/stashcast@main/DEPLOYMENT.md",
  "https://cdn.jsdelivr.net/gh/jonocodes/stashcast@main/docs/header-transparent.png",
];

/** Rows rendered in the first paint; the rest follow in a transition. */
const INITIAL_ROWS = 30;

/** The article fields a list row shows or acts on; a row re-renders only when one changes. */
const ROW_FIELDS = [
  "slug",
  "title",
  "url",
  "state",
  "author",
  "publishedDate",
  "mimeType",
  "wordCount",
  "progress",
  "favorite",
] as const satisfies readonly (keyof Article)[];

function sameRow(
  prev: { article: Article; readingWpm: number },
  next: { article: Article; readingWpm: number }
): boolean {
  return (
    prev.readingWpm === next.readingWpm &&
    ROW_FIELDS.every((field) => prev.article[field] === next.article[field])
  );
}

/**
 * True once `ref`'s element has come within `margin` of the viewport (and from
 * then on). Rows use it to put off their storage reads until they're needed.
 */
function useNearViewport(ref: React.RefObject<Element | null>, margin = "800px"): boolean {
  // Without IntersectionObserver (old browsers, jsdom), load everything up front.
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = ref.current;
    if (near || !element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: margin }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, margin, near]);
  return near;
}

/** The file holding an article's readable content, by type. */
function contentFileName(article: Article): string {
  if (article.mimeType === "application/pdf") return "document.pdf";
  if (article.mimeType?.startsWith("image/")) {
    return `image.${mimeToExt[article.mimeType] || "jpg"}`;
  }
  return "index.html";
}

const ArticleItem = React.memo(function ArticleItem({
  article,
  readingWpm,
}: {
  article: Article;
  readingWpm: number;
}) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  // The menu is mounted on first open and kept, so a long list doesn't pay for
  // a closed Menu per row.
  const [menuMounted, setMenuMounted] = useState(false);
  const [thumbnailSrc, setThumbnailSrc] = useState<string>("/static/article_bw.webp");
  const [contentExists, setContentExists] = useState<boolean>(true);
  const rowRef = useRef<HTMLLIElement>(null);
  const nearViewport = useNearViewport(rowRef);

  const storage = useRemoteStorage();

  const { enqueueSnackbar } = useSnackbar();

  useEffect(() => {
    const loadThumbnailData = async () => {
      try {
        const thumbnailData = await loadThumbnail(article.slug);
        setThumbnailSrc(thumbnailData);
      } catch (error) {
        console.warn(`Failed to load thumbnail for ${article.slug}:`, error);
        // Keep the fallback image
      }
    };

    if (!nearViewport) return;
    loadThumbnailData();
  }, [article.slug, nearViewport]);

  useEffect(() => {
    if (!nearViewport || !storage.client) return;
    const client = storage.client;
    let cancelled = false;
    // The article folder's cached listing says whether the content file is
    // there, without reading the file itself (an HTML body with inlined
    // images, or a whole PDF). maxAge: false = local cache only, which
    // includes writes not yet uploaded; no network request per row.
    (async () => {
      try {
        const listing = (await client.getListing(`saves/${article.slug}/`, false)) as Record<
          string,
          unknown
        > | null;
        if (!cancelled) setContentExists(!!listing && contentFileName(article) in listing);
      } catch (error) {
        console.warn(`Failed to check content for ${article.slug}:`, error);
        if (!cancelled) setContentExists(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- article is read only for its slug and mimeType
  }, [article.slug, article.mimeType, storage.client, nearViewport]);

  const openMenu = (event: React.MouseEvent<HTMLElement>) => {
    event.stopPropagation(); // Prevent the ListItem click from firing
    setMenuMounted(true);
    setAnchorEl(event.currentTarget);
  };

  const closeMenu = (event?: object) => {
    (event as MouseEvent | undefined)?.stopPropagation?.();
    setAnchorEl(null);
  };

  const handleShare = async (event: React.MouseEvent) => {
    event.stopPropagation();
    closeMenu(event);
    if (!article.url) return;

    const outcome = await shareArticle(article.url, article.title);
    if (outcome === "copied") {
      enqueueSnackbar(t("list.urlCopied"));
    } else if (outcome === "failed") {
      enqueueSnackbar(t("list.shareFailed"), { variant: "error" });
    }
  };

  const handleArchive = async (event: React.MouseEvent) => {
    event.stopPropagation();
    try {
      await patchArticleMetadata(storage.client!, article.slug, { state: "archived" });
      enqueueSnackbar(t("list.articleArchived"));
    } catch (e) {
      console.error(e);
      enqueueSnackbar(t("list.archiveFailed"), { variant: "error" });
    }
    closeMenu();
  };

  const handleUnarchive = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!article) throw new Error("Article is undefined");

    try {
      await patchArticleMetadata(storage.client!, article.slug, { state: "unread" });
      enqueueSnackbar(t("list.articleUnarchived"));
    } catch (e) {
      console.error(e);
      enqueueSnackbar(t("list.unarchiveFailed"), { variant: "error" });
    }
    closeMenu();
  };

  const handleToggleFavorite = async (event: React.MouseEvent) => {
    event.stopPropagation();
    try {
      await patchArticleMetadata(storage.client!, article.slug, { favorite: !article.favorite });
      enqueueSnackbar(article.favorite ? t("list.removedFromFavorites") : t("list.addedToFavorites"));
    } catch (e) {
      console.error(e);
      enqueueSnackbar(t("list.favoriteFailed"), { variant: "error" });
    }
    closeMenu();
  };

  const handleDelete = async (event: React.MouseEvent) => {
    event.stopPropagation();
    try {
      await removeArticle(article.slug);
      enqueueSnackbar(t("list.articleDeleted"));
    } catch (e) {
      console.error(e);
      enqueueSnackbar(t("list.deleteFailed"), { variant: "error" });
    }
    closeMenu();
  };

  return (
    <ListItem
      ref={rowRef}
      sx={{
        // borderBottom: "1px solid",
        // borderColor: "divider",
        "&:hover": {
          backgroundColor: "action.hover",
        },
        paddingLeft: 1,
        paddingRight: 1,
        marginBottom: 0.5,
        alignItems: "flex-start",
        // Skip style/layout/paint for rows far off screen (a row is ~116px).
        contentVisibility: "auto",
        containIntrinsicSize: "auto 116px",
      }}
      onClick={() => navigate({ to: "/article/$slug", params: { slug: article.slug } })}
    >
      <ListItemAvatar sx={{ position: "relative" }}>
        <img
          src={thumbnailSrc}
          alt={t("list.articleAlt")}
          style={{ width: 100, height: 100, objectFit: "cover" }}
        />
        {article.favorite && (
          <StarIcon
            sx={{
              position: "absolute",
              top: 4,
              right: 4,
              fontSize: 16,
              color: "warning.main",
              pointerEvents: "none",
            }}
          />
        )}
      </ListItemAvatar>
      <ListItemText
        sx={{
          marginLeft: 2,
        }}
        primary={
          <Typography variant="body1" sx={{ fontWeight: "bold", fontSize: "1rem" }}>
            {article.title}
          </Typography>
        }
        secondary={
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            {contentExists
              ? article.mimeType === "application/pdf"
                ? t("list.pdfDocument")
                : article.mimeType?.startsWith("image/")
                  ? t("list.imageLabel")
                  : generateInfoForCard(article, readingWpm)
              : t("list.contentMissing")}
          </Typography>
        }
      />
      <IconButton onClick={openMenu} data-testid="article-menu-button">
        <MoreVertIcon />
      </IconButton>
      {menuMounted && (
      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={closeMenu}
        data-testid="article-menu"
      >
        {article.state === "archived" ? (
          <MenuItem onClick={handleUnarchive} data-testid="article-menu-unarchive">
            <ListItemIcon>
              <UnarchiveIcon fontSize="small" />
            </ListItemIcon>
            {t("list.unarchiveAction")}
          </MenuItem>
        ) : (
          <MenuItem onClick={handleArchive} data-testid="article-menu-archive">
            <ListItemIcon>
              <ArchiveIcon fontSize="small" />
            </ListItemIcon>
            {t("list.archiveAction")}
          </MenuItem>
        )}
        <MenuItem onClick={handleToggleFavorite} data-testid="article-menu-favorite">
          <ListItemIcon>
            {article.favorite ? (
              <StarIcon fontSize="small" />
            ) : (
              <StarBorderIcon fontSize="small" />
            )}
          </ListItemIcon>
          {article.favorite ? t("list.unmarkFavorite") : t("list.markFavorite")}
        </MenuItem>
        <MenuItem onClick={handleShare} data-testid="article-menu-share">
          <ListItemIcon>
            <ShareIcon fontSize="small" />
          </ListItemIcon>
          {t("list.shareAction")}
        </MenuItem>
        <MenuItem onClick={handleDelete} data-testid="article-menu-delete">
          <ListItemIcon>
            <DeleteIcon fontSize="small" />
          </ListItemIcon>
          {t("list.deleteAction")}
        </MenuItem>
      </Menu>
      )}
    </ListItem>
  );
}, sameRow);

/**
 * Sync progress, in its own component: progress ticks (one per article while
 * syncing) re-render this banner, not the whole list screen.
 */
function SyncProgressBanner() {
  const { t } = useTranslation();
  const syncProgress = useSyncProgress();
  if (!syncProgress.isSyncing) return null;
  return (
    <Paper
      elevation={2}
      sx={{
        p: 1.5,
        display: "flex",
        flexDirection: "column",
        gap: 1,
        backgroundColor: "info.light",
        color: "info.contrastText",
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <CircularProgress size={20} sx={{ color: "info.contrastText" }} />
        <Typography variant="body2">
          {syncProgress.totalArticles === 0 ? (
            // During RemoteStorage sync phase (downloading to cache)
            syncProgress.phase === "initial" ? (
              t("list.preparingToSync")
            ) : (
              t("list.syncing")
            )
          ) : (
            // During article processing phase (we know the count)
            syncProgress.phase === "initial" ? (
              t("list.initialSyncProgress", {
                processed: syncProgress.processedArticles,
                total: syncProgress.totalArticles,
              })
            ) : (
              t("list.syncingProgress", {
                processed: syncProgress.processedArticles,
                total: syncProgress.totalArticles,
              })
            )
          )}
        </Typography>
      </Box>
      <LinearProgress
        variant={syncProgress.totalArticles > 0 ? "determinate" : "indeterminate"}
        value={
          syncProgress.totalArticles > 0
            ? (syncProgress.processedArticles / syncProgress.totalArticles) * 100
            : undefined
        }
        sx={{
          backgroundColor: "rgba(255, 255, 255, 0.3)",
          "& .MuiLinearProgress-bar": {
            backgroundColor: "info.contrastText",
          },
        }}
      />
    </Paper>
  );
}

export default function ArticleListScreen() {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const [dialogVisible, setDialogVisible] = useState(false);
  const urlFieldRef = useRef<HTMLInputElement>(null);
  // The browser extension, when its app bridge is in this tab: a URL save then
  // downloads the page and images through it first, so it works with no proxy.
  // Probed when the dialog opens so the answer is ready by the time Save is hit.
  const [extension, setExtension] = useState<ExtensionInfo | null>(null);
  useEffect(() => {
    if (!dialogVisible) return;
    let cancelled = false;
    void detectExtension().then((info) => {
      if (!cancelled) setExtension(info);
    });
    return () => {
      cancelled = true;
    };
  }, [dialogVisible]);
  // Bookmarklet messages that arrive before the RS client is ready are queued here
  // and processed once client becomes non-null (see bookmarklet useEffect below).
  const pendingBookmarkletMsg = useRef<{
    html: string;
    url: string;
    extension: ExtensionInfo | null;
  } | null>(null);
  // Same idea for raw-ingest payloads (savr-raw) from a site-specific bookmarklet.
  const pendingRawMsg = useRef<{ payload: RawIngestPayload; extension: ExtensionInfo | null } | null>(
    null
  );
  // A delivery from another site waits here until the user answers the save
  // prompt. A tab offers at most one: once asked, further messages are ignored.
  const [url, setUrl] = useState<string>("");
  const [askedDelivery, setAskedDelivery] = useState<AskedDelivery | null>(null);
  const deliveryOffered = useRef(false);
  // Bumped on "Save" so the delivery effects re-run and drain the queued payload.
  const [confirmCount, setConfirmCount] = useState(0);

  // Focus Cancel, not Save, when the prompt appears: a page can open this tab
  // from a key press and ask the user to keep holding Enter. autoFocus covers
  // a dialog that opens with the prompt; when the dialog is already open its
  // focus trap keeps focus on the dialog itself, so focus Cancel here too.
  const declineButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (askedDelivery) declineButtonRef.current?.focus();
  }, [askedDelivery]);

  // The page whose delivery was offered, told once how its save ended.
  const deliveryReplyTo = useRef<{ window: Window; origin: string } | null>(null);
  const tellDeliverer = useCallback((outcome: DeliveryOutcome) => {
    const to = deliveryReplyTo.current;
    if (!to) return;
    deliveryReplyTo.current = null;
    try {
      to.window.postMessage({ action: outcome }, to.origin);
    } catch (error) {
      console.warn("Could not tell the delivering page the outcome:", error);
    }
  }, []);

  // Put a delivery from another site to the user. The dialog is reopened in
  // case they dismissed it while waiting, so the prompt never sits hidden
  // until they next press "+".
  const offerDelivery = useCallback((delivery: AskedDelivery, shownUrl: string, from: MessageEvent) => {
    deliveryOffered.current = true;
    deliveryReplyTo.current = from.source ? { window: from.source as Window, origin: from.origin } : null;
    setUrl(shownUrl);
    setAskedDelivery(delivery);
    setDialogVisible(true);
  }, []);

  // One live query for the whole list. The per-state counts and reading-time
  // sums are derived from it below, rather than re-queried: each Dexie write
  // (one per article during a sync) re-runs every live query.
  const articles = useLiveQuery(() => db.articles.orderBy("ingestDate").reverse().toArray());

  const stats = React.useMemo(() => (articles ? libraryStats(articles) : undefined), [articles]);
  const unreadCount = stats?.unreadCount;
  const archivedCount = stats?.archivedCount;
  const unreadWordCountSum = stats?.unreadWordCountSum;
  const archivedWordCountSum = stats?.archivedWordCountSum;

  // Learned reading speed (re-renders when updated after a reading session).
  const readingWpm = useReadingWpm();

  // On a fresh device the local estimate has no samples; seed it from the
  // reading speeds measured on other devices (synced via article metadata).
  // Safe to re-run as articles arrive from sync: it no-ops once this device has
  // any estimate of its own, so it never clobbers locally-learned data.
  useEffect(() => {
    if (!articles) return;
    bootstrapReadingSpeedIfUnseeded(articles.map((a) => a.readingWpm));
  }, [articles]);


  const [filter, setFilter] = useState<"unread" | "archived">("unread");
  const [query, setQuery] = useState<string>("");
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const searchFieldRef = useRef<HTMLInputElement>(null);
  const [ingestPercent, setIngestPercent] = useState<number>(0);
  const [ingestStatus, setIngestStatus] = useState<string | null>(null);

  const { client, remoteStorage } = useRemoteStorage();
  const { enqueueSnackbar } = useSnackbar();
  useSyncStatus();
  const { pendingFailureReport, reportFailure, dismissFailureReport } = useFailureReport();

  // Track if we've shown the initial load message
  const hasShownInitialLoad = useRef(false);

  // Add visual debugging for article count
  useEffect(() => {
    if (articles && !hasShownInitialLoad.current) {
      console.log(`Articles loaded: ${articles.length} total articles`);
      // enqueueSnackbar(`Loaded ${articles.length} articles`, {
      //   variant: "info",
      //   autoHideDuration: 2000,
      // });
      hasShownInitialLoad.current = true;
    }
  }, [articles]);

  // Redirect to home page with welcome URL if no articles exist
  useEffect(() => {
    if (articles && articles.length === 0 && shouldShowWelcome()) {
      navigate({
        to: "/",
        search: {
          saveUrl: "https://github.com/jonocodes/savr/wiki/Welcome-to-Savr",
          autoSubmit: "false",
        },
      });
    }
  }, [articles, navigate]);

  // Helper function to wait for RemoteStorage sync to complete before closing
  const waitForSyncThenClose = useCallback(async () => {
    if (!remoteStorage || !remoteStorage.remote?.connected) {
      // No RemoteStorage connection, just close immediately
      console.log("No RemoteStorage connection, closing window immediately");
      window.close();
      return;
    }

    console.log("Waiting for RemoteStorage sync to complete before closing...");
    setIngestStatus(t("list.syncingToServer"));

    await new Promise<void>((resolve) => {
      let resolved = false;

      // Timeout after 15 seconds
      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          remoteStorage.removeEventListener("sync-done", onSyncDone);
          console.log("Sync timeout after 15 seconds, closing anyway");
          resolve();
        }
      }, 15000);

      const onSyncDone = () => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          remoteStorage.removeEventListener("sync-done", onSyncDone);
          console.log("Sync completed, closing window");
          // Small buffer to ensure server has processed
          setTimeout(resolve, 500);
        }
      };

      remoteStorage.on("sync-done", onSyncDone);

      // Trigger sync
      try {
        remoteStorage.sync.sync();
      } catch (err) {
        console.warn("Error triggering sync:", err);
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          resolve();
        }
      }
    });

    setIngestStatus(null);
    window.close();
  }, [remoteStorage, t]);

  useEffect(() => {
    const bookmarklet = new URLSearchParams(window.location.search).get("bookmarklet");

    if (!bookmarklet) {
      return;
    }

    // Once a delivery is offered the dialog belongs to it; a re-run (the client
    // arriving, or the user confirming) must not reset what it shows.
    if (!deliveryOffered.current) {
      setUrl(decodeURIComponent(bookmarklet));
      setDialogVisible(true);
      setIngestStatus(t("list.waitingForPageLoad"));
      setIngestPercent(0);
    }

    // Ingest a bookmarklet HTML payload. Extracted so it can be called both from the
    // message handler (normal path) and from the pending-queue drain (when client was
    // null the first time the message arrived).
    const processMessage = async (html: string, msgUrl: string, extension: ExtensionInfo | null) => {
      setIngestStatus(t("list.ingesting"));
      setIngestPercent(10);
      const { article } = await (await loadIngestion()).ingestHtml(
        client,
        html,
        "text/html",
        msgUrl,
        (percent: number | null, message: string | null) => {
          if (percent !== null) {
            setIngestStatus(message);
            setIngestPercent(percent);
          }
        },
        undefined,
        extensionIngestOptions(extension),
      );

      await db.articles.put(article);
      tellDeliverer("savr-saved");
      trackCapture(externalCaptureSource("html", extension));
      setIngestStatus(t("list.syncingToRemoteStorage"));
      try {
        await remoteStorage?.startSync();
      } catch (error) {
        console.warn("Sync after bookmarklet save failed:", error);
      }

      setTimeout(async () => {
        setDialogVisible(false);
        setIngestPercent(100);
        setUrl("");

        // Remove bookmarklet query param so the save doesn't re-trigger on reload
        const currentUrlParams = new URLSearchParams(window.location.search);
        currentUrlParams.delete("bookmarklet");
        const newSearch = currentUrlParams.toString();
        const newUrl = newSearch ? `?${newSearch}` : window.location.pathname;
        window.history.replaceState({}, "", newUrl);

        const afterExternalSave = getAfterExternalSaveFromCookie();
        if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.CLOSE_TAB) {
          await waitForSyncThenClose();
        } else if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.SHOW_ARTICLE) {
          setIngestStatus(null);
          navigate({ to: `/article/${article.slug}` });
        } else {
          setIngestStatus(null);
        }
      }, SAVE_DONE_LINGER_MS);
    };

    // If a message arrived while client was still null (previous effect run), process it now.
    if (client && pendingBookmarkletMsg.current) {
      const { html, url: msgUrl, extension } = pendingBookmarkletMsg.current;
      pendingBookmarkletMsg.current = null;
      processMessage(html, msgUrl, extension);
      return;
    }
    // Asked already: a confirmed payload is drained above once the client exists.
    if (deliveryOffered.current) return;

    let ingesting = false;

    // Bookmarklets post blindly while the extension's injected bridge waits for
    // an explicit readiness signal before delivering `savr-html`.
    const readyPing = window.setInterval(announceSavrReady, 250);
    announceSavrReady();

    const handler = async (event: MessageEvent) => {
      if (event.data?.action === "savr-html") {
        // A page may only save its own URL, and only once the user agrees;
        // sandboxed and file:// senders are refused (GHSA-cwwx-38cm-37px, #150).
        const trust = classifyDelivery(event);
        if (trust === "rejected") return;
        if (ingesting || deliveryOffered.current) return;
        window.clearInterval(readyPing);

        if (trust === "ask") {
          const html: string = event.data.html ?? "";
          const url: string = event.data.url;
          offerDelivery(
            { kind: "html", html, url, ...deliveryPrompt(event.origin, htmlTitle(html), url) },
            url,
            event
          );
          return;
        }

        if (!client) {
          // RS client not ready yet — queue the payload and bail. The effect will
          // re-run once client is non-null (it's in the dependency array) and the
          // pending-queue check above will pick it up.
          pendingBookmarkletMsg.current = {
            html: event.data.html,
            url: event.data.url,
            extension: extensionFromMessageEvent(event),
          };
          return;
        }

        ingesting = true;
        try {
          await processMessage(event.data.html, event.data.url, extensionFromMessageEvent(event));
        } catch (error) {
          console.error("Bookmarklet ingestion error:", error);
        } finally {
          ingesting = false;
        }
      }
    };
    window.addEventListener("message", handler);
    return () => {
      window.clearInterval(readyPing);
      window.removeEventListener("message", handler);
    };
  }, [client, remoteStorage, waitForSyncThenClose, t, navigate, confirmCount, offerDelivery, tellDeliverer]);

  // Raw-ingest flow (savr-raw). A site-specific bookmarklet does its own extraction
  // (e.g. scraping a YouTube transcript that Savr cannot fetch or that Readability
  // would reject) and posts the finished content + metadata here. We store it
  // verbatim via ingestRaw — Readability is never run.
  //
  // Triggered by opening the app with ?rawIngest=1. Because the bookmarklet can't
  // know when the app is mounted, the app pings the opener with "savr-ready" on an
  // interval until the payload arrives; the bookmarklet replies once.
  useEffect(() => {
    const rawIngest = new URLSearchParams(window.location.search).get("rawIngest");
    if (!rawIngest) {
      return;
    }

    if (!deliveryOffered.current) {
      setDialogVisible(true);
      setIngestStatus(t("list.waitingForContent"));
      setIngestPercent(0);
    }

    const processRawMessage = async (payload: RawIngestPayload, extension: ExtensionInfo | null) => {
      setUrl(payload.title || payload.url || t("list.rawContent"));
      setIngestStatus(t("list.ingesting"));
      setIngestPercent(10);

      const { article } = await (await loadIngestion()).ingestRaw(
        client,
        {
          content: payload.content,
          contentType: payload.contentType ?? "auto",
          title: payload.title,
          author: payload.author ?? null,
          url: payload.url ?? null,
        },
        (percent: number | null, message: string | null) => {
          if (percent !== null) {
            setIngestStatus(message);
            setIngestPercent(percent);
          }
        },
        extensionIngestOptions(extension),
      );

      await db.articles.put(article);
      tellDeliverer("savr-saved");
      trackCapture(externalCaptureSource("raw", extension));
      setIngestStatus(t("list.syncingToRemoteStorage"));
      try {
        await remoteStorage?.startSync();
      } catch (error) {
        console.warn("Sync after raw save failed:", error);
      }

      setTimeout(async () => {
        setDialogVisible(false);
        setIngestPercent(100);
        setUrl("");

        const afterExternalSave = getAfterExternalSaveFromCookie();
        if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.CLOSE_TAB) {
          await waitForSyncThenClose();
        } else if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.SHOW_ARTICLE) {
          setIngestStatus(null);
          navigate({ to: `/article/${article.slug}` });
        } else {
          setIngestStatus(null);
        }
      }, SAVE_DONE_LINGER_MS);
    };

    // If a payload arrived while client was still null, process it now.
    if (client && pendingRawMsg.current) {
      const { payload, extension } = pendingRawMsg.current;
      pendingRawMsg.current = null;
      processRawMessage(payload, extension);
      return;
    }
    if (deliveryOffered.current) return;

    let ingesting = false;

    // The bookmarklet (on YouTube) waits for readiness on its opener; the
    // extension's bridge waits on this window (see announceSavrReady).
    const readyPing = window.setInterval(announceSavrReady, 250);
    announceSavrReady();

    const handler = async (event: MessageEvent) => {
      if (event.data?.action !== "savr-raw") return;
      const trust = classifyDelivery(event);
      if (trust === "rejected") return;
      if (ingesting || deliveryOffered.current) return;

      const payload: RawIngestPayload = {
        content: event.data.content ?? "",
        contentType: event.data.contentType,
        title: event.data.title ?? "",
        author: event.data.author ?? null,
        url: event.data.url ?? null,
      };

      if (!payload.content.trim()) return;

      window.clearInterval(readyPing);

      if (trust === "ask") {
        const prompt = deliveryPrompt(event.origin, payload.title, payload.url ?? "");
        offerDelivery({ kind: "raw", payload, ...prompt }, prompt.title, event);
        return;
      }

      if (!client) {
        // RS client not ready yet — queue and bail; the effect re-runs when
        // client becomes non-null and the pending check above picks it up.
        pendingRawMsg.current = { payload, extension: extensionFromMessageEvent(event) };
        return;
      }

      ingesting = true;
      try {
        await processRawMessage(payload, extensionFromMessageEvent(event));
      } catch (error) {
        console.error("Raw ingestion error:", error);
      } finally {
        ingesting = false;
      }
    };

    window.addEventListener("message", handler);
    return () => {
      window.clearInterval(readyPing);
      window.removeEventListener("message", handler);
    };
  }, [client, remoteStorage, waitForSyncThenClose, navigate, t, confirmCount, offerDelivery, tellDeliverer]);

  // The user's answer to the save prompt for a delivery from another site.
  const confirmDelivery = useCallback(() => {
    if (!askedDelivery) return;
    if (askedDelivery.kind === "html") {
      pendingBookmarkletMsg.current = { html: askedDelivery.html, url: askedDelivery.url, extension: null };
    } else {
      pendingRawMsg.current = { payload: askedDelivery.payload, extension: null };
    }
    setAskedDelivery(null);
    setConfirmCount((n) => n + 1);
  }, [askedDelivery]);

  const declineDelivery = useCallback(() => {
    setAskedDelivery(null);
    setDialogVisible(false);
    setIngestStatus(null);
    setUrl("");
    clearDeliveryParams();
    tellDeliverer("savr-cancelled");
  }, [tellDeliverer]);

  const saveUrl = useCallback(
    async (afterExternalSave: AfterExternalSaveAction = AFTER_EXTERNAL_SAVE_ACTIONS.SHOW_LIST) => {
      // TODO: pass in headers/cookies for downloading

      // Wait until URL is not empty; accept schemeless input like "example.com/x".
      const targetUrl = normalizeUrl(url);
      if (!targetUrl) {
        return;
      }

      setIngestStatus(t("list.ingesting"));
      // Only a failed download is reportable; a later local-save failure is not
      // an article-load problem and must not be filed as one.
      let ingestSucceeded = false;
      try {
        // Usually settled already (probed when the dialog opened); a
        // ?saveUrl= auto-submit may still be waiting on it.
        const extensionInfo = await detectExtension();
        let pageDownloader = "";
        const article = await (await loadIngestion()).ingestUrl(
          client,
          targetUrl,
          (percent: number | null, message: string | null) => {
            if (percent !== null) {
              setIngestStatus(message);
              setIngestPercent(percent);
            }
          },
          {
            ...extensionFetchSources(extensionInfo),
            onPageDownloaded: (source) => {
              pageDownloader = source;
            },
          },
        );
        ingestSucceeded = true;

        console.log("About to save article to IndexedDB:", article);
        await db.articles.put(article);
        trackCapture(pageDownloader.startsWith("extension") ? "url-extension" : "url");
        console.log("Article saved to IndexedDB successfully");

        // enqueueSnackbar(`Article saved successfully! Slug: ${article.slug}`, {
        //   variant: "success",
        // });

        // wait a bit before closing the dialog
        setTimeout(async () => {
          setDialogVisible(false);
          setIngestPercent(0);
          setUrl("");

          console.log("afterExternalSave", afterExternalSave);

          // Handle different after-save actions based on preference
          if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.CLOSE_TAB) {
            // Wait for sync to complete before closing the tab
            await waitForSyncThenClose();
          } else if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.SHOW_ARTICLE) {
            // Navigate to the article page
            setIngestStatus(null);
            navigate({ to: `/article/${article.slug}` });
          } else {
            // If "show-list", just clear the status
            setIngestStatus(null);
          }
        }, SAVE_DONE_LINGER_MS);
      } catch (error) {
        console.error(error);
        trackCaptureFailed();
        const proxyProblem = proxyHealth.getState().problem;
        enqueueSnackbar(
          proxyProblem
            ? t("common.proxyHealth.saveFailed", { reason: proxyProblemSummary(t, proxyProblem) })
            : t("list.saveError", { error: errorMessage(error) }),
          { variant: "error" }
        );
        if (!ingestSucceeded) {
          reportFailure(targetUrl, error, t("list.downloadFailed"));
        }
        setIngestStatus(null);
        setIngestPercent(0);
        setDialogVisible(false);
        setUrl("");
      }
    },
    [
      client,
      url,
      setDialogVisible,
      setIngestStatus,
      setIngestPercent,
      setUrl,
      enqueueSnackbar,
      navigate,
      waitForSyncThenClose,
      reportFailure,
      t,
    ],
  );

  // Handle saveUrl query parameter
  // Supports autoSubmit parameter:
  // - autoSubmit=true (default): Automatically submit the form after opening the dialog
  // - autoSubmit=false: Open the dialog but don't auto-submit, let user review/edit first
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const saveUrlParam = urlParams.get("saveUrl");
    const autoSubmitParam = urlParams.get("autoSubmit");

    if (saveUrlParam && client) {
      // Decode the URL parameter
      const decodedUrl = decodeURIComponent(saveUrlParam);
      setUrl(decodedUrl);
      setDialogVisible(true);

      // Parse autoSubmit as boolean, default to true if not specified
      // URL parameters are always strings, so we check for the string "false"
      // Handle case where it might be double-quoted like '"false"'
      const shouldAutoSubmit = autoSubmitParam !== "false" && autoSubmitParam !== '"false"';

      if (shouldAutoSubmit) {
        // Automatically submit the form after a short delay to ensure the dialog is open
        setTimeout(() => {
          // Remove the saveUrl and autoSubmit parameters from the URL before submitting
          const currentUrlParams = new URLSearchParams(window.location.search);
          currentUrlParams.delete("saveUrl");
          currentUrlParams.delete("autoSubmit");
          const newSearch = currentUrlParams.toString();
          const newUrl = newSearch ? `?${newSearch}` : window.location.pathname;
          window.history.replaceState({}, "", newUrl);

          // Use the user's preference for after-save action
          const afterExternalSave = getAfterExternalSaveFromCookie();
          saveUrl(afterExternalSave);
        }, 100);
      } else {
        // Just remove the parameters from the URL without auto-submitting
        setTimeout(() => {
          const currentUrlParams = new URLSearchParams(window.location.search);
          currentUrlParams.delete("saveUrl");
          currentUrlParams.delete("autoSubmit");
          const newSearch = currentUrlParams.toString();
          const newUrl = newSearch ? `?${newSearch}` : window.location.pathname;
          window.history.replaceState({}, "", newUrl);
        }, 100);
      }
    }
  }, [client, saveUrl]); // Only run when client is available

  // Ensure the TextField is focused when the dialog opens
  useEffect(() => {
    if (dialogVisible) {
      setTimeout(() => {
        urlFieldRef.current?.focus();
      }, 100);
    }
  }, [dialogVisible]);

  // Focus the search field when search opens
  useEffect(() => {
    if (searchOpen) {
      setTimeout(() => {
        searchFieldRef.current?.focus();
      }, 100);
    }
  }, [searchOpen]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery("");
  }, []);

  const q = query.trim().toLowerCase();
  const filteredArticles = React.useMemo(
    () =>
      (articles ?? [])
        .filter((article) => article.state === filter)
        .filter(
          (article) =>
            !q ||
            [article.title, article.author, article.publication, article.summary].some((field) =>
              field?.toLowerCase().includes(q),
            ),
        ),
    [articles, filter, q]
  );

  // Paint the first screenful of rows straight away and the rest in a
  // low-priority transition right after, so a long library doesn't hold up
  // the first paint (React yields to input while rendering the remainder).
  const [rowLimit, setRowLimit] = useState(INITIAL_ROWS);
  useEffect(() => {
    if (rowLimit >= filteredArticles.length) return;
    const frame = requestAnimationFrame(() => {
      React.startTransition(() => setRowLimit(Number.POSITIVE_INFINITY));
    });
    return () => cancelAnimationFrame(frame);
  }, [rowLimit, filteredArticles.length]);
  const visibleArticles =
    rowLimit >= filteredArticles.length ? filteredArticles : filteredArticles.slice(0, rowLimit);

  return (
    <Box sx={{ flexGrow: 1, backgroundColor: "background.default" }}>
      {/* Header */}
      <Paper
        elevation={1}
        sx={{
          p: 2,
          display: "flex",
          alignItems: "center",
          gap: 2,
          position: "sticky",
          top: 0,
          zIndex: 1000,
          backgroundColor: "background.paper",
        }}
      >
        <Tooltip title={t("list.addArticleTooltip")}>
          <IconButton
            onClick={() => {
              setDialogVisible(true);
              if (isDebugMode()) {
                setUrl(sampleArticleUrls[Math.floor(Math.random() * sampleArticleUrls.length)]);
              }
            }}
          >
            <AddIcon />
          </IconButton>
        </Tooltip>

        <Box sx={{ flexGrow: 1, display: "flex", justifyContent: "center" }}>
          {searchOpen ? (
            <TextField
              inputRef={searchFieldRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") closeSearch();
              }}
              placeholder={t("list.searchPlaceholder")}
              size="small"
              fullWidth
              sx={{ maxWidth: 480 }}
              slotProps={{
                input: {
                  startAdornment: <SearchIcon sx={{ mr: 1, color: "text.secondary" }} />,
                  endAdornment: (
                    <IconButton size="small" onClick={closeSearch} aria-label={t("list.closeSearch")}>
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  ),
                },
              }}
            />
          ) : (
            <ToggleButtonGroup
              value={filter}
              exclusive
              onChange={(_, newFilter) => {
                if (newFilter !== null) {
                  setFilter(newFilter);
                }
              }}
              size="small"
            >
              <ToggleButton value="unread">
                <ArticleIcon sx={{ mr: 1, display: { xs: "none", sm: "inline-block" } }} />
                {t("list.savesFilter")}
              </ToggleButton>
              <ToggleButton value="archived">
                <ArchiveIcon2 sx={{ mr: 1, display: { xs: "none", sm: "inline-block" } }} />
                {t("list.archiveFilter")}
              </ToggleButton>
            </ToggleButtonGroup>
          )}
        </Box>

        {!searchOpen && (
          <Tooltip title={t("list.search")}>
            <IconButton onClick={() => setSearchOpen(true)} aria-label={t("list.search")}>
              <SearchIcon />
            </IconButton>
          </Tooltip>
        )}

        <Tooltip title={t("list.settings")}>
          <IconButton onClick={() => navigate({ to: "/prefs" })}>
            <SettingsIcon />
          </IconButton>
        </Tooltip>
      </Paper>

      {/* Sync Progress Indicator */}
      <SyncProgressBanner />

      {/* Content */}
      <Container
        maxWidth="sm"
        sx={{ mt: 2, mx: "auto", display: "flex", flexDirection: "column", alignItems: "center" }}
      >
        <ProxyHealthBanner />
        {/* Article count and reading time info */}
        {filteredArticles.length > 0 && (
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
              mb: 1,
              textAlign: "center",
            }}>
            {filter === "unread" ? (
              unreadCount !== undefined && unreadWordCountSum !== undefined ? (
                <>
                  {t("list.savesSummary", { count: unreadCount })}
                  <br />
                  {t("list.readingTimeSummary", {
                    time: formatReadTime(Math.ceil(unreadWordCountSum / readingWpm)),
                    wpm: Math.round(readingWpm),
                  })}
                </>
              ) : (
                t("list.loading")
              )
            ) : archivedCount !== undefined && archivedWordCountSum !== undefined ? (
              <>
                {t("list.archiveSummary", { count: archivedCount })}
                <br />
                {t("list.readingTimeSummary", {
                  time: formatReadTime(Math.ceil(archivedWordCountSum / readingWpm)),
                  wpm: Math.round(readingWpm),
                })}
              </>
            ) : (
              t("list.loading")
            )}
          </Typography>
        )}
        {filteredArticles.length > 0 ? (
          // TODO: make this a stack if I want spacing between items
          <List>
            {visibleArticles.map((article) => (
              <ArticleItem key={article.slug} article={article} readingWpm={readingWpm} />
            ))}
          </List>
        ) : (
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              minHeight: "50vh",
              textAlign: "center",
            }}
          >
            <Typography variant="body1" gutterBottom sx={{ color: "text.secondary" }}>
              {filter === "unread" ? t("list.emptySaves") : t("list.emptyArchived")}
            </Typography>

            {filter === "unread" ? (
              <Button
                variant="contained"
                type="submit"
                onClick={() => {
                  setDialogVisible(true);
                  if (isDebugMode()) {
                    setUrl(sampleArticleUrls[Math.floor(Math.random() * sampleArticleUrls.length)]);
                  }
                }}
                sx={{ mt: 2 }}
              >
                {t("list.addArticle")}
              </Button>
            ) : (
              <></>
            )}
          </Box>
        )}
      </Container>

      {/* Add Article Dialog */}
      <Dialog
        open={dialogVisible}
        onClose={() => (askedDelivery ? declineDelivery() : setDialogVisible(false))}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>{t("list.addArticle")}</DialogTitle>
        {askedDelivery ? (
          <>
            <DialogContent data-testid="delivery-confirm">
              <Typography sx={{ overflowWrap: "anywhere" }}>
                {t("list.confirmDelivery", { title: askedDelivery.title, site: askedDelivery.site })}
              </Typography>
            </DialogContent>
            <DialogActions>
              <Button data-testid="delivery-confirm-cancel" onClick={declineDelivery} ref={declineButtonRef} autoFocus>
                {t("list.cancel")}
              </Button>
              <Button data-testid="delivery-confirm-save" variant="contained" onClick={confirmDelivery}>
                {t("list.save")}
              </Button>
            </DialogActions>
          </>
        ) : (
          <>
            <DialogContent>
              {!getCorsProxyValue() && (
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  {extension ? t("list.extensionCaptureHint") : t("list.directCaptureHint")}
                </Typography>
              )}
              <TextField
                inputRef={urlFieldRef}
                label={t("list.url")}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                fullWidth
                margin="normal"
                autoFocus
                disabled={ingestStatus !== null}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && url.trim() && ingestStatus === null) {
                    e.preventDefault();
                    saveUrl();
                  }
                }}
              />

              {ingestPercent > 0 && (
                <Box sx={{ mt: 2 }}>
                  <Typography variant="body2" gutterBottom sx={{ color: "text.secondary" }}>
                    {ingestStatus}
                  </Typography>
                  <LinearProgress variant="determinate" value={ingestPercent} />
                </Box>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => { setDialogVisible(false); navigate({ to: "/submit" }); }}>
                {t("list.advanced")}
              </Button>
              <Box sx={{ flexGrow: 1 }} />
              {articles && articles.length > 0 && (
                <Button onClick={() => setDialogVisible(false)}>{t("list.cancel")}</Button>
              )}
              <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 2 }}>
                {articles && articles.length === 0 && (
                  <Typography
                    variant="h6"
                    sx={{
                      color: "primary.main",
                      fontWeight: "bold",
                    }}
                  >
                    {t("list.clickHere")}
                  </Typography>
                )}
                {articles && articles.length === 0 && (
                  <ArrowForward
                    sx={{
                      color: "primary.main",
                      fontSize: 32,
                      animation: `${pulse} 1.5s infinite`,
                      // transform: "rotate(90deg)",
                      marginRight: 2,
                    }}
                  />
                )}
                <Button
                  onClick={() => saveUrl()}
                  variant="contained"
                  disabled={ingestStatus !== null || !url.trim()}
                >
                  {t("list.save")}
                </Button>
              </div>
            </DialogActions>
          </>
        )}
      </Dialog>

      {/* Failure report offer (only rendered on a failed URL capture) */}
      {pendingFailureReport && (
        <FailureReportDialog payload={pendingFailureReport} onClose={dismissFailureReport} />
      )}

      {/* Floating Action Button */}
      {/* <Fab
          color="primary"
          aria-label="add"
          sx={{
            position: "fixed",
            bottom: 16,
            right: 16,
          }}
          onClick={() => {
            setDialogVisible(true);
            setUrl(sampleArticleUrls[Math.floor(Math.random() * sampleArticleUrls.length)]);
          }}
        >
          <AddIcon />
        </Fab> */}

      {/* DISABLED - Sync Status Indicator for WiFi-only sync feature */}
      {/* {isNetworkSupported && syncStatus !== "disabled" && (
        <Tooltip
          title={
            syncStatus === "active"
              ? "Sync active"
              : syncStatus === "paused"
                ? "Sync paused (WiFi only - currently on cellular)"
                : ""
          }
        >
          <Box
            sx={{
              position: "fixed",
              bottom: 16,
              left: 16,
              zIndex: 1000,
              backgroundColor: "background.paper",
              borderRadius: "50%",
              width: 56,
              height: 56,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: 3,
              border: "2px solid",
              borderColor: syncStatus === "active" ? "success.main" : "warning.main",
            }}
          >
            {syncStatus === "active" ? (
              <CloudQueueIcon
                sx={{
                  color: "success.main",
                  fontSize: 32,
                }}
              />
            ) : (
              <CloudOffIcon
                sx={{
                  color: "warning.main",
                  fontSize: 32,
                }}
              />
            )}
          </Box>
        </Tooltip>
      )} */}
    </Box>
  );
}
