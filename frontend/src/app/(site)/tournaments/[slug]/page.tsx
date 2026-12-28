import TournamentTabBoundary from "./_prefetch";
import { prefetchOverview } from "./_queries/overview";
import TournamentOverviewPage from "./_views/TournamentOverviewPage";

type TournamentIndexPageProps = {
  params: Promise<{ slug: string }>;
};

/**
 * The bare URL IS the overview screen — no redirect hop to a "first" tab.
 *
 * Its reads depend on which composition the status selects, and they are made
 * here (`prefetchOverview`): a card whose read answers in the browser lands on
 * top of the cards already on screen and pushes them down.
 */
export default async function TournamentIndexPage({ params }: Readonly<TournamentIndexPageProps>) {
  const { slug } = await params;
  return (
    <TournamentTabBoundary slug={slug} prefetch={prefetchOverview}>
      {(overview) => (
        <TournamentOverviewPage key={overview.id} tournamentId={overview.id} slug={slug} />
      )}
    </TournamentTabBoundary>
  );
}
