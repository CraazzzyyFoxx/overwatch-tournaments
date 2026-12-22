import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

/** The player header while it loads: its own grid, so nothing jumps when it streams in. */
const UserHeaderSkeleton = () => (
  <div className="aqt-player grid gap-5 pb-1 md:pt-5">
    <div className="flex items-center gap-4 md:gap-6">
      <Skeleton className="size-16 shrink-0 rounded-2xl md:size-[88px]" />
      <div className="flex min-w-0 flex-col gap-3">
        <Skeleton className="h-10 w-72 max-w-full" />
        <Skeleton className="h-3.5 w-52 max-w-full" />
      </div>
    </div>
    <Skeleton className="h-[7.5rem] w-full rounded-xl" />
  </div>
);

export default UserHeaderSkeleton;
