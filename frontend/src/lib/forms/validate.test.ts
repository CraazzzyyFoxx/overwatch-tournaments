import { describe, expect, it } from "vitest";

import type { FormErrorCode, Translate } from "@/lib/forms/form-errors";
import { normalizeAnswerText, validateAnswer } from "@/lib/forms/validate";
import type { FormField } from "@/types/forms.types";

/**
 * The client mirrors the server's GENERIC rules only, so these cases are the
 * ones a user must not have to round-trip to learn: a blank required answer, a
 * malformed handle, an option that is not on the list.
 */

/** Echoes the code, so an assertion names the rule that fired. */
const t: Translate = (key: FormErrorCode) => key;

function field(overrides: Partial<FormField> & Pick<FormField, "key" | "kind">): FormField {
  return {
    required: false,
    visibility: "public",
    params: {},
    ...overrides,
  };
}

describe("validateAnswer — required", () => {
  it("refuses an unchecked required checkbox, not merely a missing one", () => {
    const rules = field({ key: "tos", kind: "checkbox", required: true });
    expect(validateAnswer(rules, false, t)).toBe("required");
    expect(validateAnswer(rules, undefined, t)).toBe("required");
    expect(validateAnswer(rules, true, t)).toBeNull();
  });

  it("lets an optional field be blank in every empty shape", () => {
    const rules = field({ key: "notes", kind: "text" });
    for (const value of [null, undefined, "", [], false]) {
      expect(validateAnswer(rules, value, t)).toBeNull();
    }
  });

  it("refuses a blank required answer before looking at its format", () => {
    expect(validateAnswer(field({ key: "notes", kind: "text", required: true }), "", t)).toBe(
      "required",
    );
  });
});

describe("validateAnswer — patterns", () => {
  const discord = field({ key: "identity_discord", kind: "builtin" });

  it("applies the server's default pattern when the field declares none", () => {
    expect(validateAnswer(discord, "good_name.1", t)).toBeNull();
    expect(validateAnswer(discord, "Bad Name!", t)).toBe("invalid_format");
  });

  it("matches the whole answer, never a substring", () => {
    // `^https?://.+$` is anchored, but `([^#]{2,12}#[0-9]{4,})` is not: Python
    // matches it with `fullmatch`, so trailing junk must still be rejected.
    const battleTag = field({ key: "identity_battlenet", kind: "builtin" });
    expect(validateAnswer(battleTag, ["Player#1234"], t)).toBeNull();
    expect(validateAnswer(battleTag, ["Player#1234 and more"], t)).toBe("invalid_format");
  });

  it("matches a BattleTag in its canonical form, spacing and all", () => {
    // A BattleTag pasted out of a chat client arrives as "Player # 1234"; the
    // server normalizes the `#` spacing away before matching and accepts it, so
    // refusing it here would block a submission the server would have taken.
    const battleTag = field({ key: "identity_battlenet", kind: "builtin" });
    expect(validateAnswer(battleTag, ["Player # 1234"], t)).toBeNull();
    expect(validateAnswer(battleTag, ["  PLAYER#1234  "], t)).toBeNull();
  });

  it("checks every handle of an identity answer, each in canonical form", () => {
    const battleTag = field({ key: "identity_battlenet", kind: "builtin" });
    expect(validateAnswer(battleTag, ["Main#1111", "Alt#2222"], t)).toBeNull();
    expect(validateAnswer(battleTag, ["Main #1111", "Alt# 2222"], t)).toBeNull();
    expect(validateAnswer(battleTag, ["Main#1111", "nope"], t)).toBe("invalid_format");
  });

  it("casefolds an identity handle before matching, like the server", () => {
    // `[a-z0-9_.]` may be written lowercase-only precisely because the value is
    // already casefolded by the time the pattern runs.
    expect(validateAnswer(discord, "CoolGuy", t)).toBeNull();
    expect(validateAnswer(discord, " CoolGuy ", t)).toBeNull();
  });

  it("does NOT casefold anything else: only trims", () => {
    // The server runs a custom field's answer through `_coerce_text` (trim) and
    // matches that, so an organizer's uppercase grammar stays meaningful.
    const rules = field({ key: "invite_code", kind: "text", validation: { regex: "^[A-Z]+$" } });
    expect(validateAnswer(rules, " ABC ", t)).toBeNull();
    expect(validateAnswer(rules, "abc", t)).toBe("invalid_format");
  });

  it("prefers the field's own error_message over the generic one", () => {
    const rules = field({
      key: "identity_discord",
      kind: "builtin",
      validation: { error_message: "Discord handles have no spaces." },
    });
    expect(validateAnswer(rules, "Bad Name!", t)).toBe("Discord handles have no spaces.");
  });

  it("applies an explicit regex on top of the account's own format", () => {
    const rules = field({
      key: "identity_discord",
      kind: "builtin",
      validation: { regex: String.raw`^[a-z]{3}$` },
    });
    expect(validateAnswer(rules, "abc", t)).toBeNull();
    // Passes the DEFAULT discord pattern, so only the organizer's can reject it.
    expect(validateAnswer(rules, "abcd", t)).toBe("invalid_format");

    const loose = field({
      key: "identity_discord",
      kind: "builtin",
      validation: { regex: ".*", error_message: "Team accounts only" },
    });
    expect(validateAnswer(loose, "abcd", t)).toBeNull();
    // Meets the organizer's regex, so their message would explain nothing.
    expect(validateAnswer(loose, "Bad Name!", t)).toBe("invalid_format");
  });

  it("replaces the default of a link with an explicit regex", () => {
    const site = field({ key: "site", kind: "url", validation: { regex: String.raw`example\.org/.+` } });
    expect(validateAnswer(site, "example.org/me", t)).toBeNull();
  });

  it("stays silent when the stored regex cannot compile", () => {
    const rules = field({ key: "q", kind: "text", validation: { regex: "([unclosed" } });
    expect(validateAnswer(rules, "anything", t)).toBeNull();
  });
});

