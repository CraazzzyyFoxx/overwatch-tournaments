"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { cn } from "@/lib/utils";
import { RARITY_ORDER, rarityRanges, rarityVarClass, type Rarity } from "@/lib/achievements/rarity";

/** A tier's share of the bar; `null` when its figure is not a plain count ("3 / 35"). */
const countOf = (value: ReactNode) => (typeof value === "number" ? value : null);

interface RarityStripProps {
  /** Big figure per tier (a count, or "earned / total"). */
  values: Record<Rarity, ReactNode>;
  active: Rarity | null;
  onToggle: (rarity: Rarity | null) => void;
  className?: string;
}

/**
 * The rarity distribution, doubling as the rarity filter: one pressable cell per
 * tier, tier hue on the leading edge only. Pressing the active tier clears it.
 * Tints come from `--rar`, set per tier by `rarityVarClass` (`lib/achievements/rarity.ts`).
 */
export function RarityStrip({ values, active, onToggle, className }: RarityStripProps) {
  const t = useTranslations();
  const ranges = rarityRanges(t);
  const counts = RARITY_ORDER.map((r) => countOf(values[r]));
  const drawn = counts.every((count) => count !== null) && counts.some((count) => count > 0);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]",
        className
      )}
    >
      {drawn ? (
        <div aria-hidden className="flex gap-0.5 px-4 pt-4 md:px-5">
          {RARITY_ORDER.map((r, index) =>
            counts[index] ? (
              <span
                key={r}
                className={cn(
                  rarityVarClass(r),
                  "h-2.5 min-w-1 bg-[hsl(var(--rar))] transition-opacity duration-150 first:rounded-l-full last:rounded-r-full",
                  active && active !== r && "opacity-25"
                )}
                style={{ flexGrow: counts[index] ?? 0 }}
              />
            ) : null
          )}
        </div>
      ) : null}
      <div
        role="group"
        aria-label={t("achievements.rarityFilter")}
        className="grid grid-cols-2 gap-1 p-2 min-[440px]:grid-cols-3 lg:grid-cols-6"
      >
        {RARITY_ORDER.map((r) => {
          const pressed = active === r;
          return (
            <RowButton
              key={r}
              aria-pressed={pressed}
              onClick={() => onToggle(pressed ? null : r)}
              className={cn(
                rarityVarClass(r),
                "flex flex-col gap-1 rounded-lg px-2 py-2 transition-[background-color,opacity] duration-150 md:px-3",
                pressed && "bg-[hsl(var(--rar)/0.12)] hover:bg-[hsl(var(--rar)/0.16)]",
                active && !pressed && "opacity-60 hover:opacity-100"
              )}
            >
              <span className="flex items-center gap-2 text-caption text-[color:var(--aqt-fg-muted)]">
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-[hsl(var(--rar))]" />
                <span className="truncate">{t(`achievements.rarityName.${r}`)}</span>
              </span>
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-onest text-title font-semibold tabular-nums text-[color:var(--aqt-fg)]">{values[r]}</span>
                <span className="aqt-tnum text-label text-[color:var(--aqt-fg-dim)]">{ranges[r]}</span>
              </span>
            </RowButton>
          );
        })}
      </div>
    </div>
  );
}
