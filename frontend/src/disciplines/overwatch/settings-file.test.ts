import { describe, expect, it } from "vitest";

import { OVERWATCH_LINE, overwatchMargin, withOverwatchMargin } from "./settings-file";

const VALUE = '"0.500000"';
const crlf = (...lines: string[]) => lines.join("\r\n");
const lower = (text: string) => withOverwatchMargin(text, VALUE);

describe("the margin in the game's settings", () => {
  it("is added to its section, and nothing else moves", () => {
    const file = crlf("[Sound.3]", 'Volume = "50"', "", "[Render.13]", 'Width  =  "1920"', "", "[Social.1]", 'A="1"', "");
    expect(lower(file)).toBe(file.replace("[Render.13]\r\n", `[Render.13]\r\n${OVERWATCH_LINE}\r\n`));
    expect(withOverwatchMargin(lower(file), null)).toBe(file);
  });

  it("is replaced in place, however the key and the section are written", () => {
    expect(lower('[ render.13 ]\n\tbroadcastmargintop="0.1" \nB = "2"')).toBe(
      '[ render.13 ]\n\tbroadcastmargintop="0.500000" \nB = "2"'
    );
  });

  it("is not looked for in another section", () => {
    const file = '[Render.14]\nBroadcastMarginTop = "0.1"\n[Render.13]\nA = "1"\n[Other.1]\nBroadcastMarginTop = "0.2"\n';
    expect(overwatchMargin(file)).toBeNull();
    expect(withOverwatchMargin(file, null)).toBe(file);
    expect(lower(file)).toBe(file.replace("[Render.13]\n", `[Render.13]\n${OVERWATCH_LINE}\n`));
  });

  it("is not mistaken for a longer key", () => {
    const file = '[Render.13]\nBroadcastMarginTopMax = "0.1"\nOldBroadcastMarginTop = "0.2"\n';
    expect(withOverwatchMargin(file, null)).toBe(file);
  });

  it("stays once when the file has it twice", () => {
    const file = '[Render.13]\nBroadcastMarginTop = "0.1"\nA = "1"\nBroadcastMarginTop = "0.2"\n';
    expect(lower(file)).toBe(`[Render.13]\n${OVERWATCH_LINE}\nA = "1"\n`);
    expect(withOverwatchMargin(file, null)).toBe('[Render.13]\nA = "1"\n');
  });

  it("brings its section along when the file has none", () => {
    expect(lower('[A.1]\r\nB = "1"\r\n')).toBe(`[A.1]\r\nB = "1"\r\n[Render.13]\r\n${OVERWATCH_LINE}\r\n`);
    expect(lower('[A.1]\nB = "1"')).toBe(`[A.1]\nB = "1"\n[Render.13]\n${OVERWATCH_LINE}`);
    expect(lower("")).toBe(`[Render.13]\r\n${OVERWATCH_LINE}`);
  });

  it("keeps a BOM and a missing last line end", () => {
    const file = '\uFEFF[Render.13]\r\nA = "1"';
    expect(lower(file)).toBe(`\uFEFF[Render.13]\r\n${OVERWATCH_LINE}\r\nA = "1"`);
    const last = `\uFEFF[Render.13]\r\nA = "1"\r\n${OVERWATCH_LINE}`;
    expect(withOverwatchMargin(last, null)).toBe(file);
    expect(withOverwatchMargin(lower("[Render.13]"), null)).toBe("[Render.13]");
  });

  it("keeps to its own line when the value is empty", () => {
    for (const end of ["\r\n", "\n", "\r"]) {
      const file = `[Render.13]${end}BroadcastMarginTop =${end}Width = "1920"${end}`;
      expect(lower(file)).toBe(file.replace("Top =", `Top =${VALUE}`));
    }
  });

  it("does not touch a file that is right already", () => {
    const file = '[Render.13]\nBroadcastMarginTop="0.500000"\n';
    expect(lower(file)).toBe(file);
  });
});
