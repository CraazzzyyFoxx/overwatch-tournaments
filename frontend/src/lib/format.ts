import type { Formatter } from "@/lib/datetime";

/** Only `number` is needed here; `useFormatter()` and `await getFormatter()` both satisfy it. */
export type NumberFormatter = Pick<Formatter, "number">;

/** A 0–1 fraction the way the reader's language writes it: "50,9 %", "50.9%". */
export const formatPercent = (format: NumberFormatter, fraction: number, digits = 0): string =>
  format.number(Number.isFinite(fraction) ? fraction : 0, { style: "percent", maximumFractionDigits: digits });

/** Always `digits` decimals ("2,50"), so the figures of a column line up. */
export const formatDecimal = (format: NumberFormatter, value: number, digits = 2): string =>
  format.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** For a cell a few characters wide: thousands as "12,5k", the rest to two decimals. */
export const formatCompact = (format: NumberFormatter, value: number): string =>
  Math.abs(value) >= 1000 ? `${formatDecimal(format, value / 1000, 1)}k` : formatDecimal(format, value);

/** Intl puts a plain space before a unit; the figure and its unit must not part at a line's end. */
const unit = (format: NumberFormatter, value: number, name: "hour" | "minute" | "second"): string =>
  format.number(value, { style: "unit", unit: name, unitDisplay: "narrow" }).replace(" ", "\u00a0");

/** Playing time to the minute, in the reader's own units: "18 ч 43 мин", "18h 43m". */
export const formatSeconds = (format: NumberFormatter, seconds: number): string => {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  return minutes < 60
    ? unit(format, minutes, "minute")
    : `${unit(format, Math.floor(minutes / 60), "hour")} ${unit(format, minutes % 60, "minute")}`;
};

/** Seconds as `m:ss`: `754` → `12:34`. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The length of a map or a series, to the second: "13 мин 32 с", "1h 4m 30s"; `null` when none was recorded. */
export const formatLength = (format: NumberFormatter, seconds: number | null | undefined): string | null => {
  const total = Math.round(seconds ?? 0);
  if (!(total > 0)) return null;
  const parts = [
    [Math.floor(total / 3600), "hour"],
    [Math.floor((total % 3600) / 60), "minute"],
    [total % 60, "second"]
  ] as const;
  return parts
    .slice(parts.findIndex(([value]) => value > 0))
    .map(([value, name]) => unit(format, value, name))
    .join(" ");
};
