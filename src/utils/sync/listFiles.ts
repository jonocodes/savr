/** The one call listFiles needs from a remoteStorage client. */
export interface ListingClient {
  getListing(path: string, maxAge?: false | number): Promise<unknown>;
}

/**
 * Every file under `path` (a folder path ending in "/"), at any depth. Reads
 * only that folder and its subfolders. Returns [] if the folder can't be
 * listed. `maxAge` is passed to getListing (`false`: local cache only, no
 * network request per folder).
 */
export async function listFiles(
  client: ListingClient,
  path = "",
  maxAge?: false | number
): Promise<string[]> {
  try {
    const listing = await client.getListing(path, maxAge);
    const files: string[] = [];
    for (const name of Object.keys((listing ?? {}) as Record<string, boolean>)) {
      if (name.endsWith("/")) {
        files.push(...(await listFiles(client, path + name, maxAge)));
      } else {
        files.push(path + name);
      }
    }
    return files;
  } catch (error) {
    console.error("listFiles: Failed to get listing for", path, error);
    return [];
  }
}
