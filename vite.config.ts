import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { defineConfig, loadEnv, minify } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { resolveBuildTimestamp } from "./lib/src/buildInfo";
import { buildContentSecurityPolicy, injectCspMeta } from "./lib/src/csp";

// The Preferences bookmarklet is assembled here, at build time. The browser
// extension owns the YouTube extraction (it serializes the same function into
// the watch tab), and the prefs page imports that module with ?bookmarklet so
// the minify-bookmarklet plugin can wrap it into the one Savr bookmarklet.
// One source, two transports. Import it as:
//   browser-extension/youtube-transcript.js?bookmarklet -> `export default "..."`
const youtubeExtractorFile = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "browser-extension/youtube-transcript.js"
);

/**
 * The Savr bookmarklet. On a YouTube watch page it first tries the transcript
 * extractor and delivers raw content (`?rawIngest=1` → `savr-raw`); everywhere
 * else — and when a video has no transcript, matching the extension — it sends
 * the page's HTML (`?bookmarklet=<url>` → `savr-html`).
 *
 * Either way it sends once Savr announces "savr-ready" (repeated until Savr
 * takes it), then waits for Savr's answer (#150): only "savr-saved" earns the
 * "saved" alert when the Savr tab closes; "savr-cancelled" ends quietly.
 * Bookmarklets installed before #150 posted every 100ms and always said
 * "saved"; Savr still accepts them.
 *
 * `__SAVR_ORIGIN__` is substituted with the app's origin at runtime.
 */
function buildSavrBookmarklet(extractionSource: string, youtubeWatchUrl: RegExp): string {
  return `(async () => {
  const SAVR_ORIGIN = "__SAVR_ORIGIN__";
  const deliver = (query, message) => {
    const savrWindow = window.open(SAVR_ORIGIN + "/?" + query, "_blank");
    if (!savrWindow) {
      alert("Could not open the Savr window. Please allow pop-ups for this site.");
      return;
    }
    let outcome = null;
    const onMessage = (event) => {
      if (event.source !== savrWindow || event.origin !== SAVR_ORIGIN) return;
      const action = event.data && event.data.action;
      if (action === "savr-ready" && !outcome) {
        savrWindow.postMessage(message(), SAVR_ORIGIN);
      } else if (action === "savr-saved" || action === "savr-cancelled") {
        outcome = action;
      }
    };
    window.addEventListener("message", onMessage);
    const watch = setInterval(() => {
      if (!savrWindow.closed && outcome !== "savr-cancelled") return;
      clearInterval(watch);
      window.removeEventListener("message", onMessage);
      if (outcome === "savr-saved") alert("Article saved successfully!");
    }, 250);
  };

  if (${youtubeWatchUrl.toString()}.test(location.href)) {
    const result = await (${extractionSource})();
    if (result.ok) {
      deliver("rawIngest=1", () => ({
        action: "savr-raw",
        content: result.content,
        contentType: result.contentType,
        title: result.title,
        author: result.author,
        url: result.url,
      }));
      return;
    }
    console.info("[savr] " + (result.reason || "No YouTube transcript found") + " — saving the page instead.");
  }

  deliver("bookmarklet=" + encodeURIComponent(location.href), () => ({
    action: "savr-html",
    url: location.href,
    html: document.documentElement.outerHTML,
  }));
})();`;
}

const appIndexHtml = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "index.html"
);

const bookmarkletPlugin = {
  name: "minify-bookmarklet",
  enforce: "pre" as const,
  async load(id: string) {
    if (id !== `${youtubeExtractorFile}?bookmarklet`) return;
    // Cache-bust the import so edits to the extractor show up without a
    // dev-server restart.
    const moduleUrl = `${pathToFileURL(youtubeExtractorFile).href}?t=${Date.now()}`;
    const extractor = (await import(moduleUrl)) as {
      YOUTUBE_WATCH_URL: RegExp;
      scrapeYouTubeTranscript: () => Promise<unknown>;
    };
    const wrapper = buildSavrBookmarklet(
      extractor.scrapeYouTubeTranscript.toString(),
      extractor.YOUTUBE_WATCH_URL,
    );
    const result = await minify("savr-bookmarklet.js", wrapper);
    return `export default ${JSON.stringify(result.code)};`;
  },
};

