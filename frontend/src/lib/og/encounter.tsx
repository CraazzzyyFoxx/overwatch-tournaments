import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

import FlexIcon from "@/components/icons/FlexIcon";
import { formatterFor } from "@/lib/datetime/formatter";
import { getFormatLocale } from "@/lib/datetime/server";
import { bracketRoundLabel, UNKNOWN_ROUND_SHAPE } from "@/lib/bracket/round-name";
import { getDivisionIconSrc, type DivisionGridLike } from "@/lib/divisions/grid";
import { duelSeats, isLobby } from "@/lib/encounter/seats";
import { getEncounterState, getEncounterWinner, isEncounterCompleted } from "@/lib/encounter/status";
import { sortTeamPlayers } from "@/lib/player";
import type { RoleOntology } from "@/lib/roster/ontology";
import { DEFAULT_WORKSPACE_TIMEZONE } from "@/lib/workspace/timezone";
import type { Encounter } from "@/types/encounter.types";
import type { Team } from "@/types/team.types";

import { icon, panel } from "./art";
import { shareCard } from "./base";
import { renderBrandOg } from "./landing";
import { paletteOf } from "./palette";
import { Col, H, Img, LEAN, Poster, posterWidth, Row, Slanted, Stripe, T, W } from "./parts";
import { orElse, readEncounter, readGame, readProfile, readTournament, readWorkspace } from "./read";
import { roleIcon } from "./roles";
import { fitBlock, fitLine } from "./text";
import { posterHeader, posterLook } from "./tournament";

/** A tournament without a resolved grid has no crests: the card renders without them, never another game's. */
const NO_GRID: DivisionGridLike = { tiers: [] };

/** The site's two sides: teal, then amber. */
const HUES = [186, 24] as const;
const SEAM = "#0c0d12";
const HALF = W / 2 + (H * LEAN) / 2;
const PORTRAIT = 520;
/** The rosters stand between the team names and the bottom edge, however many players they hold. */
const ROSTER_HEIGHT = 196;

/** `EncounterState` sentinels are English words; the catalog keys are camelCase. */
const STATE_KEY = { Live: "live", Upcoming: "upcoming", Final: "final", Pending: "pending", Open: "open" } as const;

interface Heading {
  big: string;
  small: string;
  size: number;
}

/** The captain's most played character stands for the team; a game without portraits leaves the colour alone. */
async function captainPortrait(team: Team | null, discipline: string): Promise<string | null> {
  if (!team?.captain_id) return null;
  const profile = await orElse(`player ${team.captain_id}`, readProfile(team.captain_id, discipline, "all"), null);
  return profile?.most_played_character?.image_path ?? null;
}

