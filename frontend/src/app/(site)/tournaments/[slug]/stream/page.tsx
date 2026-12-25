import { tournamentMomentsQueryOptions } from "@/lib/tournament/insights-query";
import { mayHavePastBroadcasts } from "@/lib/tournament/status";
import { sectionMetadata } from "../_metadata";
import TournamentTabBoundary from "../_prefetch";
import TournamentStreamPage from "../_views/TournamentStreamPage";

type TournamentPublicStreamPageProps = {
  params: Promise<{ slug: string }>;
};

export const generateMetadata = sectionMetadata("stream");

/**
 * Server component for the tournament id and the shared overview. It prefetches
 * the best moments only: the streams and the past broadcasts are the shell's
 * reads. The layout's overview boundary seeds `tournamentQueryKeys.streams` (the
 * broadcast dock and the nav's Stream tab) and `tournamentQueryKeys.vods` (the
 * tab's other gate), and this view reads those same entries.
 */
export default async function TournamentPublicStreamPage({
  params
}: Readonly<TournamentPublicStreamPageProps>) {
  const { slug } = await params;

  return (
    <TournamentTabBoundary
      slug={slug}
      prefetch={async (queryClient, overview) => {
        if (mayHavePastBroadcasts(overview.status)) {
          await queryClient.prefetchQuery(tournamentMomentsQueryOptions(overview));
        }
      }}
    >
      {(overview) => (
        <TournamentStreamPage key={overview.id} tournamentId={overview.id} slug={slug} />
      )}
    </TournamentTabBoundary>
  );
}
