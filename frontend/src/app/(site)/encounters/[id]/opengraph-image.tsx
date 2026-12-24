import { SITE_NAME } from "@/config/site";
import { serveCard } from "@/lib/og/base";
import { renderEncounterOg } from "@/lib/og/encounter";
import { OG_CONTENT_TYPE, OG_SIZE } from "@/lib/og/size";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const alt = `${SITE_NAME} match`;

// The Discord card appends a `?v=<hash>` cache buster; a route ignores the
// query string, so the same image is served either way.
export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return serveCard(`encounter:${id}:`, () => renderEncounterOg(Number(id)));
}
