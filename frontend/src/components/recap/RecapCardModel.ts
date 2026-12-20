import { formatterFor } from "@/lib/datetime/formatter";
import type {
  RecapAward,
  RecapCard,
  RecapCardKind,
  RecapRole,
  RecapStory
} from "@/types/recap.types";

// The same Moscow calendar day on the Russian poster and in the viewer, in every browser zone.
const recapDate = formatterFor("ru", "UTC");
export function formatAsOf(iso?: string | null): string {
  const day = /^(\d{4}-\d{2}-\d{2})/.exec(iso ?? "")?.[0];
  if (!day) return "";
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(time) ? "" : recapDate.dateTime(time, { dateStyle: "long" });
}

export function recapMapImage(player: RecapStory["player"]): string | null {
  for (const fact of player.facts) {
    if (!fact.map) continue;
    const image = player.arenas.find((arena) => arena.name === fact.map)?.image;
    if (image) return image;
  }
  let best: RecapStory["player"]["arenas"][number] | undefined;
  for (const arena of player.arenas) {
    if (arena.image && (!best || arena.count > best.count)) best = arena;
  }
  return best?.image ?? null;
}

/** The three postcards, in the order they are offered. */
export const RECAP_CARD_KINDS: readonly RecapCardKind[] = ["personal", "awards", "duo"];

export const RECAP_CARD_LABEL: Record<RecapCardKind, string> = {
  personal: "Личная",
  awards: "Награды",
  duo: "Дуэт"
};

const ROLES: readonly RecapRole[] = ["tank", "damage", "support", "flex", "none"];
const PERSONAL_STATS = [
  "tournaments",
  "series",
  "maps",
  "rounds",
  "wins",
  "mix_wins",
  "gold",
  "mvp"
] as const;

/** Server tokens are random URL-safe strings; anything else never reaches a URL or a request path. */
const TOKEN = /^[A-Za-z0-9_-]{8,256}$/;
const MAX_TEXT = 300;
const MAX_AWARDS = 60;
const MAX_NOMINATIONS = 3;
const AS_OF = /^\d{4}-\d{2}-\d{2}$/;

export function isRecapCardToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN.test(value);
}

