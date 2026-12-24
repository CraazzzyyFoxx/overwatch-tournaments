import { getTranslations } from "next-intl/server";

import { getFormatter } from "@/lib/datetime/server";
import type { Formatter } from "@/lib/datetime";
import { getPlayerSlug, sortTeamPlayers } from "@/lib/player";
import { nodesOfKind } from "@/lib/tournament/flow-nodes";
import type { Team } from "@/types/team.types";
import type { Tournament } from "@/types/tournament.types";
import type { Workspace } from "@/types/workspace.types";

import { artHue, cover, icon, wash } from "./art";
import { shareCard } from "./base";
import { renderBrandOg } from "./landing";
import { hexHue, paletteOf, type Palette } from "./palette";
import { Col, Img, Poster, POSTER_ART, posterWidth, Row, T } from "./parts";
import {
  finalPlace,
  orElse,
  readGame,
  readMaps,
  readRegistrations,
  readTeams,
  readTournament,
  readUser,
  readWorkspace
} from "./read";
import { roleIcon } from "./roles";
import { fitBlock, fitLine } from "./text";

/** The platform's teal, for a community that has no colour of its own. */
const PLATFORM_HUE = 172;

interface PosterLook {
  art: string | null;
  palette: Palette;
}

/** Another game map per tournament, and the same one every time. */
async function mapArt(tournament: Tournament): Promise<string | null> {
  const drawn = (await readMaps(tournament.discipline)).filter((map) => map.image_path);
  return drawn.length ? (drawn[tournament.id % drawn.length].image_path ?? null) : null;
}

/** The tournament's own cover, else a map of its game in the community's colour, else that colour alone. */
export async function posterLook(tournament: Tournament, workspace: Workspace | null): Promise<PosterLook> {
  if (tournament.cover_image_url) {
    const art = await cover(tournament.cover_image_url, POSTER_ART.w, POSTER_ART.h);
    if (art) return { art, palette: paletteOf((await artHue(tournament.cover_image_url, "edge")) ?? PLATFORM_HUE) };
  }
  const branded = workspace?.brand_accent && /^#[0-9a-f]{6}$/i.test(workspace.brand_accent) ? hexHue(workspace.brand_accent) : null;
  const badge = tournament.logo_url ?? workspace?.icon_url;
  const hue = branded ?? (badge ? await artHue(badge, "whole") : null) ?? PLATFORM_HUE;
  const palette = paletteOf(hue);
  const map = await mapArt(tournament);
  return { art: map ? await wash(map, POSTER_ART.w, POSTER_ART.h, { hue, plate: palette.plate }) : null, palette };
}

/** Whose poster it is: a badge and a name. */
export async function posterHeader(image: string | null | undefined, label: string, palette: Palette) {
  const badge = image ? await icon(image, 52) : null;
  return (
    <Row style={{ alignItems: "center", gap: 16 }}>
      {badge ? <Img src={badge} w={52} h={52} style={{ borderRadius: 14 }} /> : null}
      <T size={26} weight={600} color={palette.body} clip={posterWidth(80) - (badge ? 68 : 0)}>
        {label}
      </T>
    </Row>
  );
}

/** "26–27 декабря": days are stored as UTC midnights; the year only when it is not this one. */
export function posterDates(format: Formatter, tournament: Tournament): string | null {
  if (!tournament.start_date) return null;
  const start = new Date(tournament.start_date);
  const end = tournament.end_date ? new Date(tournament.end_date) : start;
  return format
    .dateTimeRange(start, end < start ? start : end, {
      day: "numeric",
      month: "long",
      timeZone: "UTC",
      ...(start.getUTCFullYear() === new Date().getUTCFullYear() ? {} : { year: "numeric" })
    })
    .replace(/[\u2009\u202f]/g, " ");
}

/**
 * The team that won. A team's own place is its place in its formation, and a tournament may form teams again or crown
 * a person, so the claim is checked against the final table; without a match the card stays a poster.
 */
async function champions(tournament: Tournament): Promise<Team | null> {
  if (!tournament.is_finished) return null;
  const firsts = (await readTeams(tournament)).filter((team) => team.placement === 1).slice(0, 4);
  for (const team of firsts) {
    const roster = (team.players ?? []).filter((player) => !player.is_substitution);
    // A winner may also have been first with an earlier team: then the whole roster has to be first.
    const asked = firsts.length === 1 ? roster.slice(0, 1) : roster;
    const places = await Promise.all(asked.map((player) => finalPlace(player.user_id, tournament)));
    if (places.length > 0 && places.every((place) => place === 1)) return team;
  }
  return null;
}

