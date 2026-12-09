import { listFiles } from "./listFiles";

// A remoteStorage client over a fake tree: folders end in "/", as in real listings.
function fakeClient(tree: Record<string, Record<string, boolean>>) {
  const listed: string[] = [];
  return {
    listed,
    getListing: async (path: string) => {
      listed.push(path);
      if (!(path in tree)) throw new Error(`no folder ${path}`);
      return tree[path];
    },
  };
}

describe("listFiles", () => {
  const tree = {
    "": { "saves/": true },
    "saves/": { "a/": true, "b/": true },
    "saves/a/": { "article.json": true, "index.html": true, "resources/": true },
    "saves/a/resources/": { "img-1.webp": true, "img-2.webp": true },
    "saves/b/": { "article.json": true },
  };

  it("lists every file under a folder, at any depth", async () => {
    const files = await listFiles(fakeClient(tree), "saves/a/");
    expect(files.sort()).toEqual([
      "saves/a/article.json",
      "saves/a/index.html",
      "saves/a/resources/img-1.webp",
      "saves/a/resources/img-2.webp",
    ]);
  });

  it("only reads the folder it was asked for, not the whole store", async () => {
    const client = fakeClient(tree);
    await listFiles(client, "saves/a/");
    expect(client.listed).toEqual(["saves/a/", "saves/a/resources/"]);
  });

  it("returns nothing when the folder can't be listed", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect(await listFiles(fakeClient(tree), "saves/missing/")).toEqual([]);
  });
});
