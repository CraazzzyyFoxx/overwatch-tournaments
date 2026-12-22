import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

/** The room before its reads: the crumbs, the scoreboard, the maps, the pool. */
export function RoomSkeleton() {
  return (
    <div className="grid gap-5" aria-hidden>
      <Skeleton className="h-9 w-80 max-w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-36 w-full rounded-xl" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
