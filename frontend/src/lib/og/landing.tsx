import { getTranslations } from "next-intl/server";

import { SITE_NAME } from "@/config/site";

import { cover, isLarge } from "./art";
import { shareCard } from "./base";
import { paletteOf } from "./palette";
import { Col, H, Mark, Row, strips, T, W } from "./parts";
import { orElse, readNewestTournaments } from "./read";
import { fitBlock } from "./text";

const TEAL = 172;
const TEXT_WIDTH = 420;

/** Covers of the newest public tournaments that have one, one per community while there are enough of them. */
async function newestCovers(count: number): Promise<string[]> {
  const drawn = (await orElse("tournament covers", readNewestTournaments(24), [])).filter((entry) => entry.cover_image_url);
  const first = new Map(drawn.toReversed().map((tournament) => [tournament.workspace_id, tournament]));
  const ordered = [...drawn.filter((entry) => first.get(entry.workspace_id) === entry), ...drawn];
  // A spare for each place, checked at once: a crawler does not wait for a queue of downloads.
  const candidates = [...new Set(ordered.map((entry) => entry.cover_image_url as string))].slice(0, count * 2);
  const large = await Promise.all(candidates.map(isLarge));
  return candidates.filter((_, i) => large[i]).slice(0, count);
}

/**
 * The share card of a platform landing (`/`, `/get-workspace`): the brand and the page's offer beside the covers of
 * the tournaments people run here.
 */
export async function renderLandingOg({ title, lede }: { title: string; lede: string }): Promise<Response> {
  const palette = paletteOf(TEAL);
  const covers = await newestCovers(3);
  const art = covers.length ? await strips(520, covers.map((url) => (w: number) => cover(url, w, H, { focus: true }))) : [];

  return shareCard(
    <Row style={{ width: W, height: H, background: palette.plate, fontFamily: "Onest", position: "relative" }}>
      {art}
      <Col style={{ position: "absolute", left: 56, top: 52, width: 520, height: H - 104, justifyContent: "space-between" }}>
        <Row style={{ alignItems: "center", gap: 16 }}>
          <Mark size={56} color={palette.title} />
          <T size={38} weight={900} color={palette.title}>
            {SITE_NAME}
          </T>
        </Row>
        <Col style={{ gap: 20, width: TEXT_WIDTH }}>
          <T size={fitBlock(title, TEXT_WIDTH, 260, 62, 34)} weight={900} tight={-2} lineHeight={1.04} color={palette.title}>
            {title}
          </T>
          <T size={fitBlock(lede, TEXT_WIDTH, 120, 29, 20, 1.3)} lineHeight={1.3} color={palette.soft}>
            {lede}
          </T>
        </Col>
      </Col>
    </Row>
  );
}

/** What stands in for a card whose subject cannot be read, or must not be named. */
export async function renderBrandOg(): Promise<Response> {
  const t = await getTranslations("og.home");
  return renderLandingOg({ title: t("title"), lede: t("lede") });
}