export default defineConfig(({ command, mode }) => {
  // Use DEBUG environment variable for feature flags.
  // Debug is opt-in (see src/config/environment.ts) so plain builds get
  // production branding/icons unless VITE_DEBUG=true is set explicitly.
  const isDebug = (() => {
    const debugValue = process.env.VITE_DEBUG || "false";
    return debugValue.toLowerCase() === "true" || debugValue === "1";
  })();
  const devTitle = "Savr DEV - Save Articles for Reading";
  const prodTitle = "Savr - Save Articles for Reading";
  // The build's identity (Savr has no version numbers, #68): shown in
  // Preferences/Diagnostics and stamped on saved articles. See lib/src/buildInfo.ts.
  const buildTimestamp = resolveBuildTimestamp(
    command,
    process.env.VITE_BUILD_TIMESTAMP,
    new Date()
  );
  // The app's Content-Security-Policy (#149), shaped by the same VITE_* env the
  // client sees (.env files included), e.g. telemetry adds its tracker origin.
  // loadEnv already lets process.env override the .env files.
  const contentSecurityPolicy = buildContentSecurityPolicy(loadEnv(mode, process.cwd(), "VITE_"));

  return {
    build: {
      // Oldest browsers the code is compiled for. Pinned on purpose (rather
      // than Vite's moving default) so an upgrade can't quietly drop devices.
      // See "Browser support" in the README before changing it.
      target: ["chrome111", "edge111", "firefox114", "safari15.4"],
      outDir: "dist",
      rolldownOptions: {
        input: {
          main: "index.html",
        },
        output: {
          assetFileNames: (assetInfo) => {
            if (assetInfo.name?.endsWith(".js")) {
              return "js/[name]-[hash][extname]";
            }
            if (assetInfo.name?.endsWith(".css")) {
              return "css/[name]-[hash][extname]";
            }
            return "assets/[name]-[hash][extname]";
          },
          chunkFileNames: "js/[name]-[hash].js",
          entryFileNames: "js/[name]-[hash].js",
        },
      },
    },
    resolve: {
      // Resolves the "~/*" alias from tsconfig.json paths.
      tsconfigPaths: true,
    },
    base: "/", // its a bummer I have to use a non-relative base path, but I need to do this to support the url path param in production
    server: {
      host: "0.0.0.0",
      port: 3000,
      allowedHosts: true,
      proxy: {},
    },
    appType: "spa",
    preview: {
      port: 3000,
    },
    define: {
      __DEV__: true,
      ...(buildTimestamp ? { __BUILD_TIMESTAMP__: JSON.stringify(buildTimestamp) } : {}),
    },
    plugins: [
      bookmarkletPlugin,
      {
        name: "serve-index",
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url === "/") {
              req.url = "/index.html";
            }
            next();
          });
        },
      },
      {
        name: "content-security-policy",
        transformIndexHtml(html, ctx) {
          // Only the app's page: Storybook reuses this config for its own
          // iframe.html, which runs inline scripts.
          if (path.resolve(ctx.filename) !== appIndexHtml) return html;
          return injectCspMeta(html, contentSecurityPolicy);
        },
      },
      // Dynamic favicon and title plugin
      {
        name: "dynamic-favicon-and-title",
        transformIndexHtml(html) {
          const devIcon = "/dev/favicon.ico"; // Development icon
          const prodIcon = "/favicon.ico"; // Production icon

          return html
            .replace(
              /<link rel="icon"[^>]*>/,
              `<link rel="icon" type="image/svg+xml" href="${isDebug ? devIcon : prodIcon}" />`
            )
            .replace(/<title>.*?<\/title>/, `<title>${isDebug ? devTitle : prodTitle}</title>`);
        },
      },
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: isDebug
          ? ["dev/favicon.ico", "dev/apple-touch-icon.png", "dev/favicon.png", "dev/icon.png"]
          : ["favicon.ico", "apple-touch-icon.png", "favicon.png", "icon.png"],
        manifest: {
          name: isDebug ? devTitle : prodTitle,
          short_name: isDebug ? "Savr DEV" : "Savr",
          description: "Save and read articles offline with a clean, distraction-free interface",
          // Tag launches from the installed icon so telemetry can distinguish
          // installed-PWA opens even where display-mode detection is quirky.
          start_url: "/?s=pwa",
          display: "standalone",
          background_color: "#390055", //dark purple
          theme_color: "#000000",
          orientation: "any",
          scope: "/",
          lang: "en",
          categories: ["productivity", "utilities"],
          icons: isDebug
            ? [
                {
                  src: "/dev/icon.png",
                  sizes: "192x192",
                  type: "image/png",
                  purpose: "any maskable",
                },
                {
                  src: "/dev/icon.png",
                  sizes: "512x512",
                  type: "image/png",
                  purpose: "any maskable",
                },
              ]
            : [
                {
                  src: "/icon.png",
                  sizes: "192x192",
                  type: "image/png",
                  purpose: "any maskable",
                },
                {
                  src: "/adaptive-icon.png",
                  sizes: "512x512",
                  type: "image/png",
                  purpose: "any maskable",
                },
              ],
          share_target: {
            action: "/share-handler",
            method: "GET",
            params: {
              text: "text",
              url: "url",
              title: "title",
            },
            enctype: "application/x-www-form-urlencoded",
          },
          screenshots: [
            {
              src: "/screenshots/screenshots.png",
              sizes: "1683x1078",
              type: "image/png",
              platform: "wide",
            },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,ico,png,svg,webp}"],
          // Not app assets: README/manifest screenshots (~4.5 MB; the browser
          // fetches the manifest one itself when it shows an install prompt)
          // and, in production, the dev build's icons. Precaching them made a
          // first visit download ~6 MB in the background.
          globIgnores: ["**/node_modules/**", "screenshots/**", ...(isDebug ? [] : ["dev/**"])],
          // /extension/firefox.xpi is a Netlify redirect to the signed add-on;
          // the app-shell fallback would otherwise swallow that navigation.
          navigateFallbackDenylist: [/^\/extension\//],
          runtimeCaching: [
            {
              // Never cache or replay analytics — always hit the network, and let
              // it fail silently when offline (no queued/duplicated events).
              urlPattern: /^https:\/\/(gc\.zgo\.at|[^/]*\.goatcounter\.com)\/.*/i,
              handler: "NetworkOnly",
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: "CacheFirst",
              options: {
                cacheName: "google-fonts-cache",
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365, // <== 365 days
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: "CacheFirst",
              options: {
                cacheName: "gstatic-fonts-cache",
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365, // <== 365 days
                },
              },
            },
          ],
        },
      }),
    ],
  };
});
