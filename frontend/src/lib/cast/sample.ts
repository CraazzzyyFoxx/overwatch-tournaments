import { buildLayout } from "@/components/bracket/layout";
import type { CastData, CastPlayer, CastTeam } from "@/hooks/cast/useCastData";
import type { BracketRoundLabelFormatter } from "@/hooks/useBracketRoundLabel";
import type { BracketMatch } from "@/lib/bracket/view";
import { castColorsClash } from "@/lib/cast/palette";
import type { CastTranslator } from "@/lib/cast/placeholders";
import { sampleDraft } from "@/lib/cast/sample-draft";
import { sampleResult } from "@/lib/cast/sample-result";
import type { CastGame, CastHero } from "@/lib/cast/series";
import { characterClass } from "@/lib/catalog/attrs";
import { getTierForRank } from "@/lib/divisions/grid";
import { registrationRoles, rolePresentation } from "@/lib/roster/ontology";
import type { CastSide } from "@/types/cast.types";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { DisciplineMetadata } from "@/types/discipline.types";
import type { DivisionGridVersion, Workspace } from "@/types/workspace.types";

interface SampleInput {
  workspace: Workspace | null;
  /** The community's, its own or its logo's. */
  color: string | null;
  maps: readonly CatalogEntityRead[];
  heroes: readonly CatalogEntityRead[];
  metadata: DisciplineMetadata | null;
  grid: DivisionGridVersion | null;
  /** When both sample clocks, the break and the ban, run out. */
  until: number;
  t: CastTranslator;
  roundLabel: BracketRoundLabelFormatter;
}

const TEAMS = ["Comet", "Falcon", "Pixel", "Mirage", "Nova", "Ember", "Quartz", "Drift"];
const NAMES: Record<CastSide, string[]> = {
  a: ["Comet", "Vesper", "Lumen", "Harbor", "Tinder"],
  b: ["Falcon", "Marlow", "Sable", "Orchid", "Juniper"]
};
const RANKS: Record<CastSide, number[]> = { a: [4400, 3400, 3100, 4000, 3400], b: [4600, 3500, 2800, 3800, 3600] };
/** The teams that do not play in the final, in the order of `TEAMS`. */
const OTHERS = [
  ["Pixel", "Basil", "Cedar", "Flint", "Hazel"],
  ["Mirage", "Indigo", "Jasper", "Kestrel", "Linden"],
  ["Nova", "Maple", "Nimbus", "Onyx", "Poppy"],
  ["Ember", "Quill", "Raven", "Saffron", "Thistle"],
  ["Quartz", "Umber", "Violet", "Willow", "Zephyr"],
  ["Drift", "Aspen", "Birch", "Clover", "Dune"]
];
const CASTERS = ["Rowan", "Sage"];
/** The four played maps, then the one in play. */
const SCORES: [number, number][] = [
  [1, 3],
  [3, 1],
  [2, 1],
  [1, 2]
];
const ON_AIR_ID = 7;

const colorOf = (entity: CatalogEntityRead | undefined) =>
  typeof entity?.attrs.color === "string" ? entity.attrs.color : null;

/** Eight teams, single elimination, the final being played. */
function sampleBracket(): BracketMatch[] {
  const match = (id: number, round: number, one: number, two: number, score: [number, number]): BracketMatch => ({
    id,
    round,
    status: id === ON_AIR_ID ? "open" : "completed",
    best_of: id === ON_AIR_ID ? 5 : 3,
    teams: [one, two].map((team, index) => ({
      slot: index + 1,
      team_id: team,
      name: TEAMS[team - 1],
      score: score[index]
    }))
  });
  return [
    match(1, 1, 1, 8, [2, 0]),
    match(2, 1, 4, 5, [1, 2]),
    match(3, 1, 2, 7, [2, 1]),
    match(4, 1, 3, 6, [2, 0]),
    match(5, 2, 1, 5, [2, 1]),
    match(6, 2, 2, 3, [2, 0]),
    match(ON_AIR_ID, 3, 1, 2, [2, 2])
  ];
}

