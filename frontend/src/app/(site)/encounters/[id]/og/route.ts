import { serveCard } from "@/lib/og/base";
import { renderEncounterOg } from "@/lib/og/encounter";
import { playerIds } from "@/lib/og/ids";

// The URL the Discord card embeds. Not `opengraph-image`: under the `(site)`
// route group Next serves that at a hashed path (`opengraph-image-<hash>`),
// which a backend cannot spell. The card's `?v=<hash>` cache buster is ignored;
// `?star=1,2` lights up the rows of those players.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const star = playerIds(new URL(request.url).searchParams.get("star"));
  return serveCard(`encounter:${id}:${star}`, () => renderEncounterOg(Number(id), new Set(star)));
}