/** Absolute URL of a published card. `origin` is the page origin, passed in so the helper stays pure. */
export function recapCardUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}/recap/card/${encodeURIComponent(token)}`;
}

export function recapCardFileName(card: Pick<RecapCard, "kind" | "year">): string {
  return `owt-recap-${card.year}-${card.kind}.png`;
}

/** What the canvas announces as its text alternative. */
export function recapCardAlt(card: RecapCard): string {
  const head = `Карточка итогов ${card.year}: ${card.name}`;
  switch (card.kind) {
    case "personal":
      return card.title ? `${head}, ${card.title}` : head;
    case "awards":
      return `${head}, награды: ${card.awards.length}`;
    case "duo":
      return `${head} и ${card.partner.name}, вместе ${card.partner.count}`;
  }
}

/**
 * The cards the story can offer, as the server would snapshot them: a card holds exactly its contract
 * fields and nothing else (no ids, no sibling stats). Awards and duo exist only when there is something on them.
 */
export function buildStoryCards(story: RecapStory): Partial<Record<RecapCardKind, RecapCard>> {
  const { player } = story;

  let hero: { name: string; image?: string | null } | null = null;
  let seconds = -1;
  for (const candidate of player.heroes) {
    if (candidate.seconds > seconds) {
      seconds = candidate.seconds;
      hero = { name: candidate.name, image: candidate.image ?? null };
    }
  }

  const base = {
    year: story.year,
    scope: story.scope.name,
    name: player.name,
    asOf: story.asOf,
    role: player.role,
    hero,
    mapImage: recapMapImage(player)
  };

  const stats = Object.fromEntries(
    ([...PERSONAL_STATS, "podiums", "mixes"] as const).map((key) => [key, player.stats[key]])
  ) as Extract<RecapCard, { kind: "personal" }>["stats"];

  const cards: Partial<Record<RecapCardKind, RecapCard>> = {
    personal: {
      ...base,
      kind: "personal",
      title: player.title.name,
      titleDetail: player.title.detail,
      nominations: player.awards
        .slice(0, MAX_NOMINATIONS)
        .map(({ name, rarity }) => ({ name, rarity })),
      stats
    }
  };
  if (player.awards.length > 0) {
    cards.awards = {
      ...base,
      kind: "awards",
      awards: player.awards.map(({ name, detail, recipients, rarity }) => ({
        name,
        detail,
        recipients,
        rarity
      }))
    };
  }
  if (player.partner) {
    const { name, count, wins } = player.partner;
    cards.duo = { ...base, kind: "duo", partner: { name, count, wins } };
  }
  return cards;
}

// ─── Parsing an untrusted card (the public page) ──────────────────────────────

type Raw = Record<string, unknown>;

const isRecord = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === "string" ? Array.from(value).slice(0, MAX_TEXT).join("") : null;
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

function parseAward(value: unknown): RecapAward | null {
  if (!isRecord(value)) return null;
  const name = text(value.name);
  const detail = text(value.detail);
  const recipients = count(value.recipients);
  const rarity = text(value.rarity);
  return name === null || detail === null || recipients === null || rarity === null
    ? null
    : { name, detail, recipients, rarity };
}

type Hero = { name: string; image?: string | null };
type Extras = { asOf?: string; mapImage?: string | null; hero?: Hero | null; role?: RecapRole };

/** Fields every kind may carry. A card published before they existed lacks them; a mistyped one is rejected. */
function parseExtras(raw: Raw): Extras | null {
  const extras: Extras = {};
  if (raw.asOf !== undefined) {
    if (typeof raw.asOf !== "string" || !AS_OF.test(raw.asOf)) return null;
    extras.asOf = raw.asOf;
  }
  if (raw.mapImage !== undefined) {
    if (raw.mapImage === null || typeof raw.mapImage === "string") extras.mapImage = raw.mapImage;
    else return null;
  }
  if (raw.role !== undefined && raw.role !== null) {
    const role = ROLES.find((candidate) => candidate === raw.role);
    if (!role) return null;
    extras.role = role;
  }
  if (raw.hero !== undefined) {
    if (raw.hero === null) extras.hero = null;
    else {
      if (!isRecord(raw.hero)) return null;
      const heroName = text(raw.hero.name);
      if (heroName === null) return null;
      const image = raw.hero.image;
      if (image !== undefined && image !== null && typeof image !== "string") return null;
      extras.hero = image === undefined ? { name: heroName } : { name: heroName, image };
    }
  }
  return extras;
}

/**
 * A public card, validated against the contract. The page serves whatever the API answered, so a malformed
 * or extended body is not drawn: unknown fields are dropped, a missing or mistyped one rejects the card.
 */
export function parseRecapCard(raw: unknown): RecapCard | null {
  if (!isRecord(raw)) return null;
  const year = raw.year;
  const scope = text(raw.scope);
  const name = text(raw.name);
  if (typeof year !== "number" || !Number.isInteger(year) || year < 1900 || year > 3000)
    return null;
  if (scope === null || name === null) return null;
  const extras = parseExtras(raw);
  if (!extras) return null;
  const base = { year, scope, name, ...extras };

  switch (raw.kind) {
    case "personal": {
      const title = text(raw.title);
      const { role } = extras;
      if (title === null || !role || !isRecord(raw.stats)) return null;
      const stats: Record<string, number> = {};
      for (const key of PERSONAL_STATS) {
        const value = count(raw.stats[key]);
        if (value === null) return null;
        stats[key] = value;
      }
      for (const key of ["podiums", "mixes"]) {
        if (raw.stats[key] === undefined) continue;
        const value = count(raw.stats[key]);
        if (value === null) return null;
        stats[key] = value;
      }
      const card: Extract<RecapCard, { kind: "personal" }> = {
        ...base,
        kind: "personal",
        title,
        role,
        hero: extras.hero ?? null,
        stats: stats as Extract<RecapCard, { kind: "personal" }>["stats"]
      };
      if (raw.titleDetail !== undefined) {
        const detail = text(raw.titleDetail);
        if (detail === null) return null;
        card.titleDetail = detail;
      }
      if (raw.nominations !== undefined) {
        if (!Array.isArray(raw.nominations)) return null;
        const nominations = [];
        for (const item of raw.nominations.slice(0, MAX_NOMINATIONS)) {
          const nomination = isRecord(item) && { name: text(item.name), rarity: text(item.rarity) };
          if (!nomination || nomination.name === null || nomination.rarity === null) return null;
          nominations.push({ name: nomination.name, rarity: nomination.rarity });
        }
        card.nominations = nominations;
      }
      return card;
    }
    case "awards": {
      if (!Array.isArray(raw.awards) || raw.awards.length > MAX_AWARDS) return null;
      const awards = raw.awards.map(parseAward);
      return awards.every((award): award is RecapAward => award !== null)
        ? { ...base, kind: "awards", awards }
        : null;
    }
    case "duo": {
      if (!isRecord(raw.partner)) return null;
      const partnerName = text(raw.partner.name);
      const partnerCount = count(raw.partner.count);
      const wins = count(raw.partner.wins);
      if (partnerName === null || partnerCount === null || wins === null) return null;
      return { ...base, kind: "duo", partner: { name: partnerName, count: partnerCount, wins } };
    }
    default:
      return null;
  }
}
