/* eslint-disable @typescript-eslint/no-explicit-any */
// Test helper file that needs to interact with browser-injected RemoteStorage globals
// which don't have TypeScript types available

import { Page } from "@playwright/test";
import { test, waitForInPage } from "../fixtures";

/**
 * Get the correct host for test servers based on environment
 * When using Docker browser (PW_SERVER set), use host.docker.internal
 * Otherwise use localhost
 */
export function getTestHost(): string {
  return process.env.PW_SERVER ? "host.docker.internal" : "localhost";
}

/**
 * Get the app's origin (http://<host>:<app-port>) using the port set by
 * scripts/run-e2e.js, falling back to the historical default app port.
 */
export function getAppOrigin(): string {
  const port = process.env.PLAYWRIGHT_WEB_SERVER_PORT ?? "3002";
  return `http://${getTestHost()}:${port}`;
}

/**
 * True if the given URL is served by the app under test rather than some
 * other host (used to decide whether to navigate back to the app before cleanup).
 */
export function isAppUrl(url: string): boolean {
  return url.startsWith(getAppOrigin());
}

/**
 * The running test's worker slot, which picks its Armadietto test user
 * (testuser0, testuser1, …).
 *
 * Keyed by `parallelIndex`, not `workerIndex` (#166). Playwright gives a
 * restarted worker (after a failure, say) a new `workerIndex` but reuses the
 * `parallelIndex` slot it replaces, so `parallelIndex` is the value that is
 * unique among the workers running at any moment. Keyed by `workerIndex`, two
 * running workers could end up on the same user and see each other's articles.
 */
function workerSlot(): number {
  return test.info().parallelIndex;
}

/** Name and storage-server port of the running test's own storage user. */
function workerStorageUser(): { name: string; port: string } {
  return { name: `testuser${workerSlot()}`, port: process.env.STORAGE_PORT ?? "8006" };
}

/**
 * The RemoteStorage address of the running test's own storage user.
 * Global setup creates one user per worker, so parallel workers don't share storage.
 */
export function getWorkerStorageAddress(): string {
  const { name, port } = workerStorageUser();
  return `${name}@${getTestHost()}:${port}`;
}

/**
 * The RS token for the running test's own storage user (`tokens` is
 * `RS_TOKENS` from the test env). Throws if global setup made no user for this
 * worker slot (global setup makes one per configured worker).
 */
export function getWorkerToken(tokens: string[]): string {
  const slot = workerSlot();
  const token = tokens[slot];
  if (!token) {
    throw new Error(
      `No storage user for worker slot ${slot}: global setup created ${tokens.length}.`
    );
  }
  return token;
}

/**
 * Delete everything the running test's storage user holds under /savr/, over
 * plain HTTP against the storage server, and check nothing is left.
 *
 * Unlike `clearAllArticles`, this doesn't go through the app's sync, which can
 * time out under load and leave documents behind. Call it before any page
 * connects, so no browser holds a cached copy that could sync back.
 */
export async function emptyWorkerStorage(token: string): Promise<void> {
  // The storage server listens on localhost; this runs in Node, not the browser.
  const { name, port } = workerStorageUser();
  const root = `http://localhost:${port}/storage/${name}/savr/`;
  const headers = { Authorization: `Bearer ${token}` };

  const listFolder = async (url: string): Promise<string[]> => {
    const response = await fetch(url, { headers });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`GET ${url} failed: ${response.status}`);
    const listing = (await response.json()) as { items?: Record<string, unknown> };
    return Object.keys(listing.items ?? listing);
  };

  const emptyFolder = async (url: string): Promise<void> => {
    for (const name of await listFolder(url)) {
      if (name.endsWith("/")) {
        await emptyFolder(url + name);
      } else {
        const response = await fetch(url + name, { method: "DELETE", headers });
        if (!response.ok && response.status !== 404) {
          throw new Error(`DELETE ${url + name} failed: ${response.status}`);
        }
      }
    }
  };

  await emptyFolder(root);
  const left = await listFolder(root);
  if (left.length > 0) {
    throw new Error(`Storage user still holds ${left.join(", ")} under ${root}`);
  }
}

/**
 * Get the content server base URL for tests
 */
export function getContentServerUrl(): string {
  const port = process.env.CONTENT_SERVER_PORT ?? "8080";
  return `http://${getTestHost()}:${port}`;
}

