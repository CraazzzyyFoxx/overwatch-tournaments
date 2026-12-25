"use client";

import type { CSSProperties, ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, Armchair, Pin, RotateCw } from "lucide-react";

import { lineupSeatKey, playerTransitionName } from "@/app/balancer/mix/_room/room-model";
import { AWAY_TEXT_CLASS } from "@/app/balancer/mix/pickup-chrome";
import { PersonLabel } from "@/components/PlayerName";
import { RankCrest } from "@/components/RankCrest";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { cn } from "@/lib/utils";
import type {
  CustomGamePlayer,
  CustomGamePlayerPatch,
  RotationRecommendation
} from "@/services/custom-game.service";

import { averageRank, getLineupIssue, inBalance, type MixOwner } from "../pickup-lineup";
import { RolePriorityRail } from "./RolePriorityRail";

/**
 * The rotation-fairness verdict for one row, as a single icon -- a
 * `neutral` verdict (or none loaded yet) renders nothing, so a mix with no
 * map history yet looks exactly like it did before this existed. `must_play`
 * (owed a seat the longest) and `should_rest` (played the most in a row) are
 * the only two a host acts on, so they are the only two with an icon; the
 * reason code, worded with the streak it names, goes into the tooltip instead
 * of a wider label competing with the role rail for room. A pinned row never
 * renders one either -- the backend always verdicts a pin `must_play` too
 * (see `mix_rotation.recommend_rotation`), and repeating "owed a seat" next to
 * a seat already guaranteed by the pin is the same fact said twice.
 */
function RotationHintBadge({ hint }: Readonly<{ hint: RotationRecommendation }>) {
  const t = useTranslations("mixes.rotation");
  const isOwed = hint.status === "must_play";
  const Icon = isOwed ? RotateCw : Armchair;
  let label: string;
  switch (hint.reason) {
    case "owed_seat":
      label = t("owed_seat", { count: hint.consecutive_sat });
      break;
    case "played_streak":
      label = t("played_streak", { count: hint.consecutive_played });
      break;
    case "played_most":
      label = t("played_most", { count: hint.games_played });
      break;
    default:
      label = t(hint.reason);
  }
  return (
    <IconTooltip
      label={label}
      className={cn("shrink-0", isOwed ? "text-[color:var(--aqt-amber)]" : "text-[color:var(--aqt-fg-faint)]")}
    >
      <Icon className="size-4" aria-hidden="true" />
    </IconTooltip>
  );
}

/** The people as columns: as many as fit a name, its rank and one glyph per role the game asks for. */
export function LineupList({ owner, label, children }: Readonly<{ owner: MixOwner; label: string; children: ReactNode }>) {
  return (
    <ul
      aria-label={label}
      style={{ "--person": `${owner.showsRoles ? 16 + owner.roles.length * 2 : 19}rem` } as CSSProperties}
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,var(--person)),1fr))] gap-x-4 gap-y-0.5 px-2 pb-3"
    >
      {children}
    </ul>
  );
}

type LineupRowProps = {
  row: CustomGamePlayer;
  /** This member's rotation-fairness verdict, if the fetch has one. */
  rotationHint?: RotationRecommendation;
  /** The mix owner's game: its roles, tints and the grid the row's ranks are on. */
  owner: MixOwner;
  canWrite: boolean;
  /** The viewer's own row. */
  mine: boolean;
  /** Omitted -- no tick, no pin, no roles to switch: someone a lobby's draft already holds. Their sheet still opens. */
  onPatch?: (patch: CustomGamePlayerPatch) => void;
  onOpen: () => void;
};

/**
 * One person who sits at no table. The tick is the whole question a host answers about them -- do they play the next one --
 * so the row is one big target for it; an unticked player is on the bench with their settings kept, and a pin beside
 * the tick guarantees a seat. The name is a button of its own onto the player's sheet, where the rare edits live. A
 * click inside a `data-card-action` control belongs to that control, never to the row's tick.
 */