/** A Bo5 final at 2:2 with the last map about to start, made of the game's own maps and heroes. */
export function buildSampleCastData({
  workspace,
  color,
  maps,
  heroes,
  metadata,
  grid,
  until,
  t,
  roundLabel
}: SampleInput): CastData {
  const colored = heroes.filter((hero) => hero.image_path && colorOf(hero));
  const heroA = colored[0];
  const heroB = colored.find((hero) => !castColorsClash(colorOf(hero)!, colorOf(heroA)!));
  const pictured = maps.filter((map) => map.image_path);
  const portraits = heroes.filter((hero) => hero.image_path);
  const at = <T>(list: readonly T[], index: number): T | undefined => list[index % list.length];

  // One tank, two damage, two support: the first role once, every other twice. A game without roles names none.
  const roles = registrationRoles(metadata);
  const seats = roles.flatMap((role, index) => (index === 0 ? [role] : [role, role]));
  const iconOf = (seat: number) => {
    const role = roles.length > 1 ? seats[seat] : undefined;
    return role && metadata ? rolePresentation(metadata.roles, role.id).icon : null;
  };

  const team = (side: CastSide, hero: CatalogEntityRead | undefined): CastTeam => ({
    id: side === "a" ? 1 : 2,
    teamId: side === "a" ? 1 : 2,
    name: NAMES[side][0],
    logoUrl: null,
    captainHeroUrl: hero?.image_path ?? null,
    captainHeroColor: colorOf(hero),
    players: NAMES[side].map((name, index): CastPlayer => {
      const role = roles.length > 1 ? seats[index] : undefined;
      const pool = role ? portraits.filter((portrait) => characterClass(portrait) === role.code) : portraits;
      const offset = index * 2 + (side === "a" ? 0 : 3);
      const rank = RANKS[side][index];
      return {
        id: index + (side === "a" ? 1 : 11),
        name,
        captain: index === 0,
        role: role?.code ?? null,
        roleIconUrl: iconOf(index),
        rank,
        rankIconUrl: grid ? (getTierForRank(grid, rank)?.icon_url ?? null) : null,
        heroUrls: [0, 1, 2].flatMap((step) => (step < pool.length ? (at(pool, offset + step)?.image_path ?? []) : []))
      };
    })
  });

  const ban = (index: number): CastHero[] => {
    const hero = at(portraits, index * 5 + 2);
    return hero ? [{ id: hero.id, name: hero.name, imageUrl: hero.image_path ?? null }] : [];
  };
  const games = [...SCORES, null].map((score, index): CastGame => {
    const map = at(pictured, index * 3);
    return {
      position: index + 1,
      mapId: map?.id ?? null,
      mapName: map?.name ?? null,
      mapUrl: map?.image_path ?? null,
      mode: map?.parent?.name ?? null,
      state: score ? "done" : "current",
      score: score && { a: score[0], b: score[1] },
      winner: score && (score[0] > score[1] ? "a" : "b"),
      marked: false,
      // The left team has not banned on the last map yet: it is the one choosing.
      bans: { a: score ? ban(index * 2) : [], b: ban(index * 2 + 1) }
    };
  });

  const matches = sampleBracket();
  const layout = buildLayout(matches, "single_elimination", roundLabel);
  const round = layout.headers.at(-1)!.label;
  const teams = { a: team("a", heroA), b: team("b", heroB) };
  const cover = games[4].mapUrl;
  const turnText = t("turn", { action: "hero_ban", team: teams.a.name });
  const lastBan = games[4].bans.b.at(0);
  const match: NonNullable<CastData["match"]> = {
    encounterId: ON_AIR_ID,
    upNext: false,
    round,
    bestOf: 5,
    teams,
    score: { a: 2, b: 2 },
    games,
    turn: {
      side: "a",
      sides: ["a"],
      kind: "hero",
      text: turnText,
      deadline: new Date(until).toISOString()
    },
    actions: {
      a: turnText,
      b: lastBan ? t("last", { action: "ban", team: teams.b.name, item: lastBan.name }) : null
    }
  };
  return {
    workspace: {
      id: workspace?.id ?? 0,
      name: workspace?.name ?? "",
      logoUrl: workspace?.icon_url ?? null,
      color
    },
    tournament: {
      id: 0,
      name: t("sample.tournament"),
      logoUrl: workspace?.icon_url ?? null,
      coverUrl: cover,
      sponsors: []
    },
    stage: t("sample.stage"),
    match,
    next: {
      now: false,
      round,
      bestOf: 5,
      teams: { a: { name: TEAMS[2], logoUrl: null }, b: { name: TEAMS[4], logoUrl: null } }
    },
    bracket: {
      air: { encounterId: ON_AIR_ID, nextEncounterId: null },
      teams: { a: 1, b: 2 },
      layout,
      groups: []
    },
    result: sampleResult(match, t),
    draft: sampleDraft(match, until, t),
    casters: CASTERS.map((name, index) => ({ name, avatar_url: at(portraits, index * 7 + 4)?.image_path ?? null })),
    teams: [NAMES.a, NAMES.b, ...OTHERS].map((names, index) => ({
      id: index + 1,
      name: names[0],
      players: names.map((name, seat) => ({ id: index * 10 + seat, name, roleIconUrl: iconOf(seat) }))
    })),
    pauseUntil: until
  };
}
