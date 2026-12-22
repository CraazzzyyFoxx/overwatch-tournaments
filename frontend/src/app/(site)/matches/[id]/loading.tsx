import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

/** Mirrors the map page: the crumbs, the mode's badge with the map's name, the score, the log line, the table. */
export default function Loading() {
  return (
    <div aria-busy className="flex flex-col gap-4">
      <div className="mb-2 grid gap-6 md:pt-3">
        <Skeleton className="h-5 w-56" />
        <div className="flex flex-wrap items-center justify-between gap-x-10 gap-y-6">
          <div className="flex items-center gap-4">
            <Skeleton className="size-14 shrink-0 rounded-xl" />
            <div className="grid gap-2">
              <Skeleton className="h-10 w-52" />
              <Skeleton className="h-4 w-44" />
            </div>
          </div>
          <Skeleton className="h-29 w-60 rounded-xl" />
        </div>
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-11 w-full rounded-lg" />
      <Skeleton className="h-[34rem] w-full rounded-xl" />
    </div>
  );
}
