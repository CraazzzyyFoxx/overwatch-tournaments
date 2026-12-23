"use client";

import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import { useTranslations } from "next-intl";

import { formatMetricValue } from "@/app/(site)/users/compare/utils";
import { useFormatter } from "@/lib/datetime/client";
import { formatDecimal, formatPercent } from "@/lib/format";

interface TrendDeltaProps {
  delta: number | null;
  deltaPercent: number | null;
  /** The two figures are percentages: they differ by points, and a percentage of a percentage would mislead. */
  share?: boolean;
  betterWorse?: "better" | "worse" | "equal" | null;
}

const TrendDelta = ({ delta, deltaPercent, share = false, betterWorse }: TrendDeltaProps) => {
  const t = useTranslations();
  const format = useFormatter();
  if (delta === null || !Number.isFinite(delta) || betterWorse === null || betterWorse === undefined) {
    return <span className="text-[color:var(--aqt-fg-dim)]">—</span>;
  }
  const percent = deltaPercent !== null ? ` (${formatPercent(format, deltaPercent / 100, 1)})` : "";
  const text = share
    ? t("users.career.heroes.points", { value: formatDecimal(format, delta * 100, 1) })
    : `${formatMetricValue(format, delta)}${percent}`;

  if (betterWorse === "equal") {
    return (
      <span className="aqt-tnum inline-flex items-center gap-1 text-caption text-[color:var(--aqt-fg-dim)]">
        <Minus className="h-3.5 w-3.5" aria-hidden />
        <span className="tabular-nums">{text}</span>
      </span>
    );
  }

  const isBetter = betterWorse === "better";
  const Icon = isBetter ? TrendingUp : TrendingDown;

  return (
    <span
      className="aqt-tnum inline-flex items-center gap-1 text-caption font-semibold tabular-nums"
      style={{ color: isBetter ? "var(--aqt-emerald)" : "var(--aqt-rose)" }}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      <span className="tabular-nums">{text}</span>
    </span>
  );
};

export default TrendDelta;
