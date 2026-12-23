import { useTranslations } from "next-intl";

import { CardSurface } from "@/components/profile/atoms";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

/**
 * Mirrors the detail page: the crest and the name (`AchievementDetailHeader`), "How to
 * earn" with its canvas, then the earners list in its own loading rows.
 */
export default function Loading() {
  const t = useTranslations();
  return (
    <div aria-busy className="aqt-player space-y-6">
      <div className="flex min-w-0 items-center gap-4 md:gap-6 md:pt-5">
        <Skeleton className="aspect-square w-[clamp(80px,10vw,120px)] shrink-0 rounded-2xl" />
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <Skeleton className="h-10 w-72 max-w-full" />
          <Skeleton className="h-4 w-96 max-w-full" />
          <Skeleton className="h-4 w-64 max-w-full" />
        </div>
      </div>

      <CardSurface title={t("achievements.conditionText.title")}>
        <div className="space-y-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
        <Skeleton className="mt-5 h-[420px] w-full rounded-lg" />
      </CardSurface>

      <CardSurface className="min-w-0" title={t("achievements.detail.earnedBy")} flush>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="grid grid-cols-[34px_1fr_auto] items-center gap-3.5 border-b border-[color:var(--aqt-border)] px-4.5 py-2.75 last:border-b-0">
            <Skeleton className="h-4 w-5 justify-self-end" />
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-8 justify-self-end" />
          </div>
        ))}
      </CardSurface>
    </div>
  );
}
