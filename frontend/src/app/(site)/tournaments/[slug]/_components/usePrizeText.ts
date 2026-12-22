"use client";

import { useTranslations } from "next-intl";

import { useFormatter } from "@/lib/datetime/client";
import { prizeAmount } from "@/lib/tournament/prizes";
import type { PrizePlace, PrizePool } from "@/types/tournament.types";

/** How the site words a prize and the places it is for: "5 000 ₽ + skin", "Places 5–8". */
export function usePrizeText(pool: PrizePool | null | undefined) {
  const t = useTranslations("tournamentDetail.prizes");
  const format = useFormatter();

  return {
    prize(row: PrizePlace): string {
      if (!pool) return "";
      const money = row.amount == null ? null : prizeAmount(format, row.amount, pool.currency);
      const shared = row.place_to > row.place_from;
      return [money && shared ? t("each", { amount: money }) : money, row.text]
        .filter(Boolean)
        .join(" + ");
    },
    place(row: PrizePlace): string {
      return row.place_to > row.place_from
        ? t("places", { from: row.place_from, to: row.place_to })
        : t("place", { place: row.place_from });
    }
  };
}
