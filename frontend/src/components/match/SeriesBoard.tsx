import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { TeamLogo } from "@/components/TeamName";
import { seatTeam, type Duel, type DuelSlot } from "@/lib/encounter/seats";
import { cn } from "@/lib/utils";
import type { EncounterTeam } from "@/types/encounter.types";

import { BOARD, BOARD_CENTER, BOARD_SIDE, BOARD_SIDE_TWO, SIDE_TEXT } from "./EncounterAtoms";

/**
 * The matchup in one row, the series score between its sides: the head of the match's page and of its pre-game room.
 * The line under a name and what stands under the score are the page's own.
 */
export function SeriesBoard({
  seats,
  score,
  lines,
  children
}: Readonly<{
  seats: readonly [EncounterTeam | null, EncounterTeam | null];
  score: Duel<number>;
  /** What is said of each side under its name. */
  lines: Duel<ReactNode>;
  children?: ReactNode;
}>) {
  return (
    <div className={BOARD}>
      <Side seat={seats[0]} slot={1} line={lines.one} />
      <div className={BOARD_CENTER}>
        <p className="flex items-center gap-4 font-display text-[length:clamp(2.25rem,9vw,4.25rem)] font-extrabold leading-none tabular-nums">
          <span className={SIDE_TEXT[1]}>{score.one}</span>
          <span aria-hidden className="text-headline text-[color:var(--aqt-fg-faint)]">
            :
          </span>
          <span className={SIDE_TEXT[2]}>{score.two}</span>
        </p>
        {children}
      </div>
      <Side seat={seats[1]} slot={2} line={lines.two} />
    </div>
  );
}

function Side({
  seat,
  slot,
  line
}: Readonly<{ seat: EncounterTeam | null; slot: DuelSlot; line: ReactNode }>) {
  const t = useTranslations("common");
  return (
    <div className={cn(BOARD_SIDE, slot === 2 && BOARD_SIDE_TWO)}>
      <TeamLogo team={seatTeam(seat)} size="xl" />
      <div className="flex w-full min-w-0 flex-col gap-1.5 md:w-auto">
        {/* Not a heading: a scoreboard label. The page's h1 names the matchup. */}
        <p
          className={cn(
            "font-display text-body font-extrabold leading-tight wrap-anywhere sm:text-title lg:text-headline",
            SIDE_TEXT[slot]
          )}
        >
          {seat?.name ?? t("tbd")}
        </p>
        {line ? (
          <div className="text-caption text-[color:var(--aqt-fg-muted)] md:text-body">{line}</div>
        ) : null}
      </div>
    </div>
  );
}
