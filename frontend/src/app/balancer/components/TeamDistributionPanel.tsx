import { useMemo, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { useLocalStorageState } from "@/hooks/useLocalStorageState";
import { calculateTeamAverageFromPayload } from "@/components/balancer/balancer-page-helpers";
import type { BalanceVariant } from "@/components/balancer/workspace-helpers";

import { TeamDistribution } from "./TeamDistribution";

type TeamDistributionPanelProps = {
  variant: BalanceVariant;
  variantSelector?: ReactNode;
};

export function TeamDistributionPanel({ variant, variantSelector }: Readonly<TeamDistributionPanelProps>) {
  const t = useTranslations("balancerTool.page.distribution");
  const [collapsed, setCollapsed] = useLocalStorageState<boolean>(
    "balancer:distribution-collapsed",
    true
  );

  const teamAverages = useMemo(
    () => variant.payload.teams.map(calculateTeamAverageFromPayload),
    [variant.payload.teams]
  );

  const average =
    teamAverages.length > 0
      ? Math.round(teamAverages.reduce((s, v) => s + v, 0) / teamAverages.length)
      : null;
  const min = teamAverages.length > 0 ? Math.min(...teamAverages) : null;
  const max = teamAverages.length > 0 ? Math.max(...teamAverages) : null;
  const spread = min != null && max != null ? max - min : null;
  const stats = variant.payload.statistics ?? null;

  return (
    <Card className="px-3 py-2">
      {variantSelector ? <div className="mb-2">{variantSelector}</div> : null}
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <Eyebrow>{t("title")}</Eyebrow>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums text-[color:var(--aqt-fg-muted)]">
            <span>
              <span className="text-[color:var(--aqt-fg-dim)]">{t("avg")}</span>{" "}
              <span className="font-semibold text-cyan-300">
                {average ?? stats?.average_mmr ?? "-"}
              </span>
            </span>
            <span>
              <span className="text-[color:var(--aqt-fg-dim)]">{t("spread")}</span>{" "}
              <span className="font-semibold text-amber-300">{spread ?? "-"}</span>
            </span>
            <span>
              <span className="text-[color:var(--aqt-fg-dim)]">{t("range")}</span> {min ?? "-"}
              {min != null && max != null ? `–${max}` : ""}
            </span>
            <span>
              <span className="text-[color:var(--aqt-fg-dim)]">σ</span>{" "}
              {stats?.mmr_std_dev != null ? stats.mmr_std_dev.toFixed(1) : "-"}
            </span>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          // The value, not an updater: the hook writes and announces inside it, which toggled twice.
          onClick={() => setCollapsed(!collapsed)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? t("expand") : t("collapse")}
          className="shrink-0 text-[color:var(--aqt-fg-dim)]"
        >
          {collapsed ? <ChevronDown aria-hidden="true" /> : <ChevronUp aria-hidden="true" />}
        </Button>
      </div>

      {collapsed ? null : (
        <div className="mt-2 rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] px-3 py-2">
          <TeamDistribution teams={variant.payload.teams} />
        </div>
      )}
    </Card>
  );
}
