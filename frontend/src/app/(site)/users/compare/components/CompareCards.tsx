"use client";

import { useTranslations } from "next-intl";

import {
  cardColumns,
  compareCards,
  formatPair,
  leadShare,
  type CompareCard
} from "@/app/(site)/users/compare/compare-cards";
import type { CompareRow } from "@/app/(site)/users/compare/types";
import { SIDE_TEXT } from "@/components/match/EncounterAtoms";
import { CardSurface } from "@/components/profile/atoms";
import type { CompareCardKey, CompareCardLayout } from "@/disciplines/types";
import { useFormatter } from "@/lib/datetime/client";
import { formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@craazzzyyfoxx/admin-kit/ui/table";

const COLUMNS = "grid items-start gap-3.5 lg:grid-cols-2";
const COLUMN = "grid min-w-0 gap-3.5 empty:hidden";
const VALUE = "aqt-tnum py-2.5 align-middle text-ui tabular-nums";
const TRACK = "block h-1.5 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-3)]";
const FILL = "block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none";

/** The figures of these cards name their own unit; every figure of the rest is a rate per 10 minutes. */
const OWN_UNITS: readonly CompareCardKey[] = ["results", "experience", "accuracy", "other"];

interface CompareCardsProps {
  subjectName: string;
  baselineName: string;
  rows: CompareRow[];
  /** The game's cards for one character; `null` in the overall comparison. */
  characterCards: CompareCardLayout | null;
  /** Against another player: the lead is drawn. Against the average, the place among all players where it is known. */
  isPair: boolean;
  /** The subject has played enough maps for a place among all players. */
  ranked: boolean;
  /** `maps won of all`, under the winrate of each side. */
  mapsNotes: readonly [string | null, string | null];
}

/** The comparison itself: the metrics in cards, the subject's figure on the left, the other side's on the right. */
export function CompareCards({
  subjectName,
  baselineName,
  rows,
  characterCards,
  isPair,
  ranked,
  mapsNotes
}: Readonly<CompareCardsProps>) {
  const t = useTranslations("users.compare");
  const cards = compareCards(rows, characterCards);
  const oneList = cards.length === 1 && cards[0].key === "other";

  const cardOf = (card: CompareCard) => (
    <CardSurface
      key={card.key}
      flush
      title={oneList ? t("cards.all") : t(`cards.${card.key}`)}
      subtitle={OWN_UNITS.includes(card.key) ? undefined : t("cards.per10")}
    >
      <Table className="table-fixed">
        <colgroup>
          <col className="w-[25%] sm:w-[21%]" />
          <col />
          <col className="w-[25%] sm:w-[21%]" />
        </colgroup>
        <TableHeader className="sr-only">
          <TableRow>
            <TableHead>{subjectName}</TableHead>
            <TableHead>{t("colMetric")}</TableHead>
            <TableHead>{baselineName}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {card.rows.map((row) => (
            <MetricRow
              key={row.key}
              row={row}
              // More titles or closer matches are not better play: nobody wins these.
              contested={card.key !== "experience"}
              percentile={!isPair && ranked ? row.percentile : null}
              drawLead={isPair || characterCards !== null}
              notes={row.key === "maps_winrate" ? mapsNotes : undefined}
            />
          ))}
        </TableBody>
      </Table>
    </CardSurface>
  );
  const [left, right] = cardColumns(cards);

  return (
    <div className={COLUMNS}>
      <div className={COLUMN}>{left.map(cardOf)}</div>
      <div className={COLUMN}>{right.map(cardOf)}</div>
    </div>
  );
}

function MetricRow({
  row,
  contested,
  percentile,
  drawLead,
  notes
}: Readonly<{
  row: CompareRow;
  contested: boolean;
  percentile: number | null;
  drawLead: boolean;
  notes?: readonly [string | null, string | null];
}>) {
  const t = useTranslations("users.compare");
  const format = useFormatter();
  const [left, right] = formatPair(format, row);
  const winner =
    !contested || !drawLead ? null : row.betterWorse === "better" ? 1 : row.betterWorse === "worse" ? 2 : null;
  const width =
    winner !== null && row.subjectValue !== null && row.baselineValue !== null
      ? `${Math.max(4, leadShare(row.subjectValue, row.baselineValue) * 100)}%`
      : "0%";
  // A player outside the filtered group can stand below all of it.
  const place = contested && percentile !== null ? Math.max(0, Math.min(100, percentile)) / 100 : null;

  const value = (side: 1 | 2, text: string) => (
    <TableCell
      className={cn(
        VALUE,
        side === 1 ? "pl-4.5 pr-1" : "pl-1 pr-4.5 text-right",
        winner === side
          ? cn("font-bold", SIDE_TEXT[side])
          : winner === null && (side === 1 || drawLead)
            ? "font-semibold text-[color:var(--aqt-fg)]"
            : "text-[color:var(--aqt-fg-muted)]"
      )}
    >
      {text}
      {winner === side ? <span className="sr-only"> ({t("better")})</span> : null}
      {notes?.[side - 1] ? (
        <span className="block whitespace-nowrap text-label font-normal text-[color:var(--aqt-fg-dim)]">
          {notes[side - 1]}
        </span>
      ) : null}
    </TableCell>
  );

  return (
    <TableRow className="hover:bg-transparent">
      {value(1, left)}
      <TableCell className="px-0 py-2.5 align-middle">
        <span className="block text-balance text-center text-caption text-[color:var(--aqt-fg)]">
          {row.label}
          {place !== null ? (
            <>
              {" "}
              <span className="inline-block text-[color:var(--aqt-fg-dim)]">
                {t("betterThan", { share: formatPercent(format, place) })}
              </span>
            </>
          ) : null}
        </span>
        {place !== null ? (
          <span aria-hidden className={cn(TRACK, "mt-1.5")}>
            <span className={cn(FILL, "bg-[color:var(--aqt-teal)]")} style={{ width: `${place * 100}%` }} />
          </span>
        ) : contested && drawLead ? (
          <span aria-hidden className="mt-1.5 grid grid-cols-2 gap-1">
            <span className={TRACK}>
              <span
                className={cn(FILL, "ml-auto bg-[color:var(--aqt-teal)]")}
                style={{ width: winner === 1 ? width : "0%" }}
              />
            </span>
            <span className={TRACK}>
              <span
                className={cn(FILL, "bg-[color:var(--aqt-rose)]")}
                style={{ width: winner === 2 ? width : "0%" }}
              />
            </span>
          </span>
        ) : null}
      </TableCell>
      {value(2, right)}
    </TableRow>
  );
}

/** The cards while their figures load. */
export function CompareCardsSkeleton() {
  const t = useTranslations("common");
  return (
    <div role="status" aria-busy="true" className={COLUMNS}>
      <span className="sr-only">{t("loading")}</span>
      {[5, 4].map((rows) => (
        <CardSurface key={rows} flush title={<Skeleton variant="text" className="w-28" />}>
          {Array.from({ length: rows }, (_, index) => (
            <div
              key={index}
              className="flex items-center justify-between gap-6 border-b border-[color:var(--aqt-border)] px-4.5 py-3 last:border-b-0"
            >
              <Skeleton className="h-4 w-12" />
              <Skeleton className="h-6 w-1/2" />
              <Skeleton className="h-4 w-12" />
            </div>
          ))}
        </CardSurface>
      ))}
    </div>
  );
}