/** `null` for a hidden tournament too: it answers a visitor with 404, and the card must not name it either. */
async function loadTournament(ref: string): Promise<{ tournament: Tournament; workspace: Workspace | null } | null> {
  const tournament = await orElse(`tournament ${ref}`, readTournament(ref), null);
  return tournament && { tournament, workspace: await readWorkspace(tournament.workspace_id) };
}

/** The tournament's share card: its poster until the finish, its champions after. */
export async function renderTournamentOg(ref: string): Promise<Response> {
  const loaded = await loadTournament(ref);
  if (!loaded) return renderBrandOg();
  const { tournament, workspace } = loaded;
  const [look, winner, game, t, format] = await Promise.all([
    posterLook(tournament, workspace),
    champions(tournament),
    readGame(tournament.workspace_id, tournament.discipline),
    getTranslations("og"),
    getFormatter()
  ]);
  const { palette } = look;

  if (winner) {
    const players = sortTeamPlayers(winner.players ?? [], game).filter((player) => !player.is_substitution).slice(0, 8);
    const solo = players.length < 2;
    // A lone champion's name stands at the bottom, where the cut leaves less room.
    const width = posterWidth(solo ? 580 : 330);
    const row = Math.min(45, Math.floor(232 / Math.max(players.length, 1)));
    const glyphs = await Promise.all(players.map((player) => roleIcon(game, player.role, palette.title)));
    return shareCard(
      await Poster({
        ...look,
        header: await posterHeader(tournament.logo_url ?? workspace?.icon_url, tournament.name, palette),
        children: (
          <Col style={{ gap: 18 }}>
            <Col>
              <T size={30} weight={600} color={palette.title}>
                {t(solo ? "champion" : "champions")}
              </T>
              <T
                size={fitLine(winner.name, width, 88, 34)}
                weight={900}
                tight={-2}
                color={palette.title}
                clip={width}
              >
                {winner.name}
              </T>
            </Col>
            {solo ? null : (
              <Col>
                {players.map((player, i) => (
                  <Row key={player.id} style={{ alignItems: "center", gap: 14, height: row }}>
                    {glyphs[i] ? <Img src={glyphs[i]} w={24} h={24} /> : null}
                    <T size={Math.min(29, row * 0.66)} weight={600} color={palette.body} clip={posterWidth(590) - 38}>
                      {player.display.name}
                    </T>
                  </Row>
                ))}
              </Col>
            )}
          </Col>
        )
      })
    );
  }

  const dates = posterDates(format, tournament);
  const width = posterWidth(470);
  return shareCard(
    await Poster({
      ...look,
      header: await posterHeader(workspace?.icon_url, workspace?.name ?? "", palette),
      children: (
        <Col style={{ gap: 22 }}>
          <Row style={{ width }}>
            <T size={fitBlock(tournament.name, width, 290, 92, 30)} weight={900} tight={-2} lineHeight={1.02} color={palette.title}>
              {tournament.name}
            </T>
          </Row>
          <Col style={{ gap: 4 }}>
            {dates ? (
              <T size={fitLine(dates, posterWidth(560), 40, 24)} weight={700} color={palette.title}>
                {dates}
              </T>
            ) : null}
            {game ? (
              <T size={27} color={palette.soft}>
                {game.discipline.name}
              </T>
            ) : null}
          </Col>
        </Col>
      )
    })
  );
}

interface Participant {
  id: number;
  name: string;
  canonical: string | null;
  avatar: string | null;
}

/**
 * The asked players who really are in the tournament, in the order asked. The address is public and spells the ids,
 * so a card never claims a player the tournament does not show itself; a hidden sign-up list shows nobody.
 */
