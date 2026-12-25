import { tournamentMomentsQueryOptions } from "@/lib/tournament/insights-query";
import { isTournamentStatusEnded } from "@/lib/tournament/status";
import TournamentTabBoundary from "./_prefetch";
import TournamentOverviewPage from "./_views/TournamentOverviewPage";

type TournamentIndexPageProps = {
  params: Promise<{ slug: string }>;
};

/**
 * The bare URL IS the overview screen — no redirect hop to a "first" tab.
 *
 * Its own reads depend on which composition the status selects,
 * so they are left to the view: the landing screen's first paint is the
 * tournament itself (name, dates, phase, format), and that payload is the one
 * the boundary already hydrates. The best moments are the exception: most
 * tournaments have none, and only a known answer keeps their card from
 * appearing or vanishing over the cards below it.
 */
export default async function TournamentIndexPage({ params }: Readonly<TournamentIndexPageProps>) {
  const { slug } = await params;
  return (
    <TournamentTabBoundary
      slug={slug}
      prefetch={async (queryClient, overview) => {
        if (isTournamentStatusEnded(overview.status)) {
          await queryClient.prefetchQuery(tournamentMomentsQueryOptions(overview));
        }
      }}
    >
      {(overview) => (
        <TournamentOverviewPage key={overview.id} tournamentId={overview.id} slug={slug} />
      )}
    </TournamentTabBoundary>
  );
}
