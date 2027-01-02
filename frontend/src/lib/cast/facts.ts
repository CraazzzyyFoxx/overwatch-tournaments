import type { useTranslations } from "next-intl";

import type { BracketRoundLabelFormatter } from "@/hooks/useBracketRoundLabel";
import { bracketRoundShape } from "@/lib/bracket/view";
import { duelSeats, isLobby, seatTeam } from "@/lib/encounter/seats";
import { getEncounterWinner, isEncounterCompleted } from "@/lib/encounter/status";
import { sortStandingsMatches } from "@/lib/tournament/match-order";
import type { CastMark } from "@/types/cast.types";
import type { Encounter } from "@/types/encounter.types";
import type { Player } from "@/types/team.types";
import type { UserDraftCard } from "@/types/user.types";

export type FactTranslator = ReturnType<typeof useTranslations<"cast.panel.facts">>;

/** Something true and worth saying aloud about a match, in the words that go on the screen. */
export interface CastFact {
  id: string;
  title: string;
  detail: string | null;
  /** Tournament team id of the team it is about. */
  teamId: number | null;
  /** Catalog id of the hero it is about. */
  heroId: number | null;
}

/** The server's own limits. */
export const TITLE_LENGTH = 80;
const DETAIL_LENGTH = 120;
const COMMUNITY_LENGTH = 30;

const MAX_FACTS = 6;
const MAX_PER_PLAYER = 2;
/** Four players with a title each are one story, not four. */
const MAX_PER_KIND = 2;
const MVP_MAPS = 3;
const HERO_MAPS = 5;
const GOOD_HERO = 0.7;
const BAD_HERO = 0.25;
const FLAWLESS_SERIES = 2;

interface FactSource {
  /** On air, else the next one; its rosters are the players spoken about. */
  match: Encounter;
  /** All matches of the tournament. */
  encounters: Encounter[];
  /** The caster's marks of the match on air: maps no read knows about yet. */
  marks: readonly CastMark[];
  /** The players on the field by tournament team id. */
  rosters: Readonly<Record<number, Player[]>>;
  /** By user id; a card that did not load is absent. */
  cards: Readonly<Record<number, UserDraftCard>>;
  /** What the cards count in. `null` when unknown: a number without its scope would not be true. */
  community: string | null;
}

/** A higher `weight` is more unusual. */
interface Candidate extends CastFact {
  weight: number;
  playerId: number | null;
}

interface FactTeam {
  id: number;
  name: string;
}

/** One duel as one of its teams saw it. */
interface Series {
  match: Encounter;
  completed: boolean;
  won: boolean;
  own: number;
  other: number;
  opponent: { id: number | null; name: string };
}

