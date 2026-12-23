import { useTranslations } from "next-intl";

import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * At `xl` the two room panels fill the viewport under the stage: the stage's
 * live bottom edge arrives as `--draft-header-h`, 34px is the gap above the
 * panels and the page's own foot.
 */
export const DRAFT_PANEL_HEIGHT_CLASS = "xl:h-[max(440px,calc(100svh_-_var(--draft-header-h,302px)_-_34px))]";

const CARDS = 8;
const TICKS = 4;
const POOL_ROWS = 9;
const TEAM_ROWS = 11;
/** The loaded roster row carries five seats. */
const TEAM_CELLS = 5;

function SkeletonRows({ kind, rows, cells }: Readonly<{ kind: "pool-row" | "team-row"; rows: number; cells: number }>) {
  return (
    <div className="grid divide-y divide-[color:var(--aqt-border)]">
      {Array.from({ length: rows }, (_, index) => (
        <div
          className={cn("flex items-center gap-3 px-4", kind === "pool-row" ? "h-13" : "h-11")}
          data-draft-skeleton={kind}
          key={index}
        >
          <Skeleton className="h-3.5 w-32 flex-none" />
          {kind === "pool-row" ? (
            <>
              <Skeleton className="ms-auto h-9 w-24 flex-none" />
              <Skeleton className="h-4 w-11 flex-none" />
            </>
          ) : (
            Array.from({ length: cells }, (_, cell) => <Skeleton className="h-8 min-w-0 flex-1" key={cell} />)
          )}
        </div>
      ))}
    </div>
  );
}

/** The room before its board: the stage (title, picks around the clock, rounds), then the pool beside the teams. */
export function DraftRoomSkeleton() {
  const t = useTranslations("draftRedesign");
  return (
    <div className="w-full min-w-0" role="status" aria-live="polite" aria-busy="true" data-skeleton-variant="draft">
      <span className="sr-only">{t("loadingTitle")}</span>
      <div aria-hidden="true" className="grid grid-cols-[minmax(0,1fr)] gap-3.5">
        <div className="@container grid grid-cols-[minmax(0,1fr)] gap-3.5" data-draft-skeleton="stage">
          <div className="flex items-center gap-3">
            <Skeleton className="size-11 rounded-lg max-md:size-9" />
            <Skeleton className="h-8 w-72 max-w-[60%]" />
            <Skeleton className="h-6 w-20 rounded-full" data-draft-skeleton="status-pill" />
          </div>
          <div className="grid grid-cols-2 gap-2 @2xl:flex" data-draft-skeleton="train">
            <Skeleton
              className="order-first col-span-2 h-31 rounded-xl @2xl:order-none @2xl:w-[25rem] @2xl:shrink-0"
              data-draft-skeleton="timer"
            />
            {Array.from({ length: CARDS }, (_, index) => (
              <Skeleton
                className={cn(
                  "h-24 rounded-xl @2xl:h-31 @2xl:flex-1",
                  index > 1 && "@max-4xl:hidden",
                  index > 3 && "@max-6xl:hidden",
                  index > 5 && "@max-7xl:hidden"
                )}
                key={index}
              />
            ))}
          </div>
          <div className="flex gap-4" data-draft-skeleton="rounds">
            {Array.from({ length: TICKS }, (_, index) => (
              <div className="grid flex-1 gap-1.5" key={index}>
                <Skeleton className="h-3 w-14" />
                <Skeleton className="h-2" />
              </div>
            ))}
          </div>
        </div>

        {/* Below `xl` the loaded room switches panels with a full-width tab bar over one panel at natural height. */}
        <div className="flex gap-2 xl:hidden" data-draft-skeleton="tab-bar">
          <Skeleton className="h-11 flex-1 rounded-lg" />
          <Skeleton className="h-11 flex-1 rounded-lg" />
        </div>
        <div className="flex min-w-0 items-start gap-3.5 pb-5">
          <Card asChild className={cn("min-w-0 grow basis-0 overflow-hidden", DRAFT_PANEL_HEIGHT_CLASS)}>
            <section data-draft-skeleton="pool">
              <div className="flex h-13 items-center gap-4 border-b border-[color:var(--aqt-border)] px-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="ms-auto h-8 w-52 max-sm:hidden" />
              </div>
              <div className="flex gap-2 border-b border-[color:var(--aqt-border)] px-4 py-3">
                {Array.from({ length: TICKS }, (_, index) => (
                  <Skeleton className="h-15 flex-1 rounded-lg" key={index} />
                ))}
              </div>
              <SkeletonRows kind="pool-row" rows={POOL_ROWS} cells={1} />
            </section>
          </Card>
          <Card
            asChild
            className={cn("hidden min-w-0 grow-[1.6] basis-0 overflow-hidden xl:block", DRAFT_PANEL_HEIGHT_CLASS)}
          >
            <section data-draft-skeleton="teams">
              <div className="flex h-13 items-center gap-4 border-b border-[color:var(--aqt-border)] px-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 w-28" />
              </div>
              <div className="flex gap-2 border-b border-[color:var(--aqt-border)] px-4 py-3">
                <Skeleton className="h-8 w-20 rounded-lg" />
                <Skeleton className="h-8 w-20 rounded-lg" />
                <Skeleton className="h-8 w-16 rounded-lg" />
                <Skeleton className="ms-auto h-8 w-56 rounded-lg" />
              </div>
              <SkeletonRows kind="team-row" rows={TEAM_ROWS} cells={TEAM_CELLS} />
            </section>
          </Card>
        </div>
      </div>
    </div>
  );
}
