import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { MissingPage } from "@/components/site/MissingPage";
import { TournamentShellSkeleton } from "./_components/TournamentSkeletons";
import { getTournamentOverviewState } from "./_data";
import { tournamentCommunityQueryOptions } from "./_queries/community";
import {
  tournamentStreamsQueryOptions,
  tournamentVodsQueryOptions
} from "./_queries/tournamentStreams";
import { createBracketQueryPlan } from "./bracket/bracketData";
import { FFA_STAGE_TYPES } from "@/lib/bracket/projection";
import { getPublicWorkspaces } from "@/lib/site/public-data";
import { ffaStageQueryOptions } from "@/lib/tournament/ffa-stage-query";
import { mapPoolConfigsQueryOptions } from "@/lib/tournament/map-pool-query";
import { tournamentOverviewQueryOptions } from "@/lib/tournament/overview-query";
import { tournamentRegistrationFormQueryOptions } from "@/lib/tournament/registrations-query";
import {
  areStreamsVisible,
  getTournamentStatusMeta,
  isTournamentStatusEnded,
  mayHavePastBroadcasts,
  displayStatus
} from "@/lib/tournament/status";

type TournamentOverviewBoundaryProps = {
  slug: string;
  children: ReactNode;
};

// Seeds the request's React Query cache with the SSR-fetched overview and
// renders the client shell INSIDE that seed, so `useTournamentQuery` resolves
// from it in both renderers. The shell must be a child, not a sibling: the
// server renders a suspended component's siblings before it resolves, so a
// sibling shell built the overview query empty (pending) first, and
// HydrationBoundary only fills an existing query in an effect — which never
// runs on the server. Every cache-missing first visit then streamed the
// skeleton while the browser rendered the page: a hydration mismatch that
// threw the shell away.
//
// The same holds for every OTHER read the shell makes, and those also reach
// the tab below it, so the seed carries all of them (under the shell's own
// gates). An unseeded shell read is created empty on the server before the tab
// resolves — the tab's own prefetch of that key then never applies there —
// and in the browser the shell fetches it before the tab hydrates (React
// hydrates the tab's Suspense boundary in a later pass), so the tab renders
// the data, or an "updating" badge, the server never had. Seeded and fresh,
// the shell makes no first-visit fetch at all. Per-viewer reads (the viewer's
// own registration) stay out: this render is not the viewer's.
export default async function TournamentOverviewBoundary({
  slug,
  children
}: Readonly<TournamentOverviewBoundaryProps>) {
  const overviewState = await getTournamentOverviewState(slug);

  if (overviewState.kind === "not-found") {
    // Intentional streamed soft-404: shell-first TTFB wins for valid refs
    // whose remote lookup misses.
    return <MissingPage skeleton={<TournamentShellSkeleton />} />;
  }

  if (overviewState.kind === "error") {
    // No seed: the shell's own `useTournamentQuery` fails client-side and
    // renders the shared error card itself.
    return children;
  }

  const overview = overviewState.overview;
  const queryClient = new QueryClient();
  queryClient.setQueryData(tournamentOverviewQueryOptions(slug).queryKey, overview);
  // The hero's played count (`HeroPhaseFact`), read while the tournament is played — the overview's own encounters
  // and FFA lobbies, under the same gates as `useTournamentPlayedCount`.
  const isLive = getTournamentStatusMeta(displayStatus(overview)).variant === "live";
  const bracketPlan = createBracketQueryPlan(overview, null);
  // A failed read is just left out (`prefetchQuery` swallows it, `dehydrate`
  // drops it) and the shell retries it client-side.
  await Promise.all([
    // The header's community. Not in the public directory (hidden), or the directory failed: the shell waits for the
    // viewer's own list.
    getPublicWorkspaces().then(
      (workspaces) => {
        const row = workspaces.find((item) => item.id === overview.workspace_id);
        if (!row) return;
        const { id, name, slug: communitySlug, icon_url, is_hidden } = row;
        queryClient.setQueryData(tournamentCommunityQueryOptions(id).queryKey, {
          id,
          name,
          slug: communitySlug,
          icon_url,
          is_hidden
        });
      },
      () => undefined
    ),
    // The Maps tab's present-or-absent gate in the nav.
    queryClient.prefetchQuery(mapPoolConfigsQueryOptions(overview.id)),
    // TournamentRegisterButton, rendered until the tournament ends.
    isTournamentStatusEnded(overview.status)
      ? null
      : queryClient.prefetchQuery(tournamentRegistrationFormQueryOptions(overview)),
    // The broadcast dock and the Stream tab, read only while streams show.
    areStreamsVisible(displayStatus(overview))
      ? queryClient.prefetchQuery(tournamentStreamsQueryOptions(overview.id))
      : null,
    // The Stream tab's other gate, and the Stream page's past broadcasts.
    mayHavePastBroadcasts(displayStatus(overview))
      ? queryClient.prefetchQuery(tournamentVodsQueryOptions(overview.id))
      : null,
    isLive && bracketPlan.initialStageId !== null
      ? queryClient.prefetchQuery(bracketPlan.encounters)
      : null,
    ...(isLive ? overview.stages : [])
      .filter((stage) => FFA_STAGE_TYPES.includes(stage.stage_type))
      .map((stage) => queryClient.prefetchQuery(ffaStageQueryOptions(overview.id, stage.id)))
  ]);

  return <HydrationBoundary state={dehydrate(queryClient)}>{children}</HydrationBoundary>;
}
