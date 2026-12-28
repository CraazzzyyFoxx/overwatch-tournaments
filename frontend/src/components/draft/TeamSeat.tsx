"use client";

import { Star } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { cn } from "@/lib/utils";
import type { DraftTeam } from "@/types/draft.types";

/**
 * The seat's number, which gives way to its star once the row is pointed at or the team is followed.
 * The row it stands in is the `group/team`.
 */
export function TeamSeat({
  team,
  followed,
  onToggleFollow
}: Readonly<{ team: DraftTeam; followed: boolean; onToggleFollow: (teamId: number) => void }>) {
  const t = useTranslations("draftRedesign");
  return (
    <span className="relative grid h-6 items-center">
      <span
        className={cn(
          "text-caption tabular-nums text-[color:var(--aqt-fg-faint)] pointer-fine:group-hover/team:opacity-0",
          followed && "opacity-0"
        )}
      >
        {team.draft_position}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-pressed={followed}
        aria-label={followed ? t("teams.unfollow", { team: team.name }) : t("teams.follow", { team: team.name })}
        title={t("teams.followTitle")}
        onClick={() => onToggleFollow(team.id)}
        className={cn(
          "absolute -start-1.5 top-0 size-6 focus-visible:opacity-100 group-hover/team:opacity-100",
          !followed && "opacity-0"
        )}
        style={{ color: followed ? "var(--aqt-follow)" : "var(--aqt-fg-faint)" }}
      >
        <Star aria-hidden fill={followed ? "currentColor" : "none"} />
      </Button>
    </span>
  );
}
