import { storedByteLength } from "./byteLength";

describe("storedByteLength", () => {
  it.each([
    ["ASCII (base64 bodies)", "data:image/png;base64,QUJD"],
    ["2-byte characters", "café"],
    ["3-byte characters", "€ and 日本"],
    ["4-byte characters (surrogate pairs)", "emoji 😀 and 𝄞"],
    ["a lone surrogate (encoded as U+FFFD)", "a\ud800b"],
    ["empty", ""],
  ])("matches the UTF-8 size of %s", (_kind, text) => {
    expect(storedByteLength(text)).toBe(Buffer.byteLength(text, "utf8"));
  });

  it("measures binary bodies by their bytes", () => {
    expect(storedByteLength(new ArrayBuffer(12))).toBe(12);
    expect(storedByteLength(new Uint8Array(5))).toBe(5);
  });

  it("counts anything else as empty", () => {
    expect(storedByteLength(null)).toBe(0);
    expect(storedByteLength({})).toBe(0);
  });
});
