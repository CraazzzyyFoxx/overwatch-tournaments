"use client";

import { useTranslations } from "next-intl";

import type { PrizePool } from "@/types/tournament.types";

import { usePrizeText } from "../../_components/usePrizeText";
import { OverviewSection } from "./OverviewCards";

/** The split by place until there is a podium to put it on; the total is the hero's. */
export function OverviewPrizesCard({ pool }: Readonly<{ pool: PrizePool }>) {
  const t = useTranslations("tournamentDetail.prizes");
  const text = usePrizeText(pool);
  return (
    <OverviewSection title={t("title")}>
      <dl className="divide-y divide-[color:var(--aqt-border)]">
        {pool.places.map((row) => (
          <div
            key={row.place_from}
            className="flex items-baseline justify-between gap-4 py-2 first:pt-0 last:pb-0"
          >
            <dt className="shrink-0 text-caption text-[color:var(--aqt-fg-muted)]">
              {text.place(row)}
            </dt>
            <dd className="aqt-tnum min-w-0 text-end text-body font-semibold wrap-break-word">
              {text.prize(row)}
            </dd>
          </div>
        ))}
      </dl>
    </OverviewSection>
  );
}
