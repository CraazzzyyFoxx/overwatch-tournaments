"use client";

import { useTranslations } from "next-intl";

import { StatBand } from "@/components/site/StatBand";
import type { GlossaryTerm } from "@/disciplines/overwatch/analytics/analytics-glossary";
import type { KpiTone, KpiVM } from "@/disciplines/overwatch/analytics/analytics.helpers";
import { useFormatter } from "@/lib/datetime/client";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { moveTone } from "./DeltaText";
import InfoDot from "./InfoDot";

/** Colour only where the figure is a direction (DESIGN.md §2): climbers gain, droppers lose; the rest stay neutral. */
const VALUE_COLOR: Partial<Record<KpiTone, string>> = { up: moveTone(1), down: moveTone(-1) };

interface KpiStatsProps {
  kpis: KpiVM[];
  onExplain: (term: GlossaryTerm) => void;
}

/** The board's six headline figures, each with its glossary explainer. */
export default function KpiStats({ kpis, onExplain }: Readonly<KpiStatsProps>) {
  const t = useTranslations();
  const format = useFormatter();

  return (
    <StatBand
      label={t("common.analytics")}
      stats={kpis.map((kpi) => ({
        key: kpi.id,
        label: (
          <span className="inline-flex items-center gap-0.5">
            {t(`analytics.community.kpi.${kpi.id}`)}
            <InfoDot term={kpi.glossaryTerm} onExplain={onExplain} />
          </span>
        ),
        value:
          kpi.id === "avgConfidence"
            ? format.number(kpi.value, { style: "percent", maximumFractionDigits: 0 })
            : format.number(kpi.value),
        // A zero is no gain and no loss.
        color: kpi.value === 0 ? undefined : VALUE_COLOR[kpi.tone],
        note: t(`analytics.community.kpi.${kpi.id}Foot`)
      }))}
    />
  );
}

/** The band's footprint while the result loads, so the page does not move when it lands. */
export function KpiStatsSkeleton() {
  return <Skeleton className="h-[112px] w-full rounded-xl" />;
}
