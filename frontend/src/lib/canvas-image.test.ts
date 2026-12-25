import { describe, expect, it } from "vitest";

import { safeImageUrl } from "./canvas-image";

describe("safeImageUrl", () => {
  it("lets through http(s) URLs and same-origin paths", () => {
    expect(safeImageUrl("https://cdn.example.org/h/a.png")).toBe("https://cdn.example.org/h/a.png");
    expect(safeImageUrl("/media/a.png")).toBe("/media/a.png");
  });

  it.each([
    ["data URL", "data:image/png;base64,AAAA"],
    ["blob URL", "blob:https://example.org/1"],
    ["javascript URL", "javascript:alert(1)"],
    ["protocol-relative URL", "//evil.example/a.png"],
    ["URL with credentials", "https://user:pw@cdn.example.org/a.png"],
    ["relative path without a base", "a.png"],
    ["empty string", "  "],
    ["too long", `https://e.org/${"a".repeat(3000)}`]
  ])("refuses %s", (_label, src) => {
    expect(safeImageUrl(src)).toBeNull();
  });

  it("refuses a missing URL", () => {
    expect(safeImageUrl(null)).toBeNull();
    expect(safeImageUrl(undefined)).toBeNull();
  });
});
