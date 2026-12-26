"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { TONE_TEXT, type Tone } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { balanceFigures } from "@/components/balancer/balance-figures";
import { calculateTeamAverageValueFromPayload } from "@/components/balancer/balancer-page-helpers";
import { useRoleCodeName } from "@/hooks/useRoleName";
import { useFormatter } from "@/lib/datetime/client";
import { formatDecimal } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { InternalBalancePayload } from "@/types/balancer-admin.types";
import type { FeasibilityReport } from "@/types/balancer.types";

import { TeamDistribution } from "./TeamDistribution";

type BalanceStatistics = NonNullable<InternalBalancePayload["statistics"]>;

/** One fact of the line: its name and its value, coloured only when it asks for attention. */
function Figure({ label, title, tone, children }: Readonly<{ label: string; title?: string; tone?: Tone; children: ReactNode }>) {
  return (
    <div className="flex items-baseline gap-1.5" title={title}>
      <dt className="text-[color:var(--aqt-fg-dim)]">{label}</dt>
      <dd className={cn("font-semibold tabular-nums", tone ? TONE_TEXT[tone] : "text-[color:var(--aqt-fg)]")}>{children}</dd>
    </div>
  );
}

/**
 * How good the balance on screen is, as one line of facts. What explains a figure opens from it: the spread shows
 * where every team stands, the pool why the balancer could not do better. Who was left out is not counted here, the
 * teams name them.
 */
export function BalanceStatsRow({
  payload,
  edited
}: Readonly<{
  payload: InternalBalancePayload;
  /** Players were moved since the solver ran: its score speaks of teams that are no longer on screen. */
  edited: boolean;
}>) {
  const t = useTranslations("balancerTool.page.stats");
  const tDistribution = useTranslations("balancerTool.page.distribution");
  const format = useFormatter();
  const { teams } = payload;
  if (teams.length === 0) return null;

  const stats: BalanceStatistics = payload.statistics ?? {};
  const { deviation, spread, offRole, collisions } = balanceFigures(payload);
  const mean = Math.round(teams.reduce((sum, team) => sum + calculateTeamAverageValueFromPayload(team), 0) / teams.length);
  const { feasibility } = stats;
  const shortfall = (feasibility?.roles ?? []).reduce((total, role) => total + Math.max(0, role.demand - role.supply), 0);
  const objective = (normalized: number | null | undefined, raw: number | null | undefined) =>
    (normalized ?? raw)?.toFixed(3) ?? "—";

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-caption">
      <dl className="contents">
        <Figure label={tDistribution("avg")}>{mean}</Figure>
        {deviation !== null ? (
          <Figure label={t("stdDev")} title={t("stdDevHint")}>
            {formatDecimal(format, deviation, 1)}
          </Figure>
        ) : null}
        {offRole !== null ? <OffRoleFigure stats={stats} count={offRole} /> : null}
        {collisions ? (
          <Figure label={t("collisionsLabel")} title={t("collisionsHint", { count: collisions })}>
            {collisions}
          </Figure>
        ) : null}
        {stats.composite_score != null && !edited ? (
          <Figure
            label={t("quality")}
            title={`${t("qualityHint")}\n${t("objectives", {
              balance: objective(stats.balance_objective_norm, stats.balance_objective),
              comfort: objective(stats.comfort_objective_norm, stats.comfort_objective)
            })}`}
          >
            {formatDecimal(format, stats.composite_score)}
          </Figure>
        ) : null}
      </dl>

      {spread ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="xs" className="group/trigger">
              {tDistribution("spread")}
              <span className="tabular-nums text-[color:var(--aqt-fg)]">{spread}</span>
              <ChevronDown aria-hidden className={triggerChevronClass} />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[min(34rem,calc(100vw-2rem))] p-4">
            <h3 className="mb-3 text-body font-semibold">{tDistribution("title")}</h3>
            <TeamDistribution teams={teams} />
          </PopoverContent>
        </Popover>
      ) : null}

      {feasibility ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="xs" aria-label={t("poolAria")} className="group/trigger">
              {t("pool")}
              {shortfall > 0 ? <span className={cn("tabular-nums", TONE_TEXT.danger)}>−{shortfall}</span> : null}
              <ChevronDown aria-hidden className={triggerChevronClass} />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-0">
            <PoolDiagnostics stats={stats} feasibility={feasibility} />
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}

