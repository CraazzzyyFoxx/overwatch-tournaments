import type { useTranslations } from "next-intl";

import { formatDecimal, type NumberFormatter } from "@/lib/format";

/**
 * The one named translator contract for this tree. Consumers import `Translate`
 * rather than restating `ReturnType<...>` at each site.
 *
 * It has to be derived: neither `next-intl` nor `use-intl` exports a translator
 * type — next-intl's own `useTranslations.d.ts` is itself
 * `ReturnType<typeof useTranslationsType>` — so there is no upstream name to
 * import. Declaring it once here is the closest thing to owning it.
 */
export type Translate = ReturnType<typeof useTranslations<never>>;

export const parsePositiveInt = (value: string | null, fallback: number): number => {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
};

export const formatOptional = (format: NumberFormatter, value: number | null): string =>
  value === null ? "—" : formatDecimal(format, value);

/**
 * What a tournament picker reads of the profile's tournaments. Handed to client components instead of the summaries:
 * each summary carries its division grid, which would ride the RSC payload once per tournament.
 */
export const tournamentOptions = (tournaments: readonly { id: number; name: string }[]) =>
  tournaments.map(({ id, name }) => ({ id, name }));
