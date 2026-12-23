import { Fragment } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import type { Encounter } from "@/types/encounter.types";

/** Where the match sits: its tournament, the stage, the round, the length. The head row of its page and of its room. */
export function EncounterCrumbs({
  encounter,
  compact = false
}: Readonly<{ encounter: Encounter; /** On a phone the tournament alone. */ compact?: boolean }>) {
  const t = useTranslations();
  const group = encounter.stage_item?.name;
  return (
    <>
      <Link
        href={`/tournaments/${encounter.tournament_id}`}
        className="min-w-0 truncate font-semibold text-[color:var(--aqt-fg)] transition-colors hover:text-[color:var(--aqt-teal)]"
      >
        {encounter.tournament?.name ?? t("common.tournament")}
      </Link>
      {[
        // A group is named "A" in one tournament and "Группа А" in another.
        group && group.length <= 2
          ? `${t("common.group")} ${group}`
          : (group ?? encounter.stage?.name ?? t("common.unassignedStage")),
        t("encounters.roundNum", { round: encounter.round }),
        t("encounters.bestOfShort", { count: encounter.best_of })
      ].map((crumb) => (
        <Fragment key={crumb}>
          <span aria-hidden className={cn("opacity-45", compact && "max-md:hidden")}>
            ·
          </span>
          <span className={cn(compact && "max-md:hidden")}>{crumb}</span>
        </Fragment>
      ))}
    </>
  );
}
