import { serveCard } from "@/lib/og/base";
import { playerIds } from "@/lib/og/ids";
import { renderFavoritesOg } from "@/lib/og/tournament";

// The picture of a favourite-player notice: `?players=1,2,3&event=registered`.
// Only `placed` has a picture of its own; see `renderFavoritesOg`.
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const query = new URL(request.url).searchParams;
  const players = playerIds(query.get("players"));
  const placed = query.get("event") === "placed";
  return serveCard(`favorites:${slug}:${players}:${placed}`, () => renderFavoritesOg(slug, players, { placed }));
}
