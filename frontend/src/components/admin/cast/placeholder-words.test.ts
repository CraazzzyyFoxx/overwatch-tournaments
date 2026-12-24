import { describe, expect, it } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import { CAST_PLACEHOLDERS, type CastPlaceholder } from "@/lib/cast/placeholders";
import { fromWords, toWords } from "./placeholder-words";

describe.each([
  ["ru", ru],
  ["en", en]
])("placeholders by their %s names", (_, messages) => {
  const label = (name: CastPlaceholder) => messages.cast.render.placeholders[name];

  it("come back to the document as they were", () => {
    const text = CAST_PLACEHOLDERS.map((name) => `{${name}}`).join(" - ");
    const words = toWords(text, label);
    expect(words).not.toContain("team_a");
    expect(fromWords(words, label)).toBe(text);
  });

  it("leaves a half-typed name and unknown braces alone", () => {
    const half = `{${label("map").slice(0, -1)}} {GG}`;
    expect(fromWords(half, label)).toBe(half);
  });
});
