import { getTranslations } from "next-intl/server";

import { decodePlayerSlug, getPlayerSlug, splitHandle } from "@/lib/player";
import { resolveServerDisciplineScope } from "@/lib/site/tenant-host";
import type { CatalogEntityRead } from "@/types/catalog.types";

import { icon, panel } from "./art";
import { shareCard } from "./base";
import { renderBrandOg } from "./landing";
import { hexHue, paletteOf } from "./palette";
import { Col, H, Img, Row, strips, T, W } from "./parts";
import { orElse, readGame, readProfile, readUser, readUserTournaments } from "./read";
import { roleIcon } from "./roles";
import { fitLine } from "./text";

/** The profile header's blue, for a player nobody has seen play yet. */
const DEFAULT_HUE = 222;
const TEXT_WIDTH = 440;

function characterHue(character: CatalogEntityRead): number {
  const color = character.attrs?.color;
  return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? hexHue(color) : DEFAULT_HUE;
}

/**
 * A player's share card: who they are, what they play and how it goes. It is about the game the player has the most
 * tournaments in, so every fact on it is of the same game, and on a community's own host about that community. Neither
 * depends on what the opener has chosen for themselves.
 */
export async function renderProfileOg(slug: string): Promise<Response> {
  try {
    const [user, { hostLockedWorkspaceId }, t] = await Promise.all([
      readUser(getPlayerSlug(decodePlayerSlug(slug))),
      resolveServerDisciplineScope(),
      getTranslations("og")
    ]);
    const axis = hostLockedWorkspaceId ?? "all";
    const overall = await readProfile(user.id, null, axis);
    const discipline = overall.games[0]?.discipline ?? null;
    const [profile, tournaments, game] = await Promise.all([
      discipline ? orElse(`profile of ${slug}`, readProfile(user.id, discipline, axis), overall) : overall,
      discipline ? readUserTournaments(user.id, discipline, axis) : [],
      discipline ? readGame(axis, discipline) : null
    ]);

    const characters = profile.character_statistics
      .map((row) => row.entity)
      .filter((entity) => entity.image_path)
      .slice(0, 3);
    const palette = paletteOf(characters[0] ? characterHue(characters[0]) : DEFAULT_HUE);
    const role = profile.roles.reduce<(typeof profile.roles)[number] | null>(
      (best, row) => (best === null || row.tournaments > best.tournaments ? row : best),
      null
    );
    const [avatar, glyph, art] = await Promise.all([
      icon(user.avatar_url ?? `/avatar/${user.id % 10}.png`, 148),
      roleIcon(game, role?.role ?? null, palette.soft),
      characters.length
        ? strips(
            452,
            characters.map((character) => (w: number) => {
              const hue = characterHue(character);
              return panel(w, H, {
                hue,
                plate: paletteOf(hue).plate,
                figure: { path: character.image_path as string, size: H, left: Math.round((w - H) / 2), top: 0 }
              });
            })
          )
        : []
    ]);

    const places = tournaments.map((row) => row.placement).filter((place) => place > 0);
    const facts = [
      ...(profile.maps_total > 0
        ? [{ value: t("percent", { value: Math.round((profile.maps_won / profile.maps_total) * 100) }), label: t("mapsWon") }]
        : []),
      ...(places.length ? [{ value: t("rank", { place: Math.min(...places) }), label: t("bestPlace") }] : [])
    ];
    // The discriminator is noise on a picture; the page itself shows it.
    const { name } = splitHandle(user.name);

    return await shareCard(
      <Row style={{ width: W, height: H, background: palette.plate, fontFamily: "Onest", position: "relative" }}>
        {art}
        <Col style={{ position: "absolute", left: 56, top: 52, width: 500, height: H - 104, justifyContent: "space-between" }}>
          {avatar ? <Img src={avatar} w={148} h={148} style={{ borderRadius: 34 }} /> : null}
          <Col style={{ gap: 8 }}>
            <T size={fitLine(name, TEXT_WIDTH, 60, 28)} weight={900} tight={-1.5} color={palette.title} clip={TEXT_WIDTH}>
              {name}
            </T>
            {profile.tournaments_count > 0 ? (
              <Row style={{ alignItems: "center", gap: 12 }}>
                {glyph ? <Img src={glyph} w={24} h={24} /> : null}
                <T size={27} color={palette.soft}>
                  {t("tournaments", { count: profile.tournaments_count })}
                </T>
              </Row>
            ) : null}
          </Col>
          <Row style={{ gap: 40 }}>
            {facts.map((fact) => (
              <Col key={fact.label}>
                <T size={54} weight={900} color={palette.title}>
                  {fact.value}
                </T>
                <T size={23} color={palette.soft}>
                  {fact.label}
                </T>
              </Col>
            ))}
          </Row>
        </Col>
      </Row>
    );
  } catch (error) {
    console.error(`share card: player "${slug}" unavailable:`, error);
    return renderBrandOg();
  }
}
