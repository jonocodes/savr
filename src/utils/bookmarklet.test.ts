import { withSavrOrigin } from "./bookmarklet";

describe("withSavrOrigin", () => {
  const origin = "https://savr.example";

  it.each([
    ["double quotes", 'const e="__SAVR_ORIGIN__";open(e+"/?x")'],
    ["single quotes", "const e='__SAVR_ORIGIN__';open(e+'/?x')"],
    ["a template literal (Vite 8's minifier)", "const e=`__SAVR_ORIGIN__`;open(e+`/?x`)"],
  ])("substitutes the origin in %s", (_style, source) => {
    const out = withSavrOrigin(source, origin);
    expect(out).toContain(`const e="${origin}"`);
    expect(out).not.toContain("__SAVR_ORIGIN__");
  });

  it("refuses a source without the placeholder", () => {
    expect(() => withSavrOrigin("open('/')", origin)).toThrow(/placeholder/);
  });
});
