import { describe, expect, it } from "vitest";

import { communityStory, richPlayer, stats, story } from "./fixtures";
import { communitySlides, personalSlides, rarestAward } from "./slides";

const ids = (slides: Array<{ kind: string }>) => slides.map((slide) => slide.kind);

describe("personal story", () => {
  it("keeps only the chapters the data can fill", () => {
    const empty = personalSlides(story());
    expect(ids(empty)).toEqual(["intro", "title", "finale"]);
  });

  it("groups facts and statistics without losing the manual reveal or finale", () => {
    const slides = personalSlides(story(richPlayer()));
    expect(ids(slides)).toEqual([
      "intro",
      "title",
      "fact",
      "awards",
      "hero",
      "numbers",
      "combat",
      "people",
      "finale"
    ]);
    expect(slides.at(-1)?.manual).toBe(true);
    expect(slides.find((slide) => slide.kind === "awards")?.manual).toBe(true);
  });

  it("offers a reveal only for an award that is actually rare", () => {
    const common = [{ name: "Участник", detail: "", recipients: 90, rarity: "Обычная" }];
    expect(personalSlides(story({ awards: common })).find((s) => s.kind === "awards")?.manual).toBe(
      false
    );
    expect(rarestAward(common)).toBeNull();
  });

  it("keeps the fact and combat chapters when a match or comparison is their only content", () => {
    const player = {
      ...richPlayer(),
      facts: [],
      stats: stats(),
      arenas: [{ name: "Ilios", count: 2 }],
      bestMatch: {
        id: "31",
        arena: "Ilios",
        metric: "Лечение",
        value: "12 000",
        detail: "В финале"
      },
      comparison: { metric: "Лечение", role: "Поддержка", player: 300, average: 200, peers: 14 }
    };
    expect(ids(personalSlides(story(player)))).toEqual([
      "intro",
      "title",
      "fact",
      "awards",
      "hero",
      "arena",
      "combat",
      "people",
      "finale"
    ]);
  });

  it("reveals the least common award and breaks ties by the server's order", () => {
    const awards = [
      { name: "A", detail: "", recipients: 9, rarity: "Эпическая" },
      { name: "B", detail: "", recipients: 2, rarity: "Редкая" },
      { name: "C", detail: "", recipients: 2, rarity: "Мифическая" }
    ];
    expect(rarestAward(awards)?.name).toBe("B");
  });

  it("adds the combat chapter only for a player with match logs", () => {
    expect(ids(personalSlides(story({ stats: stats({ tournaments: 1 }) })))).not.toContain(
      "combat"
    );
    expect(ids(personalSlides(story({ stats: stats({ tournaments: 1, maps: 3 }) })))).toEqual([
      "intro",
      "title",
      "numbers",
      "combat",
      "finale"
    ]);
  });
});

describe("community story", () => {
  it("includes every chapter it has data for and ends on the share slide", () => {
    expect(ids(communitySlides(communityStory().community))).toEqual([
      "c-intro",
      "c-numbers",
      "c-hero",
      "c-arena",
      "c-records",
      "c-final",
      "c-rare",
      "c-finale"
    ]);
  });

  it("drops chapters that have nothing to say", () => {
    const bare = communityStory({
      hero: null,
      arena: null,
      records: [],
      final: null,
      rare: []
    }).community;
    expect(ids(communitySlides(bare))).toEqual(["c-intro", "c-numbers", "c-finale"]);
  });
});
