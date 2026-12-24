import { SITE_NAME } from "@/config/site";
import { serveCard } from "@/lib/og/base";
import { renderEncounterOg } from "@/lib/og/encounter";
import { OG_CONTENT_TYPE, OG_SIZE } from "@/lib/og/size";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const alt = `${SITE_NAME} pre-game room`;

// The room is one encounter's, so it unfurls as that encounter's card.
export default async function Image({
  params
}: {
  params: Promise<{ encounterId: string }>;
}) {
  const { encounterId } = await params;
  return serveCard(`encounter:${encounterId}:`, () => renderEncounterOg(Number(encounterId)));
}
