import type { Formatter } from "@/lib/datetime";
import type { PrizeCurrency, PrizePlace, PrizePool } from "@/types/tournament.types";

/** Mirrors `PrizeCurrency` in `backend/tournament-service/src/schemas/prize.py`, in the order the admin offers them. */
export const PRIZE_CURRENCIES: readonly PrizeCurrency[] = ["RUB", "USD", "EUR", "KZT", "BYN", "UAH"];

/** "100 000 ₽": whole units, the currency's own symbol. */
export function prizeAmount(
  format: Pick<Formatter, "number">,
  amount: number,
  currency: PrizeCurrency
): string {
  return format.number(amount, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0
  });
}

/** What one place wins, cut out of the range it was announced in. */
export function prizeOfPlace(pool: PrizePool, place: number): PrizePlace | null {
  const prize = pool.places.find((row) => row.place_from <= place && place <= row.place_to);
  return prize ? { ...prize, place_from: place, place_to: place } : null;
}

/** The prizes of the places after `shown`; a range that starts among the shown ones keeps its tail. */
export function prizesBelow(pool: PrizePool, shown: number): PrizePlace[] {
  return pool.places
    .filter((row) => row.place_to > shown)
    .map((row) => ({ ...row, place_from: Math.max(row.place_from, shown + 1) }));
}

/** The money of every place together. */
export function splitTotal(places: readonly PrizePlace[]): number {
  return places.reduce(
    (sum, row) => sum + (row.amount ?? 0) * (row.place_to - row.place_from + 1),
    0
  );
}

/** The first place two rows both name, or `null`. The server refuses such a split. */
export function repeatedPlace(places: readonly PrizePlace[]): number | null {
  const ordered = [...places].sort((a, b) => a.place_from - b.place_from);
  const index = ordered.findIndex((row, i) => i > 0 && row.place_from <= ordered[i - 1].place_to);
  return index === -1 ? null : ordered[index].place_from;
}
