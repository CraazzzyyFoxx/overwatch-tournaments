import { serveCard } from "@/lib/og/base";
import { renderTournamentOg } from "@/lib/og/tournament";

// A route, not `opengraph-image`, for the reason `encounters/[id]/og` gives:
// the reminders' Discord cards spell this address. `?v=<hash>` is ignored.
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return serveCard(`tournament:${slug}`, () => renderTournamentOg(slug));
}