describe("Riot ID grammar", () => {
  it.each([
    ["Faker#KR1", true],
    ["Hide on bush#KR1", true],
    ["  Hide on bush # KR1 ", true],
    ["Abc#123", true],
    ["1234567890123456#ABCDE", true],
    ["ab#KR1", false],
    ["12345678901234567#KR1", false],
    ["Name#TOOLONG", false],
    ["Name#KR", false],
    ["Name#K_1", false],
    ["Name#K#1", false],
    ["Name", false]
  ])("validates %s after normalization", (handle, valid) => {
    const riot = field({ key: "identity_riot", kind: "builtin", required: true });
    expect(validateAnswer(riot, [handle], t)).toBe(valid ? null : "invalid_format");
  });

  it("stores display casing and distinguishes names by their inner spaces", () => {
    const riot = field({ key: "identity_riot", kind: "builtin" });
    expect(normalizeAnswerText(riot, "  Hide On Bush # KR1 ")).toBe("Hide On Bush#KR1");
    expect(validateAnswer(riot, ["Hide On Bush#KR1", "hide on bush # kr1"], t)).toBeNull();
    expect(validateAnswer(riot, ["Hide On Bush#KR1", "HideOnBush#KR1"], t)).toBe("too_many");
  });
});

describe("Marvel Rivals UID grammar", () => {
  it.each([
    ["123456789", true],
    ["  2000123456 ", true],
    ["12a456", false],
    ["123 456", false],
    ["１２３", false],
    ["123456789012345678901", false]
  ])("validates %s after normalization", (handle, valid) => {
    const uid = field({ key: "identity_marvel_rivals", kind: "builtin", required: true });
    expect(validateAnswer(uid, [handle], t)).toBe(valid ? null : "invalid_format");
  });
});

