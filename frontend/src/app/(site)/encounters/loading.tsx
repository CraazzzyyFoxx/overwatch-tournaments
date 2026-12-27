import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { EncountersListSkeleton } from "./_components/EncountersList";

/** The page's outline: its name with the week's line, the toolbar, then the list. */
export default function Loading() {
  return (
    <div aria-busy className="flex flex-col gap-6">
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-md max-w-full" />
      </div>
      <div className="flex flex-col gap-6">
        <div className="flex justify-between gap-4">
          <Skeleton className="h-8 w-80 max-w-full" />
          <Skeleton className="h-8 w-lg max-lg:hidden" />
        </div>
        <EncountersListSkeleton />
      </div>
    </div>
  );
}