export function LineupRow({
  row,
  rotationHint,
  owner,
  canWrite,
  mine,
  onPatch,
  onOpen
}: Readonly<LineupRowProps>) {
  const t = useTranslations("mixes.lineup");
  const tRoom = useTranslations("mixes.room");
  const name = row.display.name;
  const issue = getLineupIssue(row, owner.roles);
  const rank = averageRank(row, owner.roles);
  const playing = inBalance(row);
  const pinned = row.participation === "must_play";
  const ticks = canWrite && onPatch != null;
  const tick = () =>
    onPatch?.(
      playing
        ? { participation: "benched" }
        : // Ticking someone who stepped away brings them back, a pin they left with included.
          { away: false, participation: row.participation === "benched" ? "pool" : row.participation }
    );
  const label = (
    <PersonLabel
      display={row.display}
      tagClassName="@max-[26rem]/people:hidden"
      className={cn(
        "text-ui",
        mine
          ? "font-semibold text-[color:var(--aqt-teal)]"
          : playing
            ? "font-semibold text-[color:var(--aqt-fg)]"
            : "font-medium text-[color:var(--aqt-fg-muted)]"
      )}
    />
  );

  // On a phone the five roles of League of Legends take a line of their own, or the name would be left with nothing.
  const twoLines = owner.showsRoles && owner.roles.length > 3;

  return (
    <li
      onClick={(event) => {
        if (!ticks) return;
        // `event.target` on a click landing on a button's SVG icon is an `SVGElement`, which is not an `HTMLElement`:
        // checking the narrower type let those clicks fall through to the tick.
        if (event.target instanceof Element && event.target.closest("[data-card-action]")) return;
        tick();
      }}
      // The name the player wears at a lobby's table too, so forming teams flies them from here to their seat.
      style={{ viewTransitionName: playerTransitionName(lineupSeatKey(String(row.workspace_member_id))) }}
      className={cn(
        "group/row flex h-11 min-w-0 items-center gap-2.5 rounded-lg px-2 transition-colors",
        twoLines && "@max-[26rem]/people:h-auto @max-[26rem]/people:flex-wrap @max-[26rem]/people:gap-y-1 @max-[26rem]/people:py-1.5",
        ticks && "cursor-pointer hover:bg-[color:var(--aqt-overlay-2)]"
      )}
    >
      {ticks ? (
        <Checkbox
          data-card-action
          checked={playing}
          aria-label={t("playsNamed", { name })}
          onCheckedChange={tick}
          className="mr-0.5"
        />
      ) : null}

      <span className="flex min-w-0 flex-1">
        {canWrite ? (
          <Button
            type="button"
            variant="link"
            size="inline"
            data-card-action
            aria-label={t("advancedFor", { name })}
            onClick={onOpen}
            className="min-w-0 max-w-full shrink justify-start"
          >
            {label}
          </Button>
        ) : (
          label
        )}
      </span>

      {row.away ? (
        <span className={AWAY_TEXT_CLASS}>{tRoom("away")}</span>
      ) : !ticks && !playing ? (
        // Seen as the quieter row; without a tick to read, a screen reader needs the word.
        <span className="sr-only">{t("benched")}</span>
      ) : null}
      {canWrite && issue ? (
        <IconTooltip label={t(`issue.${issue}`)} className="shrink-0 text-[color:var(--aqt-amber)]">
          <AlertTriangle className="size-4" aria-hidden="true" />
        </IconTooltip>
      ) : null}
      {canWrite && rotationHint && rotationHint.status !== "neutral" && !pinned ? (
        <RotationHintBadge hint={rotationHint} />
      ) : null}
      {ticks && playing ? (
        // Quiet until the row is under the pointer, unless it is set. A finger pins from the player's sheet.
        <span
          data-card-action
          className={cn(
            "shrink-0",
            pinned ? "inline-flex" : "hidden group-focus-within/row:inline-flex group-hover/row:inline-flex"
          )}
        >
          <IconTooltip control label={t("pin")} hint={t("pinHint")}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-pressed={pinned}
              aria-label={t("pinNamed", { name })}
              onClick={() => onPatch({ participation: pinned ? "pool" : "must_play" })}
              className={
                pinned
                  ? "text-[color:var(--aqt-amber)] hover:text-[color:var(--aqt-amber)]"
                  : "text-[color:var(--aqt-fg-faint)]"
              }
            >
              <Pin aria-hidden="true" fill={pinned ? "currentColor" : "none"} />
            </Button>
          </IconTooltip>
        </span>
      ) : null}

      <span
        className={cn(
          "flex shrink-0 items-center gap-2.5",
          twoLines && "@max-[26rem]/people:basis-full @max-[26rem]/people:justify-end",
          !playing && "opacity-60"
        )}
      >
        {owner.showsRoles ? (
          // On the bench the glyphs only show, so a click on them is the row's tick like anywhere else on it.
          <span data-card-action={ticks && playing ? "" : undefined} className="flex items-center">
            <RolePriorityRail
              row={row}
              owner={owner}
              label={name}
              canWrite={ticks && playing}
              onPatch={(patch) => onPatch?.(patch)}
            />
          </span>
        ) : null}
        <span className="flex items-center gap-2">
          <RankCrest rank={rank} grid={owner.grid} size={26} className="@max-[26rem]/people:hidden" />
          {/* One number, one meaning: the mean of the effective ranks the balancer will use. Which layer each role
              resolved from is named in the sheet. */}
          <span
            title={t("meanRank")}
            className="aqt-tnum min-w-10 text-right text-ui font-bold text-[color:var(--aqt-fg)]"
          >
            {rank ?? "\u2014"}
          </span>
        </span>
      </span>
    </li>
  );
}