/**
 * Connect to RemoteStorage programmatically using OAuth token
 * This bypasses the normal OAuth flow by using a pre-generated token from Armadietto
 */
export async function connectToRemoteStorage(
  page: Page,
  userAddress: string,
  token: string
): Promise<void> {
  // Wait for RemoteStorage to be initialized by RemoteStorageProvider
  await waitForInPage(page, () => !!(window as any).remoteStorage, { timeout: 10000 });

  await page.evaluate(
    async ({ userAddress, token }) => {
      const rs = (window as any).remoteStorage;

      if (!rs) {
        throw new Error("RemoteStorage not initialized");
      }

      // Check if already connected to the same user address
      if (rs.remote && rs.remote.connected && rs.remote.userAddress === userAddress) {
        return;
      }

      // Extract the storage URL from userAddress (format: testuser@localhost:8006)
      const [username, hostPort] = userAddress.split("@");
      const storageRoot = `http://${hostPort}/storage/${username}`;
      const properties = {
        userAddress: userAddress,
        href: storageRoot,
        storageApi: "draft-dejong-remotestorage-22",
        token: token,
        properties: {
          "http://remotestorage.io/spec/version": "draft-dejong-remotestorage-22",
          "http://tools.ietf.org/html/rfc6749#section-4.2": `http://${hostPort}/oauth/${username}`,
        },
      };

      // Directly configure the remote storage (bypass webfinger discovery)
      return new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Connection timeout after 15 seconds to ${userAddress}`));
        }, 15000);

        const cleanup = () => {
          clearTimeout(timeout);
          rs.removeEventListener("connected", onConnected);
          rs.removeEventListener("error", onError);
        };

        const onConnected = () => {
          cleanup();
          resolve();
        };

        const onError = (err: any) => {
          cleanup();
          reject(err);
        };

        rs.on("connected", onConnected);
        rs.on("error", onError);

        // Configure the remote storage directly (bypasses webfinger discovery)
        try {
          rs.remote.configure(properties);
        } catch (err) {
          cleanup();
          reject(err);
        }
      });
    },
    { userAddress, token }
  );
}

/**
 * Trigger a RemoteStorage sync and wait for it to complete.
 *
 * Uses RS's native sync mechanism (rs.sync.sync()) which fires change events for
 * updated files. The app's change handler writes to Dexie, which triggers useLiveQuery
 * to re-render. A 2s buffer after sync-done gives async change handlers time to finish.
 */
export async function triggerRemoteStorageSync(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const rs = (window as any).remoteStorage;
    if (!rs || !rs.sync) {
      throw new Error("RemoteStorage not available for sync");
    }

    await new Promise<void>((resolve) => {
      let resolved = false;

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          rs.removeEventListener("sync-done", onSyncDone);
          console.log("[triggerRemoteStorageSync] timed out waiting for sync-done");
          resolve();
        }
      }, 15000);

      const onSyncDone = () => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          rs.removeEventListener("sync-done", onSyncDone);
          console.log("[triggerRemoteStorageSync] sync-done received, waiting for change handlers");
          // Buffer for async change handlers (processArticleFile + Dexie put) to complete
          // before the caller checks the UI.
          setTimeout(resolve, 2000);
        }
      };

      rs.on("sync-done", onSyncDone);
      rs.sync.sync();
    });
  });
}

/**
 * Set RS background sync interval (default 10000ms).
 * Call after connectToRemoteStorage to speed up natural-sync tests.
 */
export async function setRSSyncInterval(page: Page, intervalMs: number): Promise<void> {
  await page.evaluate((ms) => {
    const rs = (window as any).remoteStorage;
    if (rs && rs.setSyncInterval) rs.setSyncInterval(ms);
  }, intervalMs);
}

/**
 * Wait for RemoteStorage to finish pushing outgoing changes to the server
 * This explicitly triggers a sync and waits for sync-done event
 * This is useful after delete/update operations to ensure changes are pushed to server
 * before another browser context tries to pull them
 */
export async function waitForOutgoingSync(page: Page, timeoutMs = 15000): Promise<void> {
  await page.evaluate(async (timeoutMs) => {
    const rs = (window as any).remoteStorage;
    if (!rs || !rs.sync) {
      console.log("RemoteStorage not available, skipping outgoing sync wait");
      return;
    }

    return new Promise<void>((resolve) => {
      let resolved = false;

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          cleanup();
          console.log(`⏰ Outgoing sync timeout after ${timeoutMs}ms`);
          resolve();
        }
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timeout);
        rs.removeEventListener("sync-done", onSyncDone);
      };

      const onSyncDone = () => {
        if (!resolved) {
          resolved = true;
          cleanup();
          console.log(`✅ Outgoing sync completed (sync-done event received)`);
          // Add buffer to ensure server has fully processed
          setTimeout(() => resolve(), 1500);
        }
      };

      // Listen for sync completion
      rs.on("sync-done", onSyncDone);

      // Trigger a sync to push outgoing changes
      console.log("🔄 Triggering sync to push outgoing deletions/updates...");
      try {
        rs.sync.sync();
      } catch (error) {
        console.warn("Error triggering sync:", error);
        if (!resolved) {
          resolved = true;
          cleanup();
          resolve();
        }
      }
    });
  }, timeoutMs);
}

/**
 * Wait for RemoteStorage sync to complete
 * This ensures all pending sync operations have finished AND articles have been processed
 *
 * Since articles are processed incrementally via change events,
 * we wait for sync-done event and then poll the database to ensure articles have been loaded
 */
export async function waitForRemoteStorageSync(page: Page, timeout = 30000): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.evaluate(async (timeout) => {
        const rs = (window as any).remoteStorage;
        if (!rs) throw new Error("RemoteStorage not available");

        // If not connected, nothing to wait for
        if (!rs.remote || !rs.remote.connected) {
          return;
        }

        const startTime = Date.now();
        const maxWaitTime = Math.min(timeout, 10000); // Cap at 10 seconds for faster tests

        // Simple polling approach - don't wait for events that might not fire
        return new Promise<void>((resolve, _reject) => {
          const checkDb = async () => {
            const timeSinceStart = Date.now() - startTime;

            if (timeSinceStart > maxWaitTime) {
              console.log(`RemoteStorage sync check complete (timeout) after ${timeSinceStart}ms`);
              resolve();
              return;
            }

            try {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const db = (window as any).savrDb;
              if (!db) { setTimeout(checkDb, 200); return; }
              const count = await db.articles.count();

              if (count > 0 || timeSinceStart > 3000) {
                console.log(`RemoteStorage sync completed with ${count} articles after ${timeSinceStart}ms`);
                resolve();
              } else {
                setTimeout(checkDb, 200);
              }
            } catch (error) {
              console.warn("Error checking database:", error);
              if (timeSinceStart < maxWaitTime) {
                setTimeout(checkDb, 200);
              } else {
                resolve();
              }
            }
          };

          setTimeout(checkDb, 500);
        });
      }, timeout);
      return;
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      // Retry if the execution context was destroyed (page may have navigated during RS init)
      if (msg.includes("Execution context was destroyed") && attempt < 2) {
        console.log(`waitForRemoteStorageSync: context destroyed, retry ${attempt + 1}/2 (waiting for page to stabilize)...`);
        await page.waitForLoadState("networkidle");
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

/**
 * Get article from IndexedDB by slug
 * Uses direct IndexedDB API since we can't easily access Dexie from page.evaluate
 */
export async function getArticleFromDB(page: Page, slug: string): Promise<any> {
  return await page.evaluate(async (slug) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = (window as any).savrDb;
    if (!db) return undefined;
    return await db.articles.get(slug);
  }, slug);
}

/**
 * How many articles the page's Dexie store holds.
 */
export async function countArticlesInDB(page: Page): Promise<number> {
  return await page.evaluate(async () => {
    const db = (window as any).savrDb;
    if (!db) throw new Error("savrDb not available");
    return await db.articles.count();
  });
}

/**
 * Trigger a reconcile (RS cache → Dexie) then poll Dexie until the article appears.
 * Use this after clearLocalIndexedDB + triggerRemoteStorageSync, because a sync cycle
 * alone won't restore articles when the RS cache already matches the server (no change
 * events fire). Requires window.syncMissingArticles to be exposed in VITE_DEBUG mode.
 */
export async function waitForArticleRestored(
  page: Page,
  slug: string,
  timeout = 30000
): Promise<any | null> {
  await page.evaluate(async () => {
    const fn = (window as any).syncMissingArticles; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (fn) await fn();
  });
  return page.evaluate(
    async ({ slug, deadline }) => {
      const db = (window as any).savrDb; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (!db) return null;
      while (Date.now() < deadline) {
        try {
          const article = await db.articles.get(slug);
          if (article) return article;
        } catch { /* keep polling */ }
        await new Promise((r) => setTimeout(r, 200));
      }
      return null;
    },
    { slug, deadline: Date.now() + timeout }
  );
}

/**
 * Delete article from RemoteStorage
 * Used for test cleanup
 * Will throw if RemoteStorage is not available, but gracefully handles if article doesn't exist
 */
export async function deleteArticleFromStorage(page: Page, slug: string): Promise<void> {
  await page.evaluate(async (slug) => {
    const client = (window as any).remoteStorageClient;
    if (!client) {
      throw new Error(
        "RemoteStorage client not available - cannot cleanup. Did the test disconnect?"
      );
    }

    try {
      // Check if article exists first
      const listing = await client.getListing(`saves/${slug}/`);
      if (!listing || Object.keys(listing).length === 0) {
        console.log(`Article ${slug} not found in RemoteStorage (already deleted)`);
        return;
      }

      // Delete article directory
      await client.remove(`saves/${slug}/`);
      console.log(`Deleted article ${slug} from RemoteStorage`);
    } catch (error: any) {
      // Gracefully handle "not found" errors (article was already deleted)
      if (error?.message?.includes("404") || error?.message?.includes("not found")) {
        console.log(`Article ${slug} not found in RemoteStorage (already deleted)`);
        return;
      }
      // Throw for other errors
      console.error(`Failed to delete article ${slug}:`, error);
      throw error;
    }
  }, slug);
}

/**
 * Disconnect from RemoteStorage
 * Simulates clicking the disconnect button in the RemoteStorage widget
 */
export async function disconnectFromRemoteStorage(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const rs = (window as any).remoteStorage;
    if (!rs) throw new Error("RemoteStorage not available");

    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Disconnect timeout after 10 seconds")),
        10000
      );

      rs.on("disconnected", () => {
        clearTimeout(timeout);
        console.log("RemoteStorage disconnected successfully");
        resolve();
      });

      rs.on("error", (err: Error) => {
        clearTimeout(timeout);
        reject(err);
      });

      // Disconnect from RemoteStorage
      rs.disconnect();
    });
  });
}

/**
 * Delete article from IndexedDB
 * Used for test cleanup
 */
export async function deleteArticleFromDB(page: Page, slug: string): Promise<void> {
  await page.evaluate(async (slug) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = (window as any).savrDb;
      if (!db) { console.warn("savrDb not available for cleanup"); return; }
      await db.articles.delete(slug);
      console.log(`Deleted article ${slug} from IndexedDB`);
    } catch (error) {
      console.warn(`Error during article deletion:`, error);
    }
  }, slug);
}

/**
 * Fetch article metadata directly from the RemoteStorage server
 * This bypasses any local cache to verify the article actually persists on the server
 * Returns the article.json content if found, or null if not found
 */
export async function getArticleFromServer(page: Page, slug: string): Promise<any | null> {
  return await page.evaluate(async (slug) => {
    const client = (window as any).remoteStorageClient;
    if (!client) {
      throw new Error("RemoteStorage client not available");
    }

    try {
      // Use maxAge: false to bypass cache and fetch directly from server
      const articleData = await client.getObject(`saves/${slug}/article.json`, false);
      return articleData || null;
    } catch (error: any) {
      // Handle 404 or not found errors gracefully
      if (error?.message?.includes("404") || error?.message?.includes("not found")) {
        return null;
      }
      throw error;
    }
  }, slug);
}

/**
 * Verify all article files exist on the remote server
 * Checks for article.json, index.html, raw.html, and fetch.log
 * Returns an object with the status of each file
 */
export async function verifyArticleFilesOnServer(
  page: Page,
  slug: string
): Promise<{ articleJson: boolean; indexHtml: boolean; rawHtml: boolean; fetchLog: boolean }> {
  return await page.evaluate(async (slug) => {
    const client = (window as any).remoteStorageClient;
    if (!client) {
      throw new Error("RemoteStorage client not available");
    }

    const checkFile = async (path: string): Promise<boolean> => {
      try {
        // Use maxAge: false to bypass cache
        const file = await client.getFile(path, false);
        return !!file && !!file.data;
      } catch {
        return false;
      }
    };

    const [articleJson, indexHtml, rawHtml, fetchLog] = await Promise.all([
      checkFile(`saves/${slug}/article.json`),
      checkFile(`saves/${slug}/index.html`),
      checkFile(`saves/${slug}/raw.html`),
      checkFile(`saves/${slug}/fetch.log`),
    ]);

    return { articleJson, indexHtml, rawHtml, fetchLog };
  }, slug);
}

/**
 * Get the article HTML content directly from the remote server
 * Returns the index.html content as a string, or null if not found
 */
export async function getArticleContentFromServer(page: Page, slug: string): Promise<string | null> {
  return await page.evaluate(async (slug) => {
    const client = (window as unknown as { remoteStorageClient: {
      getFile: (path: string, maxAge: boolean) => Promise<{ data: string } | null>;
    } }).remoteStorageClient;
    if (!client) {
      throw new Error("RemoteStorage client not available");
    }

    try {
      // Use maxAge: false to bypass cache and fetch directly from server
      const file = await client.getFile(`saves/${slug}/index.html`, false);
      return file?.data || null;
    } catch {
      return null;
    }
  }, slug);
}

/**
 * Clear only the local IndexedDB without touching RemoteStorage
 * Useful for simulating a fresh browser/device while keeping server data
 */
export async function clearLocalIndexedDB(page: Page): Promise<void> {
  await page.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = (window as any).savrDb;
    if (!db) return;
    await db.articles.clear();
    console.log("Cleared all articles from local IndexedDB");
  });
}

/**
 * Clear all articles from RemoteStorage and IndexedDB
 * Useful for cleaning up test state between tests
 */
export async function clearAllArticles(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const rs = (window as any).remoteStorage;
    if (!rs || !rs.remote || !rs.remote.connected) {
      console.log("RemoteStorage not connected, skipping cleanup");
      return;
    }

    const client = (window as any).remoteStorageClient;
    if (!client) {
      console.log("RemoteStorage client not found, skipping cleanup");
      return;
    }

    try {
      // Get all article directories
      const listing = await client.getListing("saves/");

      if (listing && typeof listing === "object") {
        const slugs = Object.keys(listing);
        console.log(`Clearing ${slugs.length} articles from RemoteStorage`);

        // Delete each article directory
        for (const slug of slugs) {
          try {
            await client.remove(`saves/${slug}/article.json`);
            await client.remove(`saves/${slug}/`);
            console.log(`Deleted article: ${slug}`);
          } catch (err) {
            console.warn(`Failed to delete article ${slug}:`, err);
          }
        }

        // Trigger sync and wait for deletions to propagate to server
        if (slugs.length > 0) {
          console.log("Triggering sync to push deletions to server...");

          // Trigger sync and wait for it to complete
          await new Promise<void>((resolve) => {
            let resolved = false;

            const timeout = setTimeout(() => {
              if (!resolved) {
                resolved = true;
                console.log("Sync timeout after 10 seconds, continuing...");
                resolve();
              }
            }, 10000);

            const onSyncDone = () => {
              if (!resolved) {
                resolved = true;
                clearTimeout(timeout);
                rs.removeEventListener("sync-done", onSyncDone);
                console.log("Deletion sync completed");
                // Add small buffer to ensure server has processed
                setTimeout(resolve, 500);
              }
            };

            rs.on("sync-done", onSyncDone);

            // Trigger the sync
            try {
              rs.sync.sync();
            } catch (err) {
              console.warn("Error triggering sync:", err);
              if (!resolved) {
                resolved = true;
                clearTimeout(timeout);
                resolve();
              }
            }
          });
        }
      }
    } catch (error) {
      console.warn("Error clearing RemoteStorage:", error);
    }

    // Clear IndexedDB
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = (window as any).savrDb;
      if (db) {
        await db.articles.clear();
        console.log("Cleared all articles from IndexedDB");
      }
    } catch (error) {
      console.warn("Error clearing IndexedDB:", error);
    }
  });
}
