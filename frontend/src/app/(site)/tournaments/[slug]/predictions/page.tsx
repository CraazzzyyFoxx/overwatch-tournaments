import { sectionMetadata } from "../_metadata";
import TournamentTabBoundary from "../_prefetch";
import TournamentPredictionsPage from "../_views/TournamentPredictionsPage";
import { tournamentTeamsQueryOptions } from "@/lib/tournament/teams-query";

type TournamentPredictionsRoutePageProps = {
  params: Promise<{ slug: string }>;
};

export const generateMetadata = sectionMetadata("predictions");

/** Only the team names are prefetched: the predictions carry the viewer's own picks and load in the browser. */
export default async function TournamentPredictionsRoutePage({
  params
}: Readonly<TournamentPredictionsRoutePageProps>) {
  const { slug } = await params;
  return (
    <TournamentTabBoundary
      slug={slug}
      prefetch={(queryClient, overview) =>
        queryClient.prefetchQuery(tournamentTeamsQueryOptions(overview))
      }
    >
      {(overview) => <TournamentPredictionsPage key={overview.id} tournament={overview} />}
    </TournamentTabBoundary>
  );
}
