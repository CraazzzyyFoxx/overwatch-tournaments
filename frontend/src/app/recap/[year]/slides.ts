import type {
  RecapAward,
  RecapCommunity,
  RecapRole,
  RecapStats,
  RecapStory
} from "@/types/recap.types";

import { rarityTier } from "./format";

const CHAPTERS = {
  intro: "Обложка",
  title: "Титул",
  fact: "Факты",
  awards: "Номинации",
  hero: "Герои",
  arena: "Карты",
  numbers: "Цифры",
  combat: "Бой",
  people: "Рядом",
  finale: "Карточка",
  "c-intro": "Обложка",
  "c-numbers": "Цифры",
  "c-hero": "Герои",
  "c-arena": "Карты",
  "c-records": "Рекорды",
  "c-final": "Финал",
  "c-rare": "Редкие награды",
  "c-finale": "Поделиться"
};

export type Slide = {
  kind: keyof typeof CHAPTERS;
  label: string;
  manual: boolean;
  duration: number;
};

const slide = (kind: Slide["kind"], duration = 8000): Slide => ({
  kind,
  label: CHAPTERS[kind],
  manual: duration === 0,
  duration: duration || 8000
});

export type StatKey = keyof RecapStats;

/** What a role is judged by, biggest contribution first. The combat slide adds K/D after these. */
export const COMBAT_LEAD: Record<RecapRole, readonly StatKey[]> = {
  damage: ["hero_damage_dealt", "eliminations", "solo_kills"],
  tank: ["damage_blocked", "hero_damage_dealt", "eliminations"],
  support: ["healing_dealt", "hero_damage_dealt", "defensive_assists"],
  flex: ["hero_damage_dealt", "healing_dealt", "eliminations"],
  none: ["hero_damage_dealt", "healing_dealt", "eliminations"]
};

/** The award worth a reveal: the least common one above "common". Ties keep the server's order. */
export function rarestAward<T extends Pick<RecapAward, "recipients" | "rarity">>(
  awards: readonly T[]
): T | null {
  let best: T | null = null;
  for (const award of awards) {
    if (rarityTier(award.rarity) === "common") continue;
    if (best === null || award.recipients < best.recipients) best = award;
  }
  return best;
}

export function sortedHeroes<T extends { seconds: number }>(heroes: readonly T[]): T[] {
  return [...heroes].sort((a, b) => b.seconds - a.seconds);
}

/** Only the chapters the data can honestly fill. */
export function personalSlides(story: RecapStory): Slide[] {
  const { player } = story;
  const { stats } = player;
  const slides = [slide("intro"), slide("title")];
  if (player.facts.length || player.bestMatch) slides.push(slide("fact", 12000));
  if (player.awards.length) slides.push(slide("awards", rarestAward(player.awards) ? 0 : 12000));
  if (player.heroes.length) slides.push(slide("hero"));
  if (player.arenas.length || player.bestArena) slides.push(slide("arena"));
  if (Object.values(stats).some((n) => (n ?? 0) > 0)) slides.push(slide("numbers", 16000));
  if (stats.maps > 0 || player.comparison) slides.push(slide("combat", 16000));
  if (player.partner || player.rival || stats.teammates || stats.opponents)
    slides.push(slide("people"));
  slides.push(slide("finale", 0));
  return slides;
}

/** Snapshots built before the community rankings existed carry only the leader. */
export const communityHeroes = (c: RecapCommunity) =>
  sortedHeroes(c.topHeroes ?? (c.hero ? [c.hero] : []));
export const communityArenas = (c: RecapCommunity) =>
  [...(c.topArenas ?? (c.arena ? [c.arena] : []))].sort((a, b) => b.count - a.count);

export function communitySlides(community: RecapCommunity): Slide[] {
  const slides = [slide("c-intro")];
  if (community.players + community.tournaments + community.mixes + community.maps > 0) {
    slides.push(slide("c-numbers", 12000));
  }
  if (communityHeroes(community).length) slides.push(slide("c-hero"));
  if (communityArenas(community).length) slides.push(slide("c-arena"));
  if (community.records.length > 0) slides.push(slide("c-records", 12000));
  if (community.final) slides.push(slide("c-final"));
  if (rarestAward(community.rare)) slides.push(slide("c-rare", 0));
  slides.push(slide("c-finale", 0));
  return slides;
}