async function participants(tournament: Tournament, ids: number[]): Promise<Participant[]> {
  const found = new Map<number, Participant>();
  for (const team of await readTeams(tournament)) {
    for (const player of team.players ?? []) {
      found.set(player.user_id, {
        id: player.user_id,
        name: player.display.name,
        canonical: player.display.canonical,
        avatar: player.user?.avatar_url ?? null
      });
    }
  }
  if (ids.some((id) => !found.has(id))) {
    const lists = await Promise.all(
      nodesOfKind(tournament, "registration").map((node) => readRegistrations(tournament.id, node.id))
    );
    for (const entry of lists.flat()) {
      if (!entry.user_id || entry.status !== "approved" || found.has(entry.user_id)) continue;
      found.set(entry.user_id, {
        id: entry.user_id,
        name: entry.display.name,
        canonical: entry.display.canonical,
        avatar: null
      });
    }
  }
  return ids.flatMap((id) => found.get(id) ?? []);
}

async function face(player: Participant, size: number): Promise<string | null> {
  const user =
    !player.avatar && player.canonical
      ? await orElse(`player ${player.id}`, readUser(getPlayerSlug(player.canonical)), null)
      : null;
  const stored = player.avatar ?? user?.avatar_url;
  return (stored ? await icon(stored, size) : null) ?? icon(`/avatar/${player.id % 10}.png`, size);
}

/**
 * What the picture of a favourite-player notice shows: who, and which tournament. It says only what stays true: a
 * place is checked against the final table, and "live" or "about to play" are left to the message, because Discord
 * keeps a picture for good.
 */
export async function renderFavoritesOg(ref: string, ids: number[], { placed }: { placed: boolean }): Promise<Response> {
  const loaded = await loadTournament(ref);
  if (!loaded) return renderBrandOg();
  const { tournament, workspace } = loaded;
  const known = await participants(tournament, ids);
  const places = new Map<number, number>();
  if (placed && tournament.is_finished) {
    await Promise.all(
      known.map(async ({ id }) => {
        const place = await finalPlace(id, tournament);
        if (place !== null && place >= 1 && place <= 3) places.set(id, place);
      })
    );
  }
  const players = placed ? known.filter(({ id }) => places.has(id)) : known;
  if (players.length === 0) return renderTournamentOg(ref);

  const [look, t, format] = await Promise.all([posterLook(tournament, workspace), getTranslations("og"), getFormatter()]);
  const { palette } = look;
  const shown = players.slice(0, 3);
  const one = shown.length === 1;
  const size = one ? 168 : 104;
  const faces = await Promise.all(shown.map((player) => face(player, size)));
  const place = (player: Participant) => {
    const value = places.get(player.id);
    return value ? t("place", { place: value }) : null;
  };
  const line = t(placed ? "favorites.placed" : "favorites.playing", { count: players.length, tournament: tournament.name });
  const lineWidth = posterWidth(540);
  const nameWidth = posterWidth(470);
  const names = shown.map((player) => [player.name, one ? null : place(player)].filter(Boolean).join(", "));
  const nameSize = Math.min(...names.map((name) => fitLine(name, nameWidth, one ? 56 : 38, 24)));
  const dates = placed ? null : posterDates(format, tournament);

  return shareCard(
    await Poster({
      ...look,
      header: await posterHeader(workspace?.icon_url, workspace?.name ?? "", palette),
      children: (
        <Col style={{ gap: 20 }}>
          <Row style={{ gap: 12 }}>
            {faces.map((src, i) =>
              src ? (
                <Img key={shown[i].id} src={src} w={size} h={size} style={{ borderRadius: one ? 38 : 26, border: `5px solid ${palette.title}` }} />
              ) : null
            )}
          </Row>
          <Col style={{ gap: 2 }}>
            {names.map((name, i) => (
              <T key={shown[i].id} size={nameSize} weight={900} tight={-1} color={palette.title} clip={nameWidth}>
                {name}
              </T>
            ))}
            {players.length > shown.length ? (
              <T size={26} weight={600} color={palette.soft}>
                {t("more", { count: players.length - shown.length })}
              </T>
            ) : null}
          </Col>
          <Col style={{ gap: 6 }}>
            <Row style={{ width: lineWidth }}>
              <T size={fitBlock(line, lineWidth, 80, 29, 20, 1.2)} weight={600} lineHeight={1.2} color={palette.body}>
                {line}
              </T>
            </Row>
            {one && place(shown[0]) ? (
              <T size={34} weight={700} color={palette.title}>
                {place(shown[0])}
              </T>
            ) : null}
            {dates ? (
              <T size={fitLine(dates, posterWidth(570), 34, 22)} weight={700} color={palette.title}>
                {dates}
              </T>
            ) : null}
          </Col>
        </Col>
      )
    })
  );
}
