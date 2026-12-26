import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { TournamentPredictionsSkeleton } from "../_components/TournamentSkeletons";

/** The page draws its switch at once, so here a block holds its row. */
export default function Loading() {
  return (
    <div className="grid gap-4">
      <Skeleton className="h-8 w-56" />
      <TournamentPredictionsSkeleton />
    </div>
  );
}
