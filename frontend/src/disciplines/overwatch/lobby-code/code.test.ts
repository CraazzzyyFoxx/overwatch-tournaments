import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { lobbyCode } from "./code";
import generated from "./lobby-code.generated.json";

describe("the lobby code", () => {
  it("is generated from the source as it stands", () => {
    const source = readFileSync(join(import.meta.dirname, "owt.opy"));
    expect(generated.source_sha256, "run `bun run gen:lobby-code`").toBe(
      createHash("sha256").update(source).digest("hex")
    );
  });

  it.each([
    ["ru-RU", "Илиос", "Непал"],
    ["en-US", "Ilios", "Nepal"]
  ] as const)("carries the match and its map in %s", (language, map, other) => {
    const { text, mapSet } = lobbyCode(language, 8053, "Ilios");
    expect(mapSet).toBe(true);
    expect(text.split(",owt_match,")).toHaveLength(2);
    expect(text).toMatch(/,owt_match,[^\n]*,1,8053"/);
    expect(text).toMatch(new RegExp(`^\\t+${map}$`, "m"));
    expect(text).not.toContain(other);
    expect(text).not.toMatch(/1234567|\{\{/);
  });

  it.each(["King’s Row", "Esperança", "Watchpoint: Gibraltar", "Circuit Royal", "Aatlis"])(
    "knows %s the way the catalog writes it",
    (map) => {
      expect(lobbyCode("ru-RU", 1, map).mapSet).toBe(true);
      expect(lobbyCode("en-US", 1, map).mapSet).toBe(true);
    }
  );

  it.each([null, "A map of tomorrow", "constructor"])("plays every map when the map is %s", (map) => {
    const { text, mapSet } = lobbyCode("en-US", 8053, map);
    expect(mapSet).toBe(false);
    expect(text).toContain("Control\n");
    expect(text).toContain("Escort\n");
    expect(text).not.toMatch(/enabled maps|\{\{/);
  });
});