async function drawSide({
  index,
  team,
  discipline,
  grid,
  game,
  heading,
  score,
  lost,
  star,
  tbd,
  subLabel
}: {
  index: 0 | 1;
  team: Team | null;
  discipline: string;
  grid: DivisionGridLike;
  game: RoleOntology | null;
  heading: Heading;
  score: number | null;
  lost: boolean;
  star: ReadonlySet<number>;
  tbd: string;
  subLabel: string;
}): Promise<ReactNode> {
  const palette = paletteOf(HUES[index]);
  // Eight rows is the tallest roster that stays readable; a deeper bench is cut rather than pushed off the edge.
  const players = sortTeamPlayers(team?.players ?? [], game).slice(0, 8);
  const [portrait, badge, rows] = await Promise.all([
    captainPortrait(team, discipline),
    team?.image_url ? icon(team.image_url, 60) : null,
    Promise.all(
      players.map(async (player) => {
        const crest = getDivisionIconSrc(grid, player.division);
        return {
          player,
          glyph: await roleIcon(game, player.role, palette.soft),
          crest: crest ? await icon(crest, 64, "contain") : null
        };
      })
    )
  ]);
  const width = Math.ceil(HALF);
  const art = await panel(width, H, {
    hue: palette.hue,
    plate: palette.plate,
    bottom: [190, 370],
    top: 165,
    gray: lost,
    figure: portrait
      ? {
          path: portrait,
          size: PORTRAIT,
          left: index ? width - PORTRAIT : 0,
          top: 34,
          flip: index === 1,
          soft: index ? "left" : "right"
        }
      : undefined
  });

  const row = Math.min(38, Math.floor(ROSTER_HEIGHT / Math.max(players.length, 1)));
  const text = Math.min(25, Math.round(row * 0.66));
  const left = index ? 676 : 48;
  const inner = index ? 476 : 440;
  const nameWidth = inner - (badge ? 74 : 0) - (score === null ? 0 : 110);
  const name = team?.name ?? tbd;
  const headWidth = index ? 452 : 480;

  return (
    <Row key={index} style={{ position: "absolute", left: 0, top: 0, width: W, height: H }}>
      {art ? <Slanted x={index ? W - HALF : 0} w={HALF} left={index === 1} right={index === 0} src={art} /> : null}
      <Col style={{ position: "absolute", top: 30, left: index ? 700 : 48, width: headWidth, alignItems: index ? "flex-end" : "flex-start" }}>
        <T size={fitLine(heading.big, headWidth, heading.size, 24)} weight={900} tight={-1} lineHeight={1.05} color={palette.title} clip={headWidth}>
          {heading.big}
        </T>
        {heading.small ? (
          <T size={fitLine(heading.small, headWidth, 24, 17)} weight={600} lineHeight={1.3} color={palette.body} clip={headWidth}>
            {heading.small}
          </T>
        ) : null}
      </Col>
      {score === null ? null : (
        <Row style={{ position: "absolute", top: 283, left: left + inner - 200, width: 200, justifyContent: "flex-end", opacity: lost ? 0.7 : 1 }}>
          <T size={120} weight={900} tight={-5} lineHeight={1} color={palette.title}>
            {String(score)}
          </T>
        </Row>
      )}
      <Col style={{ position: "absolute", top: 318, left, width: inner, opacity: lost ? 0.78 : 1 }}>
        <Row style={{ height: 78, alignItems: "flex-end", gap: 14 }}>
          {badge ? <Img src={badge} w={60} h={60} style={{ borderRadius: 14, marginBottom: 6 }} /> : null}
          <T size={fitBlock(name, nameWidth, 74, 66, 24)} weight={900} tight={-1} lineHeight={1.05} color={palette.title} clip={nameWidth} lines={2}>
            {name}
          </T>
        </Row>
        <Col style={{ marginTop: 10 }}>
          {rows.map(({ player, glyph, crest }) => {
            const picked = star.has(player.user_id);
            const strong = picked || player.user_id === team?.captain_id;
            return (
              <Row key={player.id} style={{ alignItems: "center", gap: 12, height: row, opacity: player.is_substitution ? 0.72 : 1 }}>
                {/* The slots are kept even when empty, so nicks line up. */}
                <Row style={{ width: 21, height: 21 }}>
                  {glyph ? <Img src={glyph} w={21} h={21} /> : player.role ? null : <FlexIcon width={21} height={21} color={palette.soft} />}
                </Row>
                <Row style={{ width: 32, height: Math.min(32, row) }}>
                  {crest ? <Img src={crest} w={Math.min(32, row)} h={Math.min(32, row)} /> : null}
                </Row>
                <T size={text} weight={strong ? 700 : 400} color={picked ? palette.title : palette.body} clip={player.is_substitution ? 180 : 260}>
                  {/* The tag is noise at this size. */}
                  {player.display.name}
                </T>
                {player.is_substitution ? (
                  <T size={Math.max(15, text - 7)} color={palette.soft}>
                    {subLabel}
                  </T>
                ) : null}
                <Row style={{ flexGrow: 1 }} />
                <T size={Math.max(16, text - 3)} weight={600} color={palette.soft}>
                  {/* The read leaves an unknown rank out altogether. */}
                  {player.rank == null ? "" : String(player.rank)}
                </T>
              </Row>
            );
          })}
        </Col>
      </Col>
    </Row>
  );
}

/** A lobby has no two sides to compare: its tournament's poster with the lobby's name on it. */
async function renderLobby(encounter: Encounter, stage: string, state: string): Promise<Response> {
  const [tournament, workspace] = await Promise.all([
    readTournament(encounter.tournament_id),
    readWorkspace(encounter.workspace_id)
  ]);
  const look = await posterLook(tournament, workspace);
  const { palette } = look;
  const width = posterWidth(470);
  return shareCard(
    await Poster({
      ...look,
      header: await posterHeader(tournament.logo_url ?? workspace?.icon_url, tournament.name, palette),
      children: (
        <Col style={{ gap: 18 }}>
          <Row style={{ width }}>
            <T size={fitBlock(encounter.name, width, 260, 80, 30)} weight={900} tight={-2} lineHeight={1.02} color={palette.title}>
              {encounter.name}
            </T>
          </Row>
          <Col style={{ gap: 4 }}>
            <T size={32} weight={700} color={palette.title}>
              {state}
            </T>
            <T size={fitLine(stage, posterWidth(570), 26, 18)} color={palette.soft}>
              {stage}
            </T>
          </Col>
        </Col>
      )
    })
  );
}

