import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface Stat {
  key: string;
  label: ReactNode;
  value: ReactNode;
  /** One line that says what the figure is measured against. */
  note?: ReactNode;
  /** Quality only (a winrate, a gain or a loss); never decoration. */
  color?: string;
}

/** Equal columns that always close: every count divides its grid, so no figure is left alone on a row. */
const COLUMNS: Record<number, string> = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3 max-sm:[&>:last-child]:col-span-2",
  4: "grid-cols-2 lg:grid-cols-4",
  5: "grid-cols-2 lg:grid-cols-5 max-lg:[&>:last-child]:col-span-2",
  6: "grid-cols-2 md:grid-cols-3 xl:grid-cols-6"
};

/**
 * A page's headline figures as one ruled panel across the content's full width. For pages whose figures are their
 * subject (a player, a tournament's analytics); a list page states its size beside the title instead (`PageHero`).
 */
export function StatBand({
  label,
  stats,
  className
}: Readonly<{ label: string; stats: readonly Stat[]; className?: string }>) {
  return (
    <dl
      aria-label={label}
      className={cn(
        "grid gap-px overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-border)]",
        COLUMNS[stats.length],
        className
      )}
    >
      {stats.map((stat) => (
        <div
          key={stat.key}
          className="flex min-w-0 flex-col bg-[color:var(--aqt-card)] px-4 py-3.5 md:px-5 md:py-4"
        >
          <dt className="text-caption text-[color:var(--aqt-fg-muted)]">{stat.label}</dt>
          {/* A long value (a map's name, "23 мин 24 с") takes a second line in a phone's half-width cell. */}
          <dd
            className="mt-1.5 flex min-h-8 items-center font-onest text-headline font-semibold leading-8 tabular-nums wrap-anywhere"
            style={{ color: stat.color ?? "var(--aqt-fg)" }}
          >
            {stat.value}
          </dd>
          {stat.note ? (
            <dd className="aqt-tnum mt-1.5 text-caption text-[color:var(--aqt-fg-dim)]">
              {stat.note}
            </dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}
