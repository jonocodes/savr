import {
  createExtensionImageSource,
  createExtensionPageSource,
  createExtensionDetector,
  probeExtension,
  dataUrlToBlob,
  extensionDownloaderLabel,
  extensionFromMessageEvent,
  externalCaptureSource,
  parseExtensionHandshake,
  type BridgeChannel,
} from "./extensionBridge";

/** An in-memory stand-in for the page's window message channel. */
function fakeChannel() {
  const listeners = new Set<(data: unknown) => void>();
  const posted: unknown[] = [];
  const channel: BridgeChannel = {
    post(message) {
      posted.push(message);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    channel,
    posted,
    listenerCount: () => listeners.size,
    reply(data: unknown) {
      for (const listener of [...listeners]) listener(data);
    },
  };
}

const PNG_DATA_URL = `data:image/png;base64,${Buffer.from("png bytes").toString("base64")}`;

describe("parseExtensionHandshake", () => {
  it("reads the version from the extension's reply to savr-ready", () => {
    expect(
      parseExtensionHandshake({
        action: "savr-html",
        source: "extension",
        extensionVersion: "1.0.0",
      })
    ).toEqual({ version: "1.0.0" });
  });

  it("ignores bookmarklet payloads", () => {
    expect(parseExtensionHandshake({ action: "savr-html", html: "<p>" })).toBeNull();
  });

  it("ignores an extension that predates the image bridge (no version)", () => {
    expect(parseExtensionHandshake({ action: "savr-html", source: "extension" })).toBeNull();
  });

  it.each([42, "", "1.0.0 <script>", "x".repeat(40), null])(
    "rejects a malformed version %p",
    (extensionVersion) => {
      expect(parseExtensionHandshake({ source: "extension", extensionVersion })).toBeNull();
    }
  );

  it("tolerates non-object data", () => {
    expect(parseExtensionHandshake(null)).toBeNull();
    expect(parseExtensionHandshake("savr-html")).toBeNull();
  });
});

describe("extensionDownloaderLabel", () => {
  it("names the extension version", () => {
    expect(extensionDownloaderLabel({ version: "1.2.3" })).toBe("extension 1.2.3");
  });
});

describe("dataUrlToBlob", () => {
  it("decodes a base64 image data URL", async () => {
    const blob = dataUrlToBlob(PNG_DATA_URL);
    expect(blob.type).toBe("image/png");
    expect(Buffer.from(await blob.arrayBuffer()).toString()).toBe("png bytes");
  });

  it("rejects non-image and non-base64 data URLs", () => {
    expect(() => dataUrlToBlob("data:text/html;base64,PGh0bWw+")).toThrow();
    expect(() => dataUrlToBlob("data:image/png,raw")).toThrow();
    expect(() => dataUrlToBlob("https://cdn.example/x.png")).toThrow();
  });
});

describe("createExtensionImageSource", () => {
  let nextId = 0;
  const newId = () => `req-${++nextId}`;

  beforeEach(() => {
    nextId = 0;
  });

  it("is labelled with the extension version", () => {
    const { channel } = fakeChannel();
    expect(createExtensionImageSource({ version: "1.0.0" }, { channel }).label).toBe(
      "extension 1.0.0"
    );
  });

  it("requests an image and resolves with the correlated reply", async () => {
    const fake = fakeChannel();
    const source = createExtensionImageSource({ version: "1.0.0" }, { channel: fake.channel, newId });

    const pending = source.fetchImage("https://cdn.example/a.png");
    expect(fake.posted).toEqual([
      { action: "savr-image-request", id: "req-1", url: "https://cdn.example/a.png" },
    ]);

    // Replies for other requests (and the app's own request echo) are ignored.
    fake.reply({ action: "savr-image-request", id: "req-1", url: "https://cdn.example/a.png" });
    fake.reply({ action: "savr-image-response", id: "someone-else", ok: false, error: "no" });
    fake.reply({ action: "savr-image-response", id: "req-1", ok: true, dataUrl: PNG_DATA_URL });

    const blob = await pending;
    expect(blob.type).toBe("image/png");
    expect(fake.listenerCount()).toBe(0);
  });

  it("keeps concurrent requests apart", async () => {
    const fake = fakeChannel();
    const source = createExtensionImageSource({ version: "1.0.0" }, { channel: fake.channel, newId });

    const first = source.fetchImage("https://cdn.example/1.png");
    const second = source.fetchImage("https://cdn.example/2.png");

    fake.reply({ action: "savr-image-response", id: "req-2", ok: false, error: "HTTP 403" });
    fake.reply({ action: "savr-image-response", id: "req-1", ok: true, dataUrl: PNG_DATA_URL });

    await expect(first).resolves.toBeInstanceOf(Blob);
    await expect(second).rejects.toThrow("HTTP 403");
  });

  it("times out when the extension never answers", async () => {
    jest.useFakeTimers();
    try {
      const fake = fakeChannel();
      const source = createExtensionImageSource(
        { version: "1.0.0" },
        { channel: fake.channel, newId, timeoutMs: 1000 }
      );

      const pending = source.fetchImage("https://cdn.example/slow.png");
      jest.advanceTimersByTime(1000);

      await expect(pending).rejects.toThrow("Extension did not answer within 1000 ms");
      expect(fake.listenerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ["missing ok flag", { dataUrl: PNG_DATA_URL }],
    ["missing bytes", { ok: true }],
    ["non-image bytes", { ok: true, dataUrl: "data:text/html;base64,PGh0bWw+" }],
  ])("rejects a malformed reply (%s)", async (_name, body) => {
    const fake = fakeChannel();
    const source = createExtensionImageSource({ version: "1.0.0" }, { channel: fake.channel, newId });

    const pending = source.fetchImage("https://cdn.example/a.png");
    fake.reply({ action: "savr-image-response", id: "req-1", ...body });

    await expect(pending).rejects.toThrow(/malformed reply/i);
  });
});

describe("extensionFromMessageEvent", () => {
  const win = { location: { origin: "https://savr.link" } } as unknown as Window;
  const data = { action: "savr-html", source: "extension", extensionVersion: "1.0.0" };

  it("accepts the handshake posted on the app's own window", () => {
    expect(
      extensionFromMessageEvent({ origin: "https://savr.link", source: win, data }, win)
    ).toEqual({ version: "1.0.0" });
  });

  it("ignores a handshake claimed by another origin (e.g. a bookmarklet page)", () => {
    expect(
      extensionFromMessageEvent({ origin: "https://evil.example", source: null, data }, win)
    ).toBeNull();
  });
});

describe("createExtensionImageSource after a timeout", () => {
  it("fails the remaining images fast instead of waiting on each", async () => {
    jest.useFakeTimers();
    try {
      const fake = fakeChannel();
      let id = 0;
      const source = createExtensionImageSource(
        { version: "1.0.0" },
        { channel: fake.channel, newId: () => `req-${++id}`, timeoutMs: 1000 }
      );

      const first = source.fetchImage("https://cdn.example/1.png");
      jest.advanceTimersByTime(1000);
      await expect(first).rejects.toThrow(/did not answer/);

      await expect(source.fetchImage("https://cdn.example/2.png")).rejects.toThrow(
        /stopped answering/
      );
      expect(fake.posted).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("externalCaptureSource", () => {
  const extension = { version: "1.0.0" };

  it("names extension saves apart from bookmarklet saves", () => {
    expect(externalCaptureSource("html", null)).toBe("bookmarklet");
    expect(externalCaptureSource("html", extension)).toBe("extension");
  });

  it("does the same for content a site-specific extractor pulled out", () => {
    expect(externalCaptureSource("raw", null)).toBe("bookmarklet-extracted");
    expect(externalCaptureSource("raw", extension)).toBe("extension-extracted");
  });
});

describe("probeExtension", () => {
  const newId = () => "probe-1";

  it("resolves with the version from the bridge's pong", async () => {
    const fake = fakeChannel();
    const pending = probeExtension({ channel: fake.channel, newId, timeoutMs: 1000 });

    expect(fake.posted).toEqual([{ action: "savr-extension-ping", id: "probe-1" }]);
    // A pong for another probe, or one without a version, is not an answer.
    fake.reply({
      action: "savr-extension-pong",
      id: "other",
      source: "extension",
      extensionVersion: "9.9.9",
    });
    fake.reply({ action: "savr-extension-pong", id: "probe-1", source: "extension" });
    fake.reply({
      action: "savr-extension-pong",
      id: "probe-1",
      source: "extension",
      extensionVersion: "0.1.5",
    });

    await expect(pending).resolves.toEqual({ version: "0.1.5" });
    expect(fake.listenerCount()).toBe(0);
  });

  it("resolves null when no extension answers (not installed, or older than the bridge)", async () => {
    jest.useFakeTimers();
    try {
      const fake = fakeChannel();
      const pending = probeExtension({ channel: fake.channel, newId, timeoutMs: 500 });
      jest.advanceTimersByTime(500);
      await expect(pending).resolves.toBeNull();
      expect(fake.listenerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("createExtensionPageSource", () => {
  const newId = () => "page-1";
  const HTML = "<html><body>café</body></html>";
  const base64 = Buffer.from(HTML, "utf8").toString("base64");

  it("is labelled with the extension version", () => {
    const { channel } = fakeChannel();
    expect(createExtensionPageSource({ version: "0.1.5" }, { channel }).label).toBe(
      "extension 0.1.5"
    );
  });

  it("requests the page and rebuilds a Response from the reply", async () => {
    const fake = fakeChannel();
    const source = createExtensionPageSource({ version: "0.1.5" }, { channel: fake.channel, newId });

    const pending = source.fetchPage("https://news.example/story");
    expect(fake.posted).toEqual([
      { action: "savr-page-request", id: "page-1", url: "https://news.example/story" },
    ]);
    fake.reply({
      action: "savr-page-response",
      id: "page-1",
      ok: true,
      contentType: "text/html; charset=utf-8",
      base64,
    });

    const response = await pending;
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toBe(HTML);
    expect(fake.listenerCount()).toBe(0);
  });

  it("rejects with the extension's error", async () => {
    const fake = fakeChannel();
    const source = createExtensionPageSource({ version: "0.1.5" }, { channel: fake.channel, newId });

    const pending = source.fetchPage("https://news.example/missing");
    fake.reply({ action: "savr-page-response", id: "page-1", ok: false, error: "HTTP 404" });

    await expect(pending).rejects.toThrow("HTTP 404");
  });

  it.each([
    ["missing body", { ok: true, contentType: "text/html" }],
    ["missing content type", { ok: true, base64 }],
    ["body is not base64", { ok: true, contentType: "text/html", base64: "<html>" }],
  ])("rejects a malformed reply (%s)", async (_name, body) => {
    const fake = fakeChannel();
    const source = createExtensionPageSource({ version: "0.1.5" }, { channel: fake.channel, newId });

    const pending = source.fetchPage("https://news.example/story");
    fake.reply({ action: "savr-page-response", id: "page-1", ...body });

    await expect(pending).rejects.toThrow(/malformed reply/i);
  });

  it("times out when the extension never answers", async () => {
    jest.useFakeTimers();
    try {
      const fake = fakeChannel();
      const source = createExtensionPageSource(
        { version: "0.1.5" },
        { channel: fake.channel, newId, timeoutMs: 1000 }
      );
      const pending = source.fetchPage("https://news.example/slow");
      jest.advanceTimersByTime(1000);
      await expect(pending).rejects.toThrow("Extension did not answer within 1000 ms");
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("createExtensionDetector", () => {
  const found = { version: "1.2.3" };

  function setup(answers: (typeof found | null)[]) {
    let clock = 0;
    const probe = jest.fn(async () => answers.shift() ?? null);
    const detect = createExtensionDetector(probe, () => clock, 30_000);
    return { probe, detect, advance: (ms: number) => (clock += ms) };
  }

  it("shares one probe between callers while it is pending", async () => {
    const { probe, detect } = setup([found]);
    const [a, b] = await Promise.all([detect(), detect()]);
    expect(a).toEqual(found);
    expect(b).toEqual(found);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("remembers a found extension", async () => {
    const { probe, detect, advance } = setup([found]);
    await detect();
    advance(10 * 60_000);
    expect(await detect()).toEqual(found);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("reuses a miss for a while, so a save right after the dialog's probe doesn't wait again", async () => {
    const { probe, detect, advance } = setup([null, found]);
    expect(await detect()).toBeNull();
    advance(29_999);
    expect(await detect()).toBeNull();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("asks again once a miss is old (the extension may have been installed since)", async () => {
    const { probe, detect, advance } = setup([null, found]);
    expect(await detect()).toBeNull();
    advance(30_000);
    expect(await detect()).toEqual(found);
    expect(probe).toHaveBeenCalledTimes(2);
  });
});
