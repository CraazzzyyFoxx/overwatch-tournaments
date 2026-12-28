import { useTranslations } from "next-intl";

import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * At `xl` the two room panels fill the viewport under the stage: the stage's
 * live bottom edge arrives as `--draft-header-h`, 34px is the gap above the
 * panels and the page's own foot.
 */
export const DRAFT_PANEL_HEIGHT_CLASS = "xl:h-[max(440px,calc(100svh_-_var(--draft-header-h,280px)_-_34px))]";

const TILES = 4;
const POOL_ROWS = 9;
const TEAM_ROWS = 8;
/** The loaded roster row carries five seats. */
const TEAM_CELLS = 5;

/** The room before its board: the stage (title, the turn on the clock), then the pool beside the teams. */
export function DraftRoomSkeleton() {
  const t = useTranslations("draftRedesign");
  return (
    <div className="w-full min-w-0" role="status" aria-live="polite" aria-busy="true" data-skeleton-variant="draft">
      <span className="sr-only">{t("loadingTitle")}</span>
      <div aria-hidden="true" className="grid grid-cols-[minmax(0,1fr)] gap-3.5">
        <div className="@container grid grid-cols-[minmax(0,1fr)] gap-3.5" data-draft-skeleton="stage">
          <div className="flex min-h-15.75 items-center gap-3.5">
            <Skeleton className="size-13 shrink-0 rounded-xl max-sm:size-11" />
            <div className="grid min-w-0 flex-1 gap-2.5">
              <div className="flex items-center gap-3">
                <Skeleton className="h-7 w-96 max-w-[60%]" />
                <Skeleton className="h-6 w-20 rounded-full" data-draft-skeleton="status-pill" />
              </div>
              <Skeleton className="h-4 w-80 max-w-full" />
            </div>
          </div>
          {/* The turn stacks its two halves in a narrower room, and its figures on a phone. */}
          <Skeleton className="h-75 rounded-xl @xl:h-61.5 @4xl:h-34.5" data-draft-skeleton="turn" />
        </div>

        {/* Below `xl` the loaded room switches panels with a full-width tab bar over one panel at natural height. */}
        <div className="flex gap-2 xl:hidden" data-draft-skeleton="tab-bar">
          <Skeleton className="h-11 flex-1 rounded-lg" />
          <Skeleton className="h-11 flex-1 rounded-lg" />
        </div>
        <div className="flex min-w-0 items-start gap-3.5 pb-5">
          <Card asChild className={cn("min-w-0 grow-[1.1] basis-0 overflow-hidden", DRAFT_PANEL_HEIGHT_CLASS)}>
            <section data-draft-skeleton="pool">
              <div className="flex h-12 items-center gap-4 border-b border-[color:var(--aqt-border)] px-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="ms-auto h-8 w-64 max-sm:hidden" />
              </div>
              <div className="flex gap-2 border-b border-[color:var(--aqt-border)] px-4 py-3">
                {Array.from({ length: TILES }, (_, index) => (
                  <Skeleton className="h-10 flex-1 rounded-lg" key={index} />
                ))}
              </div>
              <div className="h-14 border-b border-[color:var(--aqt-border)]" />
              <div className="grid divide-y divide-[color:var(--aqt-border)]">
                {Array.from({ length: POOL_ROWS }, (_, index) => (
                  <div className="flex h-13 items-center gap-3 px-4" data-draft-skeleton="pool-row" key={index}>
                    <Skeleton className="h-3.5 w-32 flex-none" />
                    <Skeleton className="ms-auto h-6 w-24 flex-none" />
                    <Skeleton className="h-4 w-11 flex-none" />
                  </div>
                ))}
              </div>
            </section>
          </Card>
          <Card
            asChild
            className={cn("hidden min-w-0 grow basis-0 overflow-hidden xl:block", DRAFT_PANEL_HEIGHT_CLASS)}
          >
            <section data-draft-skeleton="teams">
              <div className="flex h-12 items-center gap-4 border-b border-[color:var(--aqt-border)] px-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 w-16" />
                <Skeleton className="ms-auto h-4 w-40" />
              </div>
              <div className="h-10 border-b border-[color:var(--aqt-border)]" />
              <div className="grid divide-y divide-[color:var(--aqt-border)]">
                {Array.from({ length: TEAM_ROWS }, (_, index) => (
                  <div className="grid gap-2 px-4 pb-2 pt-3" data-draft-skeleton="team-row" key={index}>
                    <div className="flex justify-between">
                      <Skeleton className="h-3.5 w-32" />
                      <Skeleton className="h-3.5 w-24" />
                    </div>
                    <div className="flex gap-1">
                      {Array.from({ length: TEAM_CELLS }, (_, cell) => (
                        <Skeleton className="h-8 min-w-0 flex-1" key={cell} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </Card>
        </div>
      </div>
    </div>
  );
}
