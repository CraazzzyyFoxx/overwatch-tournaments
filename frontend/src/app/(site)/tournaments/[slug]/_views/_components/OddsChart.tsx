"use client";

import { useTranslations } from "next-intl";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig
} from "@/components/ui/chart";

export interface OddsLine {
  teamId: number;
  name: string;
  color: string;
}

export interface OddsPoint {
  /** How many series had been played. */
  series: number;
  /** The same, or half a step on where the bracket moved the chances and no series did. */
  x: number;
  title: Readonly<Record<string, number>>;
}

/** The lines alone, apart so that recharts loads only for a tournament that has them; `OddsHistory` says it in words. */
export default function OddsChart({
  label,
  lines,
  points,
  percent,
  chance
}: Readonly<{
  label: string;
  lines: readonly OddsLine[];
  points: readonly OddsPoint[];
  percent: (value: number) => string;
  /** The chance of a team at a point, in words. */
  chance: (value: number, point: OddsPoint) => string;
}>) {
  const t = useTranslations("tournamentDetail.odds");
  const config: ChartConfig = Object.fromEntries(
    lines.map((line) => [`team${line.teamId}`, { label: line.name, color: line.color }])
  );
  const peak = Math.max(
    ...points.flatMap((point) => lines.map((line) => point.title[line.teamId] ?? 0))
  );
  const top = [0.2, 0.4, 0.6].find((value) => peak <= value) ?? 1;

  return (
    <ChartContainer config={config} className="aspect-auto h-50 w-full">
      <LineChart
        accessibilityLayer
        aria-label={label}
        data={[...points]}
        margin={{ left: 0, right: 8, top: 8, bottom: 0 }}
      >
        {/* No `stroke`: recharts' `#ccc` default is what ChartContainer restyles to the themed border. */}
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis
          dataKey="x"
          type="number"
          domain={["dataMin", "dataMax"]}
          allowDecimals={false}
          tickLine={false}
          axisLine={false}
          tickMargin={6}
          minTickGap={24}
        />
        <YAxis
          width={44}
          domain={[0, top]}
          ticks={[0, top / 2, top]}
          tickLine={false}
          axisLine={false}
          tickFormatter={percent}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) => {
                const point: OddsPoint | undefined = payload[0]?.payload;
                if (!point) return null;
                if (point.x !== point.series) return t("afterChange", { count: point.series });
                return point.series === 0 ? t("start") : t("afterSeries", { count: point.series });
              }}
              formatter={(value, name, item) => (
                <>
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-xs"
                    style={{ backgroundColor: item.color }}
                  />
                  <span className="min-w-0 flex-1 truncate text-[color:var(--aqt-fg-muted)]">
                    {config[name as string]?.label ?? name}
                  </span>
                  <span className="aqt-tnum font-medium text-[color:var(--aqt-fg)]">
                    {chance(Number(value), item.payload)}
                  </span>
                </>
              )}
            />
          }
        />
        {lines.map((line) => (
          <Line
            key={line.teamId}
            dataKey={(point: OddsPoint) => point.title[line.teamId]}
            name={`team${line.teamId}`}
            type="linear"
            stroke={line.color}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, strokeWidth: 0 }}
          />
        ))}
      </LineChart>
    </ChartContainer>
  );
}
