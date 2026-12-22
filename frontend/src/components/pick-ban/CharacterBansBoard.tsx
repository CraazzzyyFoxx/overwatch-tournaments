"use client";

import type { ReactNode } from "react";
import { History } from "lucide-react";
import { useTranslations } from "next-intl";

import { SIDE_TEXT } from "@/components/match/EncounterAtoms";
import TeamName from "@/components/TeamName";
import { seatTeam, seatsBySlot } from "@/lib/encounter/seats";
import { cn } from "@/lib/utils";
import type { EncounterTeam } from "@/types/encounter.types";

import type { PregameCharacterAction, SlotProps } from "@/disciplines/types";

import { CHARACTER_PICK_BAN_KIND, classRank } from "./pick-ban-model";
import { PickBanItemThumb } from "./PickBanItemThumb";

/**
 * One map's character bans, on the screen where it is played and reported: the grid that made them is gone by then.
 * The `pregameCharacterBans` slot as it is for a game whose draft is not typed into a custom-game lobby (League,
 * Deadlock); a game with a lobby to set up adds what to do there (`hint`, `action`).
 *
 * Split by team, because a blind step is two independent lists and a captain needs to see that theirs landed:
 * duplicates MERGE into one ban on the board, so reading the board alone would show one team a ban short. A ban
 * carried from an earlier map wears its origin: nobody spent it here. Core, not a module: several modules render it,
 * and a module never imports another (Z7).
 */
export default function CharacterBansBoard({
  board,
  teams,
  record = false,
  metadata,
  title,
  hint,
  action
}: Readonly<
  SlotProps["pregameCharacterBans"] & {
    /** Replaces the board's own title. */
    title?: string;
    hint?: string;
    /** Stands beside the title. */
    action?: ReactNode;
  }
>) {
  const characterClasses = metadata.discipline.character_classes;
  const t = useTranslations("pickBan.room");

  if (board.actions.length === 0 && board.banned.length === 0) {
    return null;
  }

  // A ban the engine rolled belongs to neither captain, so no team's list names it.
  const spent = new Set(board.actions.map((entry) => entry.itemId));
  const rolled = board.banned
    .flatMap((group) => group.items)
    .filter((character) => !spent.has(character.itemId));

  return (
    <section className="flex w-full min-w-0 flex-col gap-4">
      {record ? null : (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-60">
            <h2 className="font-display text-title font-bold">{title ?? t("characterBans.eyebrow")}</h2>
            {hint ? <p className="mt-1 text-body text-[color:var(--aqt-fg-muted)]">{hint}</p> : null}
          </div>
          {action}
        </div>
      )}
      <div className="grid items-start gap-x-8 gap-y-4 sm:grid-cols-2">
        {seatsBySlot(teams).map((seat) => (
          <TeamBans
            key={seat.id}
            seat={seat}
            actions={board.actions.filter((entry) => entry.teamId === seat.id)}
            characterClasses={characterClasses}
          />
        ))}
      </div>
      {rolled.length > 0 ? (
        <div data-character-rolled className="flex flex-wrap items-center gap-x-4 gap-y-2 text-body">
          <span className="text-[color:var(--aqt-fg-muted)]">{t("step.system.ban")}</span>
          {rolled.map((character) => (
            <span key={character.itemId} className="flex min-w-0 items-center gap-3">
              <PickBanItemThumb kind={CHARACTER_PICK_BAN_KIND} item={character.item} name={character.name} size={36} mark="ban" />
              <span className="truncate font-medium">{character.name}</span>
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * One team's committed actions. Rendered even when empty — a step can give a
 * team no ban this round, and a missing column would read as data still
 * loading rather than as nothing to transfer.
 */
function TeamBans({
  seat,
  actions,
  characterClasses
}: Readonly<{
  seat: EncounterTeam;
  actions: PregameCharacterAction[];
  characterClasses: readonly string[];
}>) {
  const t = useTranslations("pickBan.room");
  const ordered = [...actions].sort(
    (left, right) =>
      (left.action === "ban" ? 0 : 1) - (right.action === "ban" ? 0 : 1) ||
      classRank(left.group, characterClasses) - classRank(right.group, characterClasses) ||
      left.name.localeCompare(right.name)
  );

  return (
    <div data-character-bans={seat.slot} className="flex min-w-0 flex-col gap-2.5">
      <TeamName
        team={seatTeam(seat)}
        fallback={seat.name}
        size="sm"
        className="gap-2"
        nameClassName={cn("text-body font-semibold", SIDE_TEXT[seat.slot === 1 ? 1 : 2])}
      />

      {ordered.length === 0 ? (
        <span className="text-body text-[color:var(--aqt-fg-dim)]">{t("heroBans.none")}</span>
      ) : (
        <ul className="flex flex-wrap gap-x-5 gap-y-2.5">
          {ordered.map((action) => (
              <li
                key={`${action.action}-${action.itemId}`}
                data-character-action={action.action}
                className="flex min-w-0 items-center gap-3"
              >
                <PickBanItemThumb
                  kind={CHARACTER_PICK_BAN_KIND}
                  item={action.item}
                  name={action.name}
                  size={36}
                  mark={action.action}
                />
                {/* The glyph is decorative, so the state has to reach a screen
                    reader as text — it is the difference between "disable this"
                    and "leave this in". */}
                <span className="sr-only">{t(`heroBans.state.${action.action}`)}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="min-w-0 truncate text-body font-medium" title={action.name}>
                    {action.name}
                  </span>
                  {action.carriedFromRound != null ? (
                    <span
                      data-carried-from={action.carriedFromRound}
                      className="inline-flex items-center gap-1 text-caption text-[color:var(--aqt-fg-muted)]"
                    >
                      <History className="size-3.5" aria-hidden />
                      {t("carried.badge", { n: action.carriedFromRound })}
                    </span>
                  ) : null}
                </span>
              </li>
          ))}
        </ul>
      )}
    </div>
  );
}