function clip(text: string, length: number): string {
  if (text.length <= length) return text;
  // Half an emoji is not text the server takes.
  return `${text.slice(0, Math.max(length - 1, 0)).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}

/** A line that is too long gives up the end of the name, never the numbers after it. */
function fit(name: string, line: (name: string) => string, length = TITLE_LENGTH): string {
  const over = line(name).length - length;
  return over <= 0 ? line(name) : line(clip(name, name.length - over));
}

/** Stage by stage, each in the order its rounds are played. */
function inOrder(encounters: Encounter[]): Encounter[] {
  return [...new Set(encounters.map((match) => match.stage_id))]
    .map((stageId) => encounters.filter((match) => match.stage_id === stageId))
    .sort(([left], [right]) => (left.stage?.order ?? 0) - (right.stage?.order ?? 0))
    .flatMap(sortStandingsMatches);
}

function seriesOf(teamId: number, encounters: Encounter[]): Series[] {
  return encounters.flatMap((match) => {
    const seats = duelSeats(match.teams);
    const own = seats.find((seat) => seat?.team_id === teamId);
    const other = seats.find((seat) => seat !== own);
    if (!own || !other || isLobby(match)) return [];
    return {
      match,
      completed: isEncounterCompleted(match),
      won: getEncounterWinner(match) === own.slot,
      own: own.score,
      other: other.score,
      opponent: { id: other.team_id ?? null, name: seatTeam(other)?.name ?? other.name }
    };
  });
}

function teamFacts(
  { match, encounters, marks }: FactSource,
  teams: readonly [FactTeam, FactTeam],
  roundLabel: BracketRoundLabelFormatter,
  t: FactTranslator
): Candidate[] {
  const ordered = inOrder(encounters);
  // A match the list does not know yet has nothing before it.
  const before = ordered.slice(0, Math.max(ordered.findIndex(({ id }) => id === match.id), 0));
  const playedBefore = (team: FactTeam) =>
    seriesOf(team.id, before).filter(({ completed, own, other }) => completed && own + other > 0);

  const roundName = (played: Encounter): string | null => {
    const stage = played.round === 0 || played.stage_id !== match.stage_id ? played.stage?.name : null;
    const shape = bracketRoundShape(
      played.stage?.stage_type,
      encounters.filter((other) => other.stage_id === played.stage_id)
    );
    // The third-place match shares its round number with the final.
    const round = played.round === 0 || played.is_third_place ? null : roundLabel(played.round, shape);
    return clip([stage, round].filter(Boolean).join(", "), DETAIL_LENGTH) || null;
  };

  const facts: Candidate[] = [];
  const add = (kind: string, team: FactTeam | null, weight: number, title: string, detail: string | null) =>
    facts.push({
      id: team ? `${kind}:${team.id}` : kind,
      title,
      detail,
      teamId: team?.id ?? null,
      heroId: null,
      weight,
      playerId: null
    });

  const [one, two] = teams;
  const meeting = playedBefore(one)
    .filter(({ opponent }) => opponent.id === two.id)
    .at(-1);
  if (meeting) {
    const { own, other, won } = meeting;
    const score = `${Math.max(own, other)}:${Math.min(own, other)}`;
    const winner = own > other ? one : two;
    if (own === other && getEncounterWinner(meeting.match) === null) {
      add("meeting", null, 100, t("meetingDraw", { score }), roundName(meeting.match));
    } else if (own !== other && won === own > other) {
      // A technical result may go against the score: then there is nothing simple to say.
      add("meeting", winner, 100, fit(winner.name, (name) => t("meeting", { name, score })), roundName(meeting.match));
    }
  }

  for (const [team, opponent] of [
    [one, two],
    [two, one]
  ]) {
    const all = seriesOf(team.id, encounters);
    const completed = all.filter((series) => series.completed);
    if (
      completed.length >= FLAWLESS_SERIES &&
      completed.every(({ won, own }) => won && own > 0) &&
      all.every(({ other }) => other === 0) &&
      !marks.some((mark) => mark.team_id === opponent.id)
    ) {
      const maps = completed.reduce((sum, { own }) => sum + own, 0);
      add(
        "flawless",
        team,
        95,
        fit(team.name, (name) => t("flawless", { name })),
        t("flawlessDetail", { maps, matches: completed.length })
      );
    }

    const played = playedBefore(team);
    const lower = played.filter((series) => series.match.stage_id === match.stage_id && series.match.round < 0);
    if (
      match.stage?.stage_type === "double_elimination" &&
      match.round > 0 &&
      !match.is_third_place &&
      lower.length > 0 &&
      lower.every(({ won }) => won)
    ) {
      add(
        "lower",
        team,
        80,
        fit(team.name, (name) => t("lower", { name })),
        t("lowerDetail", { count: lower.length })
      );
    }

    const last = played.at(-1);
    if (
      last &&
      last.match.id !== meeting?.match.id &&
      last.match.best_of >= 3 &&
      last.own + last.other === last.match.best_of &&
      Math.abs(last.own - last.other) === 1
    ) {
      const score = `${last.own}:${last.other}`;
      add(
        "distance",
        team,
        60,
        fit(team.name, (name) => t("distance", { name })),
        fit(last.opponent.name, (name) => t("distanceDetail", { score, name }), DETAIL_LENGTH)
      );
    }
  }
  return facts;
}

function playerFacts(
  { match, rosters, cards, community: fullName }: FactSource,
  team: FactTeam,
  t: FactTranslator
): Candidate[] {
  if (fullName === null) return [];
  const community = clip(fullName, COMMUNITY_LENGTH);
  // Where everybody is new, being new is no news.
  const hasHistory = Object.values(rosters).some((players) => players.some((player) => !player.is_newcomer));

  return (rosters[team.id] ?? []).flatMap((player) => {
    const card = cards[player.user_id];
    const facts: Candidate[] = [];
    const add = (
      kind: string,
      weight: number,
      title: (name: string) => string,
      detail: string | null,
      heroId: number | null = null
    ) =>
      facts.push({
        id: `${kind}:${player.user_id}`,
        title: fit(player.display.name, title),
        detail,
        teamId: team.id,
        heroId,
        weight,
        playerId: player.user_id
      });

    if (card) {
      const career = card.tournaments > 0 ? t("career", { count: card.tournaments, community }) : null;
      const { tournaments_won: titles, mvp_maps: mvp } = card;
      if (titles > 0) {
        add(
          "titles",
          70 + Math.min(titles * 3, 15),
          (name) => t("titles", { name, count: titles, community }),
          t("titlesDetail", { count: card.tournaments })
        );
      }
      if (mvp !== null && mvp >= MVP_MAPS) {
        add("mvp", 45 + Math.min(mvp, 30), (name) => t("mvp", { name, count: mvp }), career);
      }

      const heroes = (card.characters ?? [])
        .filter(({ maps }) => maps >= HERO_MAPS)
        .map(({ character, maps, maps_won: wins }) => ({ character, maps, wins, rate: wins / maps }))
        .sort((left, right) => right.rate - left.rate || right.maps - left.maps);
      const best = heroes.at(0);
      if (best && best.rate >= GOOD_HERO) {
        const { character, wins, maps } = best;
        add(
          "goodHero",
          50 + (best.rate - GOOD_HERO) * 60 + Math.min(maps, 20) / 2,
          (name) => t("goodHero", { name, hero: character.name, wins, maps }),
          career,
          character.id
        );
      }
      const worst = heroes.at(-1);
      if (worst && worst.rate <= BAD_HERO) {
        const { character, wins, maps } = worst;
        add(
          "badHero",
          30,
          (name) => t("badHero", { name, hero: character.name, wins, maps }),
          career,
          character.id
        );
      }
    }
    // History imported later leaves the roster's flag behind; the card knows better.
    if (player.is_newcomer && hasHistory && (card?.tournaments ?? 0) <= 1) {
      add(
        "first",
        40,
        (name) => t("first", { name, community }),
        match.is_final ? t("firstFinal") : fit(team.name, (name) => t("firstDetail", { name }), DETAIL_LENGTH)
      );
    }
    return facts;
  });
}

/** What to say about a match: the most unusual first, not all of it about one player or one team. */
export function castFacts(source: FactSource, roundLabel: BracketRoundLabelFormatter, t: FactTranslator): CastFact[] {
  const [one, two] = duelSeats(source.match.teams).map((seat) =>
    seat && seat.team_id != null ? { id: seat.team_id, name: seatTeam(seat)?.name ?? seat.name } : null
  );
  if (!one || !two) return [];

  const told = new Map<string, number>();
  const ranked = [
    ...teamFacts(source, [one, two], roundLabel, t),
    ...playerFacts(source, one, t),
    ...playerFacts(source, two, t)
  ].sort((left, right) => right.weight - left.weight);
  const candidates = ranked.filter(({ id, playerId }) => {
    const kind = id.split(":")[0];
    const player = `player:${playerId}`;
    const count = (key: string) => told.get(key) ?? 0;
    if (count(kind) >= MAX_PER_KIND || (playerId !== null && count(player) >= MAX_PER_PLAYER)) return false;
    for (const key of [kind, player]) told.set(key, count(key) + 1);
    return true;
  });

  const chosen = candidates.slice(0, MAX_FACTS);
  for (const { id } of [one, two]) {
    const own = ranked.find(({ teamId }) => teamId === id);
    if (own && !chosen.some(({ teamId }) => teamId === id)) chosen.splice(MAX_FACTS - 1, 1, own);
  }
  return chosen.map(({ id, title, detail, teamId, heroId }) => ({ id, title, detail, teamId, heroId }));
}
