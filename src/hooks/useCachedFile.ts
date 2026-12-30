import { useEffect, useState } from "react";
import { useRemoteStorage } from "~/components/RemoteStorageProvider";
import { watchCachedFile } from "~/utils/sync/cachedFile";

/**
 * What `select` makes of a file in RemoteStorage's local cache (null when
 * absent), kept current as sync delivers or removes it. Undefined until first
 * read. `select` must be stable; only its result is kept.
 */
function useWatchedFile<T>(path: string, select: (data: unknown) => T): T | undefined {
  const { client } = useRemoteStorage();
  const [file, setFile] = useState<{ path: string; value: T }>();

  useEffect(() => {
    if (!client) return;
    return watchCachedFile(client, path, (data) => setFile({ path, value: select(data) }));
  }, [client, path, select]);

  return file?.path === path ? file.value : undefined;
}

const asIs = (data: unknown) => data;
const isPresent = (data: unknown) => data !== null;

/** A file's data: undefined until first read, null when absent. */
export function useCachedFile(path: string): unknown {
  return useWatchedFile(path, asIs);
}

/** Whether a file is cached, without holding on to its data: undefined until first read. */
export function useCachedFileExists(path: string): boolean | undefined {
  return useWatchedFile(path, isPresent);
}
