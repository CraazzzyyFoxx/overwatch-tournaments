import { sectionMetadata } from "../_metadata";
import TournamentTabBoundary from "../_prefetch";
import TournamentPredictionsPage from "../_views/TournamentPredictionsPage";
import { endsInStandings } from "../_views/tournamentPredictions.model";
import { tournamentStandingsQueryOptions } from "@/lib/tournament/standings-query";
import { tournamentTeamsQueryOptions } from "@/lib/tournament/teams-query";

type TournamentPredictionsRoutePageProps = {
  params: Promise<{ slug: string }>;
};

export const generateMetadata = sectionMetadata("predictions");

/**
 * The team names are prefetched, and the places of a finished tournament. The predictions carry the viewer's own
 * picks and load in the browser.
 */
export default async function TournamentPredictionsRoutePage({
  params
}: Readonly<TournamentPredictionsRoutePageProps>) {
  const { slug } = await params;
  return (
    <TournamentTabBoundary
      slug={slug}
      prefetch={(queryClient, overview) =>
        Promise.all([
          queryClient.prefetchQuery(tournamentTeamsQueryOptions(overview)),
          overview.is_finished && endsInStandings(overview)
            ? queryClient.prefetchQuery(tournamentStandingsQueryOptions(overview))
            : null
        ])
      }
    >
      {(overview) => <TournamentPredictionsPage key={overview.id} tournament={overview} />}
    </TournamentTabBoundary>
  );
}
