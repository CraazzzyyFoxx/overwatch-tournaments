"use client";

import type { ReactNode } from "react";
import {
  AlertCircle,
  Armchair,
  BarChart2,
  CheckCircle2,
  ChevronDown,
  Shuffle,
  Sparkles,
  type LucideIcon
} from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import type { Tone } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { explainBalance } from "@/components/balancer/balancer-page-helpers";
import { useRoleCodeName } from "@/hooks/useRoleName";
import { cn } from "@/lib/utils";
import type { InternalBalancePayload } from "@/types/balancer-admin.types";
import type { FeasibilityReport } from "@/types/balancer.types";

export type VariantStats = {
  mmr_std_dev?: number | null;
  off_role_count?: number | null;
  sub_role_collision_count?: number | null;
  unbalanced_count?: number | null;
  composite_score?: number | null;
  balance_objective?: number | null;
  comfort_objective?: number | null;
  balance_objective_norm?: number | null;
  comfort_objective_norm?: number | null;
  off_role_rate?: number | null;
  off_role_above_minimum?: number | null;
  feasibility?: FeasibilityReport | null;
} | null;

const LABEL_CLASS = {
  /** What tells one balance from another keeps its words longest. */
  main: { label: "@max-[64rem]/actions:sr-only", value: "hidden @max-[64rem]/actions:inline" },
  /** Who was left out and what collided: there only sometimes, and then the line is at its longest. */
  extra: { label: "@max-[93.5rem]/actions:sr-only", value: "hidden @max-[93.5rem]/actions:inline" }
};

/** One figure of the balance: its words and number, or its icon and number where the bar is short. */
function StatChip({
  icon: Icon,
  tone,
  title,
  label,
  value,
  kind = "main",
  className
}: Readonly<{
  icon: LucideIcon;
  tone: Tone;
  title: string;
  label: ReactNode;
  value: ReactNode;
  kind?: keyof typeof LABEL_CLASS;
  className?: string;
}>) {
  return (
    <Badge shape="pill" tone={tone} title={title} className={cn("h-6.5 shrink-0 gap-1.5 tabular-nums", className)}>
      <Icon className="size-3.5" aria-hidden="true" />
      <span className={LABEL_CLASS[kind].label}>{label}</span>
      <span aria-hidden className={LABEL_CLASS[kind].value}>
        {value}
      </span>
    </Badge>
  );
}

/**
 * The figures of the balance on the bar's one line (`@container/actions`), shorter as the bar gets shorter and one
 * button at its shortest. The pool diagnostics that explain *why* the balancer could not do better (per-role supply,
 * the structural off-role floor, flex headroom) sit one click away.
 */
export function BalanceStatsRow({
  stats,
  teams
}: Readonly<{ stats: VariantStats; teams: InternalBalancePayload["teams"] }>) {
  const t = useTranslations("balancerTool.page.stats");
  const reasons = useReasons(teams);
  if (!stats) {
    return null;
  }

  const feasibility = stats.feasibility ?? null;
  const roles = feasibility?.roles ?? [];
  const shortfall = roles.reduce((total, role) => total + Math.max(0, role.demand - role.supply), 0);
  const collisions = stats.sub_role_collision_count;
  const benched = stats.unbalanced_count;
  const score = stats.composite_score?.toFixed(2);
  const stdDev = stats.mmr_std_dev?.toFixed(1);

  const chips = (
    <>
      {score != null ? (
        <StatChip
          icon={Sparkles}
          tone="success"
          // The deviation too: its own chip is the first to go.
          title={[...reasons, stdDev != null ? t("stdDev", { value: stdDev }) : null].filter(Boolean).join(" ")}
          label={t("quality", { score })}
          value={score}
        />
      ) : null}
      {stdDev != null ? (
        <StatChip
          icon={BarChart2}
          tone="info"
          title={t("stdDevHint")}
          label={t("stdDev", { value: stdDev })}
          value={stdDev}
          className={score != null ? "@max-[45.5rem]/actions:hidden" : undefined}
        />
      ) : null}
      <OffRoleChip stats={stats} />
      {benched != null && benched > 0 ? (
        <StatChip
          kind="extra"
          icon={Armchair}
          tone="warning"
          title={t("benchedHint", { count: benched })}
          label={t("benched", { count: benched })}
          value={benched}
        />
      ) : null}
      {collisions != null && collisions > 0 ? (
        <StatChip
          kind="extra"
          icon={Shuffle}
          tone="accent"
          title={t("collisionsHint", { count: collisions })}
          label={t("collisions", { count: collisions })}
          value={collisions}
        />
      ) : null}
    </>
  );
  const headline = score ?? stdDev ?? stats.off_role_count;
  // Where the chips no longer fit beside the commands; the two that are there only sometimes make that earlier.
  const fold =
    (benched ?? 0) > 0 || (collisions ?? 0) > 0
      ? { row: "@max-[38rem]/actions:hidden", button: "@min-[38rem]/actions:hidden" }
      : { row: "@max-[32.25rem]/actions:hidden", button: "@min-[32.25rem]/actions:hidden" };

  return (
    <>
      <div className={cn("flex shrink-0 items-center gap-1.5", fold.row)}>
        {chips}
        {feasibility || reasons.length > 0 ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant={shortfall > 0 ? "destructive" : "outline"}
                size="xs"
                aria-label={t("poolAria")}
                className={cn(
                  "h-6.5 rounded-full tabular-nums",
                  shortfall === 0 && "text-[color:var(--aqt-fg-muted)] hover:text-[color:var(--aqt-fg)]",
                )}
              >
                {t("pool")}
                {shortfall > 0 ? ` −${shortfall}` : ""}
                <ChevronDown aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-0">
              <Reasons lines={reasons} stats={stats} />
              {feasibility ? <PoolDiagnostics stats={stats} feasibility={feasibility} /> : null}
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
      {headline != null ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t("all")}
              title={t("all")}
              className={cn("gap-1.5 px-2.5 tabular-nums", fold.button)}
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              {headline}
              <ChevronDown className="size-3" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-0">
            <div className="flex flex-wrap gap-1.5 p-3">{chips}</div>
            <Reasons lines={reasons} stats={stats} />
            {feasibility ? <PoolDiagnostics stats={stats} feasibility={feasibility} /> : null}
          </PopoverContent>
        </Popover>
      ) : null}
    </>
  );
}

