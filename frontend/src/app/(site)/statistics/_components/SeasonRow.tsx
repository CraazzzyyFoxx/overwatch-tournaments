"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";

import PlayerName from "@/components/PlayerName";
import { PlaceBadge } from "@/components/ui/place-badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { TableCell, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { useFormatter } from "@/lib/datetime/client";
import { tournamentHref } from "@/lib/tournament/url";
import { cn } from "@/lib/utils";
import type { SeasonLeaderboardRow } from "@/types/statistics.types";

import { LINK_CLASS } from "./records";

const COLUMNS = 7;
const NUMBER_CLASS = "aqt-tnum h-11 py-0 pl-0 pr-3 text-right";

/** A player's season: the totals, and on request the tournaments the points came from. */
export function SeasonRow({ row }: Readonly<{ row: SeasonLeaderboardRow }>) {
  const t = useTranslations("statistics.season");
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const countedLabel = t("countedOf", { name: row.display.name });

  return (
    <Fragment>
      <TableRow className="border-[color:var(--aqt-overlay-border)]">
        <TableCell className="h-11 py-0 pl-3.5 pr-2">
          {row.rank <= 3 ? (
            <PlaceBadge place={row.rank} />
          ) : (
            <span className="aqt-tnum text-[color:var(--aqt-fg-faint)]">#{row.rank}</span>
          )}
        </TableCell>
        <TableCell className="h-11 w-full max-w-0 py-0 pl-0 pr-3">
          <PlayerName display={row.display} className="text-body text-[color:var(--aqt-fg)]" />
        </TableCell>
        <TableCell className={cn(NUMBER_CLASS, "font-semibold")}>{format.number(row.points)}</TableCell>
        <TableCell className={cn(NUMBER_CLASS, "hidden sm:table-cell")}>{format.number(row.tournaments)}</TableCell>
        {[row.titles, row.podiums].map((count, index) => (
          <TableCell
            key={index}
            className={cn(
              NUMBER_CLASS,
              "hidden sm:table-cell",
              count === 0 && "text-[color:var(--aqt-fg-faint)]"
            )}
          >
            {format.number(count)}
          </TableCell>
        ))}
        <TableCell className="h-11 py-0 pl-1 pr-3.5 text-right">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-expanded={open}
            aria-label={countedLabel}
            onClick={() => setOpen(!open)}
            className="group/trigger relative after:absolute after:-inset-x-2 after:-inset-y-1.5"
          >
            <ChevronDown aria-hidden className={triggerChevronClass} />
          </Button>
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow className="border-[color:var(--aqt-overlay-border)] hover:bg-transparent">
          <TableCell colSpan={COLUMNS} className="bg-[color:var(--aqt-overlay-1)] p-0">
            <ul aria-label={countedLabel} className="px-3.5 py-2 sm:pl-14">
              {row.counted.map((entry) => (
                <li key={entry.tournament_id} className="flex items-baseline justify-between gap-4 py-1.5">
                  <span className="flex min-w-0 flex-wrap gap-x-3">
                    <Link
                      href={tournamentHref({ slug: entry.tournament_slug })}
                      prefetch={false}
                      className={cn("wrap-anywhere", LINK_CLASS)}
                    >
                      {entry.tournament_name}
                    </Link>
                    <span className="aqt-tnum text-[color:var(--aqt-fg-dim)]">
                      {t("placement", { place: entry.placement, size: entry.field_size })}
                    </span>
                  </span>
                  <span className="aqt-tnum shrink-0 font-semibold">{t("points", { count: entry.points })}</span>
                </li>
              ))}
            </ul>
          </TableCell>
        </TableRow>
      ) : null}
    </Fragment>
  );
}