describe("validateAnswer — kinds", () => {
  it("refuses a value that is not one of the options", () => {
    const rules = field({ key: "server", kind: "select", options: ["eu", "na"] });
    expect(validateAnswer(rules, "eu", t)).toBeNull();
    expect(validateAnswer(rules, "asia", t)).toBe("invalid_option");
  });

  it("refuses a multi-select holding anything unlisted", () => {
    const rules = field({ key: "days", kind: "multi_select", options: ["mon", "tue"] });
    expect(validateAnswer(rules, ["mon", "tue"], t)).toBeNull();
    expect(validateAnswer(rules, ["mon", "sun"], t)).toBe("invalid_option");
  });

  it("accepts a human-typed number, including the Russian decimal separator", () => {
    const rules = field({ key: "age", kind: "number" });
    expect(validateAnswer(rules, "18", t)).toBeNull();
    expect(validateAnswer(rules, "1,5", t)).toBeNull();
    expect(validateAnswer(rules, 18, t)).toBeNull();
    expect(validateAnswer(rules, "eighteen", t)).toBe("invalid_type");
  });

  it("accepts only a real ISO date", () => {
    const rules = field({ key: "born", kind: "date" });
    expect(validateAnswer(rules, "2026-02-28", t)).toBeNull();
    expect(validateAnswer(rules, "2026-02-31", t)).toBe("invalid_type");
    expect(validateAnswer(rules, "28.02.2026", t)).toBe("invalid_type");
  });

  it("applies the url default pattern by kind", () => {
    const rules = field({ key: "vod", kind: "url" });
    expect(validateAnswer(rules, "https://twitch.tv/x", t)).toBeNull();
    expect(validateAnswer(rules, "twitch.tv/x", t)).toBe("invalid_format");
  });

  it("reads an all-blank role_ranks block as no answer, and checks role and rank", () => {
    const rules = field({ key: "peak_rank", kind: "role_ranks", required: true });
    expect(validateAnswer(rules, { tank: "3200", support: 2915 }, t)).toBeNull();
    // The renderer deletes a blank rank, so an untouched block arrives as `{}`.
    expect(validateAnswer(rules, {}, t)).toBe("required");
    expect(validateAnswer(field({ key: "peak_rank", kind: "role_ranks" }), {}, t)).toBeNull();
    // The owner game's role codes judge which roles may be rated; without them the server is the only judge.
    expect(validateAnswer(rules, { healer: "3200" }, t, undefined, ["tank", "damage", "support"])).toBe("invalid_option");
    expect(validateAnswer(rules, { healer: "3200" }, t)).toBeNull();
    expect(validateAnswer(rules, { tank: "3200.5" }, t)).toBe("invalid_type");
    expect(validateAnswer(rules, "3200", t)).toBe("invalid_type");
  });

  it("wants a rank on every role the registration declares, and only those", () => {
    const rules = field({ key: "peak_rank", kind: "role_ranks", required: true });
    const answers = {
      roles: [{ role: "tank", is_primary: true }, { role: "support", is_primary: false }],
    };
    expect(validateAnswer(rules, { tank: 3200 }, t, answers)).toBe("required");
    expect(validateAnswer(rules, { tank: 3200, support: 2915 }, t, answers)).toBeNull();
    // A rank on a role nobody signed up for is extra information, not an error.
    expect(validateAnswer(rules, { tank: 3200, support: 2915, damage: 4100 }, t, answers)).toBeNull();
    // Not required: the declaration asks for nothing.
    expect(validateAnswer(field({ key: "peak_rank", kind: "role_ranks" }), { tank: 3200 }, t, answers)).toBeNull();
  });
});

describe("normalizeAnswerText", () => {
  const battleTag = field({ key: "identity_battlenet", kind: "builtin" });

  it("stores a handle in display form: trimmed, casing kept", () => {
    // `display_social_handle`: a BattleTag additionally loses the spacing a
    // human types around the `#`, because that spacing is not part of the tag.
    expect(normalizeAnswerText(battleTag, "  Player # 1234 ")).toBe("Player#1234");
    expect(normalizeAnswerText(battleTag, " PLAYER#1234 ")).toBe("PLAYER#1234");
  });

  it("keeps the casing of a non-game identity too", () => {
    const discord = field({ key: "identity_discord", kind: "builtin" });
    expect(normalizeAnswerText(discord, " CoolGuy ")).toBe("CoolGuy");
  });

  it("only trims everything else", () => {
    const custom = field({ key: "invite_code", kind: "text" });
    expect(normalizeAnswerText(custom, "  ABC 123  ")).toBe("ABC 123");
  });

  it("splits storage from matching: casing survives, the pattern still matches", () => {
    // The whole contract in one place. The pattern side casefolds so the answer
    // is accepted; the storage side does not, so what is submitted is what the
    // server would have kept for the same raw input.
    const discord = field({ key: "identity_discord", kind: "builtin" });
    expect(validateAnswer(discord, ["CoolGuy"], t)).toBeNull();
    expect(normalizeAnswerText(discord, "CoolGuy")).toBe("CoolGuy");
  });
});

describe("validateAnswer — identity ceiling", () => {
  it("refuses more handles than the field allows, counting distinct ones", () => {
    const battleTag = field({ key: "identity_battlenet", kind: "builtin" });
    // Battle.net's default is five handles.
    const five = ["Aa#1111", "Bb#2222", "Cc#3333", "Dd#4444", "Ee#5555"];
    expect(validateAnswer(battleTag, five, t)).toBeNull();
    expect(validateAnswer(battleTag, [...five, "Ff#6666"], t)).toBe("too_many");
    // Duplicates by the provider's own rule are dropped server-side, so they
    // never push an answer over the ceiling.
    expect(validateAnswer(battleTag, [...five, "aa # 1111"], t)).toBeNull();
  });

  it("honours the organizer's own max_count, and one handle by default elsewhere", () => {
    const twoTags = field({
      key: "identity_battlenet",
      kind: "builtin",
      params: { max_count: 2 },
    });
    expect(validateAnswer(twoTags, ["Aa#1111", "Bb#2222"], t)).toBeNull();
    expect(validateAnswer(twoTags, ["Aa#1111", "Bb#2222", "Cc#3333"], t)).toBe("too_many");

    const discord = field({ key: "identity_discord", kind: "builtin" });
    expect(validateAnswer(discord, ["one"], t)).toBeNull();
    expect(validateAnswer(discord, ["one", "two"], t)).toBe("too_many");
  });
});
