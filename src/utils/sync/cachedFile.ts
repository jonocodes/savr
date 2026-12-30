import type BaseClient from "remotestoragejs/release/types/baseclient";

type FileClient = Pick<BaseClient, "getFile" | "on" | "removeEventListener">;

/**
 * Reports a file from RemoteStorage's local cache (null when absent), then
 * every later change to it. Sync can deliver a file after the code that needs
 * it has looked, e.g. an article's content arriving after its article.json.
 * Returns a function that stops watching.
 */
export function watchCachedFile(
  client: FileClient,
  path: string,
  onData: (data: unknown) => void
): () => void {
  let stopped = false;
  let changed = false;

  const onChange = (event: unknown) => {
    const change = event as { relativePath?: string; newValue?: unknown };
    if (stopped || change.relativePath !== path) return;
    changed = true;
    onData(change.newValue || null);
  };
  client.on("change", onChange);

  // maxAge false reads the local cache only, so watching a file never costs a
  // request to the storage server.
  client.getFile(path, false).then(
    (file) => {
      if (!stopped && !changed) onData((file as { data?: unknown } | null)?.data || null);
    },
    (error) => {
      console.warn(`Failed to read ${path} from the local cache:`, error);
      if (!stopped && !changed) onData(null);
    }
  );

  return () => {
    stopped = true;
    client.removeEventListener("change", onChange);
  };
}