/** Names told in the sentence before the rest become a number. */
const NAMED = 5;

/** Why the teams are equal, in words. They follow a move by hand, the solver's scores do not. */
function useReasons(teams: InternalBalancePayload["teams"]): string[] {
  const t = useTranslations("balancerTool.page.stats");
  const { gap, offRole } = explainBalance(teams);
  // Nothing to compare yet.
  if (gap === null) return [];
  return [
    t("gap", { gap }),
    offRole.length === 0
      ? t("offRoleNobody")
      : t("offRoleNames", { names: offRole.slice(0, NAMED).join(", "), more: Math.max(0, offRole.length - NAMED) })
  ];
}

function Reasons({ lines, stats }: Readonly<{ lines: string[]; stats: NonNullable<VariantStats> }>) {
  const t = useTranslations("balancerTool.page.stats");
  const balance = stats.balance_objective_norm ?? stats.balance_objective;
  const comfort = stats.comfort_objective_norm ?? stats.comfort_objective;
  if (lines.length === 0) return null;
  return (
    <div className="space-y-1.5 border-b border-border/60 px-3 py-2.5 text-xs wrap-anywhere">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {balance != null && comfort != null ? (
        <p className="text-label text-muted-foreground">
          {t("objectives", { balance: balance.toFixed(3), comfort: comfort.toFixed(3) })}
        </p>
      ) : null}
    </div>
  );
}

function OffRoleChip({ stats }: Readonly<{ stats: NonNullable<VariantStats> }>) {
  const t = useTranslations("balancerTool.page.stats");
  const count = stats.off_role_count;
  if (count == null) {
    return null;
  }

  const aboveMin = stats.off_role_above_minimum;
  const structuralMin = stats.feasibility?.structural_min_off_role;
  const isPerfect = count === 0;
  const isOptimal = aboveMin === 0 && count > 0;
  const rate = stats.off_role_rate != null && !isPerfect ? ` (${(stats.off_role_rate * 100).toFixed(1)}%)` : "";
  const above = aboveMin != null && aboveMin > 0 ? ` (+${aboveMin})` : "";

  const title = (() => {
    if (isPerfect) return t("offRolePerfect");
    if (isOptimal) {
      return structuralMin != null ? t("offRoleMinimum", { count }) : t("offRoleCount", { count });
    }
    if (aboveMin != null && structuralMin != null) {
      return t("offRoleAboveMin", { count, above: aboveMin, min: structuralMin });
    }
    return t("offRoleCount", { count });
  })();

  return (
    <StatChip
      icon={isPerfect || isOptimal ? CheckCircle2 : AlertCircle}
      tone={isPerfect || isOptimal ? "success" : "warning"}
      title={title + rate}
      label={
        <>
          {t("offRole", { count })}
          <span className="@max-[93.5rem]/actions:hidden">{rate}</span>
          {isOptimal ? ` (${t("optimal")})` : above}
        </>
      }
      value={count + above}
    />
  );
}

function PoolDiagnostics({
  stats,
  feasibility,
}: Readonly<{
  stats: NonNullable<VariantStats>;
  feasibility: FeasibilityReport;
}>) {
  const t = useTranslations("balancerTool.page.stats");
  const roleName = useRoleCodeName();
  const rows: Array<{ label: string; value: string; hint?: string; tone?: "warn" }> = [];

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
                    delta < 0 ? "text-rose-300" : "text-emerald-300",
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
