import { SectionStack } from "@/components/site/open-layout";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { HallOfFameSkeleton } from "../_components/HallOfFame";
import { NowInCommunitySkeleton } from "../_components/NowInCommunity";

/** Mirrors `CommunityPage`: the header, the champions, then the figures and leaders. */
export default function Loading() {
  return (
    <SectionStack>
      <div aria-busy className="flex items-center gap-4 md:gap-6 md:pt-5">
        <Skeleton className="size-16 shrink-0 rounded-2xl md:size-[88px]" />
        <div className="grid gap-3">
          <Skeleton className="h-10 w-64 max-w-full" />
          <Skeleton className="h-4 w-44" />
        </div>
      </div>
      <NowInCommunitySkeleton />
      <HallOfFameSkeleton />
    </SectionStack>
  );
}