/**
 * Open Graph card for one encounter: the unfurl of `/encounters/{id}` and of
 * the pre-game room, and the image Discord embeds inside the "your match is
 * ready" card itself. `star` lights up the rows of those players.
 *
 * Any failure to load the encounter (a tournament hidden from anonymous
 * crawlers 404s here) falls back to a branded card rather than a broken image.
 */
export async function renderEncounterOg(encounterId: number, star: ReadonlySet<number> = new Set()): Promise<Response> {
  const encounter = await orElse(`encounter ${encounterId}`, readEncounter(encounterId), null);
  if (!encounter) return renderBrandOg();

  const [t, locale, workspace, game] = await Promise.all([
    getTranslations(),
    getFormatLocale(),
    readWorkspace(encounter.workspace_id),
    readGame(encounter.workspace_id, encounter.discipline)
  ]);
  // A picture is one for every reader, so its hour is the community's and says so.
  const timeZone = workspace?.timezone ?? DEFAULT_WORKSPACE_TIMEZONE;
  const format = formatterFor(locale, timeZone);
  // CLDR has no short name for Moscow time, only "GMT+3".
  const zone =
    timeZone === "Europe/Moscow"
      ? t("og.moscowTime")
      : new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" })
          .formatToParts(new Date(encounter.scheduled_at ?? Date.now()))
          .find((part) => part.type === "timeZoneName")?.value;

  // The bracket's own round name ("LB Round 1", not "Round -1"). No round list
  // here, so no round is promoted to a final on a guess.
  const round = bracketRoundLabel(encounter.round, UNKNOWN_ROUND_SHAPE);
  const stage = [
    encounter.stage_item?.name ?? encounter.stage?.name ?? t("common.unassignedStage"),
    round.n === undefined ? t(`bracket.${round.key}`) : t(`bracket.${round.key}`, { n: String(round.n) }),
    t("encounters.bestOfShort", { count: encounter.best_of })
  ].join(", ");
  const state = getEncounterState(encounter);

  if (isLobby(encounter)) return renderLobby(encounter, stage, t(`encounters.state.${STATE_KEY[state]}`));

  const day = (value: Date | string) => format.dateTime(new Date(value), { day: "numeric", month: "long" });
  const completed = isEncounterCompleted(encounter);
  const playedAt = encounter.played_at ?? encounter.scheduled_at;
  const when: Heading = completed
    ? playedAt
      ? { big: day(playedAt), small: t("og.finished"), size: 36 }
      : { big: t("og.finished"), small: "", size: 36 }
    : state === "Live"
      ? { big: t("og.live"), small: "", size: 48 }
      : encounter.scheduled_at
        ? {
            big: format.dateTime(new Date(encounter.scheduled_at), { hour: "2-digit", minute: "2-digit" }),
            small: `${day(encounter.scheduled_at)}, ${zone}`,
            size: 60
          }
        : { big: t("og.noTime"), small: "", size: 36 };

  const [one, two] = duelSeats(encounter.teams);
  const winner = getEncounterWinner(encounter);
  const scored = completed || state === "Live";
  const shared = {
    discipline: encounter.discipline,
    grid: encounter.tournament?.division_grid_version ?? NO_GRID,
    game,
    star,
    tbd: t("og.noTeam"),
    subLabel: t("teams.roster.substitution")
  };
  const sides = await Promise.all([
    drawSide({
      ...shared,
      index: 0,
      team: one?.team ?? null,
      heading: { big: encounter.tournament?.name ?? t("common.tournament"), small: stage, size: 36 },
      score: scored ? (one?.score ?? 0) : null,
      lost: winner === 2
    }),
    drawSide({
      ...shared,
      index: 1,
      team: two?.team ?? null,
      heading: when,
      score: scored ? (two?.score ?? 0) : null,
      lost: winner === 1
    })
  ]);

  return shareCard(
    <Row style={{ width: W, height: H, background: SEAM, fontFamily: "Onest", position: "relative" }}>
      {sides}
      <Stripe x={W / 2 - (H * LEAN) / 2 - 5} w={10} color={SEAM} />
    </Row>
  );
}