/** Players off the role they asked for, against the least this pool allows. */
function OffRoleFigure({ stats, count }: Readonly<{ stats: BalanceStatistics; count: number }>) {
  const t = useTranslations("balancerTool.page.stats");
  const above = stats.off_role_above_minimum;
  const min = stats.feasibility?.structural_min_off_role;

  const title = (() => {
    if (count === 0) return t("offRolePerfect");
    if (above === 0 && min != null) return t("offRoleMinimum", { count });
    if (above != null && min != null) return t("offRoleAboveMin", { count, above, min });
    return t("offRoleCount", { count });
  })();

  return (
    <Figure label={t("offRole")} title={title} tone={above != null && above > 0 ? "warning" : undefined}>
      {count}
      {count > 0 && above === 0 ? (
        <span className="font-normal text-[color:var(--aqt-fg-dim)]"> · {t("optimal")}</span>
      ) : above != null && above > 0 ? (
        ` (+${above})`
      ) : null}
    </Figure>
  );
}

function PoolDiagnostics({
  stats,
  feasibility,
}: Readonly<{
  stats: BalanceStatistics;
  feasibility: FeasibilityReport;
}>) {
  const t = useTranslations("balancerTool.page.stats");
  const roleName = useRoleCodeName();
  const rows: Array<{ label: string; value: string; hint?: string }> = [];

  if (feasibility.structural_min_off_role > 0) {
    rows.push({
      label: t("offRoleFloor"),
      value: String(feasibility.structural_min_off_role),
      hint: t("offRoleFloorHint"),
    });
  }
  rows.push({ label: t("flexPlayers"), value: String(feasibility.flex_player_count) });
  if (stats.sub_role_collision_count === 0) {
    rows.push({ label: t("collisionsLabel"), value: "0" });
  }
  if (stats.unbalanced_count === 0) {
    rows.push({ label: t("benchedLabel"), value: "0" });
  }

  return (
    <div className="text-xs">
      <Eyebrow as="div" tone="muted" className="border-b border-border/60 px-3 py-2">
        {t("roleSupply")}
      </Eyebrow>
      <Table className="text-label">
        <TableBody>
          {feasibility.roles.map((role) => {
            const delta = role.supply - role.demand;

            return (
              <TableRow key={role.role} className="border-border/40">
                <TableHead
                  scope="row"
                  className="h-auto px-3 py-1.5 font-medium normal-case tracking-normal text-foreground"
                >
                  {roleName(role.role)}
                </TableHead>
                <TableCell className="px-0 py-1.5 text-right tabular-nums text-muted-foreground">
                  {role.supply}/{role.demand}
                </TableCell>
                <TableCell className="py-1.5 pl-2 pr-0 text-right tabular-nums text-muted-foreground">
                  {role.flex_supply > 0 ? t("flexSupply", { count: role.flex_supply }) : ""}
                </TableCell>
                <TableCell
                  className={cn(
                    "px-3 py-1.5 text-right font-medium tabular-nums",
                    delta < 0 ? TONE_TEXT.danger : TONE_TEXT.success,
                  )}
                >
                  {delta < 0 ? t("short", { count: -delta }) : delta > 0 ? `+${delta}` : t("even")}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <dl className="border-t border-border/60">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-3 px-3 py-1.5">
            <dt className="text-muted-foreground">
              {row.label}
              {row.hint ? <p className="mt-0.5 text-label text-muted-foreground/70">{row.hint}</p> : null}
            </dt>
            <dd className="shrink-0 font-medium tabular-nums text-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
