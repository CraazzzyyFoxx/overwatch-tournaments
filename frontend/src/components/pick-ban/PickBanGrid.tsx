"use client";

import Image from "@/components/ui/image";
import { useState } from "react";
import { Ban, Check, History, Shield, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { cn } from "@/lib/utils";
import { catalogInitials } from "@/lib/catalog/initials";
import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import type { PickBanEntry, PickBanEntryStatus, PickBanKind } from "@/types/tournament.types";

import {
  characterClassOf,
  groupItemsByClass,
  poolRoundGroups,
  seatName,
  statusLabelKey,
  tileStatus,
  type PickBanSeat
} from "./pick-ban-model";
import { PickBanItemThumb } from "./PickBanItemThumb";

/** The catalog entity (character or map) a tile renders, reduced to the fields every entity carries. */
export interface PickBanItemLike {
  name: string;
  image_path?: string | null;
  /** Catalog `attrs`: a character's class (`attrs.class`) groups it; it is never a player's role. */
  attrs?: Record<string, unknown>;
}

interface PickBanGridProps {
  kind: PickBanKind;
  pool: PickBanEntry[];
  itemsById: Record<number, PickBanItemLike | undefined>;
  selectedItemId: number | null;
  /** Whether available items can currently be selected by this viewer. */
  canSelect: boolean;
  /**
   * The server's `current_round`. Null for a flat pool, for a completed
   * sequence and for the unavailable state — never read as a mode or
   * completion signal; round mode comes from `pool[].round` via `poolRoundGroups`.
   */
  currentRound: number | null;
  /**
   * Reserve item per round position, from the session's snapshot (map kind
   * only — always empty for hero). See `pickBanReserveMap`.
   */
  slotReserves: Map<number, number>;
  /**
   * What the SERVER says the viewer may choose on the step in play
   * (`PickBanState.eligible`, narrowed to the selected target on a target
   * step), or null when they cannot act. Anything outside it is greyed and
   * inert rather than left to be discovered through a 400.
   */
  eligibleIds: Set<number> | null;
  /** The viewer's own blind draft: those tiles are marked, and a click removes them. */
  draftItemIds: ReadonlySet<number>;
  /**
   * The discipline's declared `character_classes`: the order the heroes' columns stand in. Classes the catalog rows
   * carry but the module does not declare follow; nothing is assumed while it is unknown.
   */
  characterClasses?: readonly string[];
  onSelect: (itemId: number) => void;
  /** The room's participations, to name who picked or protected a tile. */
  seats: PickBanSeat[];
  /** A room's own header merged into this card's top. */
  header?: React.ReactNode;
  /** What the viewer is asked to choose; without it the card names the pool. */
  title?: string;
  /**
   * A `view-transition-name` per hero tile, for a room that animates a hero leaving the pool (the mix room names an
   * available tile so a ban or a pick can fly from it); unset, no tile is named.
   */
  itemTransitionName?: (entry: PickBanEntry) => string | undefined;
  /** Extra classes on the card: the room outlines it while the viewer is on the clock. */
  className?: string;
}

/** A map tile's status as coloured text. */
const STATUS_STYLE: Record<PickBanEntryStatus, { icon: LucideIcon | null; className: string }> = {
  available: { icon: null, className: "text-[color:var(--aqt-fg-muted)]" },
  banned: { icon: Ban, className: "text-[color:var(--aqt-rose)]" },
  picked: { icon: Check, className: "text-[color:var(--aqt-positive)]" },
  protected: { icon: Shield, className: "text-[color:var(--aqt-amber)]" }
};

/** Three candidates are three posters; a whole catalog is a wall of small ones. */
function mapLayout(count: number): { grid: string; tile: string; name: string } {
  if (count <= 4) {
    return {
      grid: "grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(15rem,1fr))]",
      // 39rem is the rest of the room, the undo line and the command bar included: posters give way before it scrolls.
      tile: "h-32 sm:h-[clamp(10rem,min(33dvh,100dvh-39rem),21rem)]",
      name: "text-title"
    };
  }
  if (count <= 12) {
    return {
      grid: "grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]",
      tile: "h-28 sm:h-40",
      name: "text-body sm:text-title"
    };
  }
  return {
    grid: "grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]",
    tile: "h-24",
    name: "text-body"
  };
}

/**
 * What the step in play is chosen from: the round's maps as posters, or its heroes in a column per class. The rounds
 * still to come follow as a line each; the ones behind belong to the room's own summary of the series.
 */
export function PickBanGrid({
  kind,
  pool,
  itemsById,
  selectedItemId,
  canSelect,
  currentRound,
  slotReserves,
  eligibleIds,
  draftItemIds,
  onSelect,
  seats,
  header,
  title,
  characterClasses = [],
  itemTransitionName,
  className
}: Readonly<PickBanGridProps>) {
  const t = useTranslations("pickBan.room");
  const tCommon = useTranslations("common");
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const itemName = (itemId: number) =>
    itemsById[itemId]?.name ?? t(`${kind}.itemNumber`, { id: itemId });

  const rounds = poolRoundGroups(pool);
  const live = rounds?.find((group) => group.round === currentRound) ?? rounds?.at(-1) ?? null;
  const later = currentRound == null ? [] : (rounds ?? []).filter((group) => group.round > currentRound);
  const entries = live?.entries ?? pool;
  const reserveItemId = live != null ? slotReserves.get(live.round) : undefined;
  const shown =
    kind === "hero" && needle !== ""
      ? entries.filter((entry) => itemName(entry.item_id).toLocaleLowerCase().includes(needle))
      : entries;
  const stateOf = (entry: PickBanEntry) =>
    tileStatus(entry, { canSelect, currentRound, eligibleIds, draftItemIds });
  // Enter takes the one hero the search leaves selectable: typing a name is then the whole pick.
  const selectSoleMatch = () => {
    const matches = shown.filter((entry) => stateOf(entry).selectable);
    if (needle !== "" && matches.length === 1) onSelect(matches[0].item_id);
  };
  const layout = mapLayout(entries.length);

  const mapTile = (entry: PickBanEntry) => {
    const item = itemsById[entry.item_id];
    const status = stateOf(entry);
    const { icon: StatusIcon, className: statusClass } = STATUS_STYLE[entry.status];
    const selected = selectedItemId === entry.item_id || status.drafted;
    const struck = entry.status === "banned";

    return (
      <RowButton
        key={entry.id}
        disabled={!status.selectable}
        aria-pressed={selected}
        title={
          status.ineligible
            ? t("rule.ineligible")
            : entry.carried_from_round != null
              ? t("carried.tooltip", { n: entry.carried_from_round })
              : undefined
        }
        onClick={() => onSelect(entry.item_id)}
        className={cn(
          "relative isolate flex flex-col justify-end overflow-hidden rounded-xl border bg-[color:var(--aqt-card-2)] p-3 text-start transition-colors disabled:opacity-100",
          layout.tile,
          selected
            ? "border-[color:var(--aqt-teal)] ring-2 ring-[color:var(--aqt-teal)]"
            : "border-[color:var(--aqt-border)]",
          status.selectable && "hover:border-[color:var(--aqt-teal)]",
          status.ineligible && "opacity-55 grayscale disabled:opacity-55"
        )}
      >
        {item?.image_path ? (
          <Image
            src={item.image_path}
            alt=""
            fill
            sizes="(max-width: 640px) 100vw, 33vw"
            className={cn("-z-20 object-cover", struck && "opacity-25 grayscale")}
          />
        ) : (
          <span className="absolute inset-0 -z-20 grid place-items-center font-display text-title font-bold text-[color:var(--aqt-fg-faint)]">
            {catalogInitials(itemName(entry.item_id))}
          </span>
        )}
        <span
          aria-hidden
          className="absolute inset-x-0 bottom-0 -z-10 h-24 bg-gradient-to-t from-black/85 to-transparent"
        />
        {selected ? (
          <span
            aria-hidden
            className="absolute end-3 top-3 grid size-7 place-items-center rounded-full bg-[color:var(--aqt-teal)] text-[color:var(--aqt-bg)]"
          >
            <Check className="size-4" strokeWidth={3} />
          </span>
        ) : null}
        <span
          className={cn(
            "line-clamp-2 font-display font-bold leading-tight",
            layout.name,
            struck && "text-[color:var(--aqt-fg-muted)] line-through"
          )}
        >
          {itemName(entry.item_id)}
        </span>
        {entry.status !== "available" || entry.carried_from_round != null ? (
          <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-caption">
            <span className={cn("inline-flex items-center gap-1 font-medium", statusClass)}>
              {StatusIcon ? <StatusIcon className="size-3.5" aria-hidden /> : null}
              {t(statusLabelKey(entry))}
            </span>
            <span className="text-[color:var(--aqt-fg-muted)]">
              {entry.carried_from_round != null ? (
                <span data-carried-from={entry.carried_from_round} className="inline-flex items-center gap-1">
                  <History className="size-3.5" aria-hidden />
                  {t("carried.badge", { n: entry.carried_from_round })}
                </span>
              ) : entry.picked_by_kind === "team" ? (
                t("by.team", { team: seatName(seats, entry.picked_by_team_id) })
              ) : entry.picked_by_kind === "decider" || entry.picked_by_kind === "admin" ? (
                t(`by.${entry.picked_by_kind}`)
              ) : entry.protected_by_kind === "team" ? (
                t("protectedBy.team", { team: seatName(seats, entry.protected_by_team_id) })
              ) : null}
            </span>
          </span>
        ) : null}
      </RowButton>
    );
  };

  /**
   * A hero's portrait over the name. A `protected` hero is NOT drawn as a taken one: it is safe from the opponent's
   * ban and stays playable, so it keeps its colour and wears an amber shield. A ban CARRIED from an earlier map wears
   * a clock: nobody spent it here, and a captain hunting for who did would find no step.
   */
  const heroTile = (entry: PickBanEntry) => {
    const status = stateOf(entry);
    const selected = selectedItemId === entry.item_id || status.drafted;
    const shielded = entry.status === "protected";
    // Out of play for the rest of the round, whoever took it and however.
    const taken = entry.status !== "available" && !shielded;
    const carried = entry.carried_from_round;
    const name = itemName(entry.item_id);
    // Only a rule or an origin gets to replace the name in the tooltip.
    const note = status.ineligible
      ? t("rule.ineligible")
      : carried != null
        ? t("carried.tooltip", { n: carried })
        : null;

    return (
      <RowButton
        key={entry.id}
        disabled={!status.selectable}
        aria-pressed={selected}
        aria-label={`${name} — ${t(statusLabelKey(entry))}${note != null ? ` — ${note}` : ""}`}
        title={note ?? name}
        onClick={() => onSelect(entry.item_id)}
        className={cn(
          "group flex w-18 flex-col items-center gap-1 rounded-lg disabled:opacity-100",
          status.ineligible && "opacity-40 grayscale disabled:opacity-40"
        )}
      >
        <span
          style={itemTransitionName ? { viewTransitionName: itemTransitionName(entry) } : undefined}
          className={cn(
            "relative grid size-14 place-items-center rounded-full border p-0.5 transition-shadow",
            selected
              ? "border-[color:var(--aqt-teal)] ring-2 ring-[color:var(--aqt-teal)]"
              : shielded
                ? "border-[color:var(--aqt-amber)]"
                : "border-[color:var(--aqt-border-2)]",
            status.selectable && "group-hover:border-[color:var(--aqt-teal)]"
          )}
        >
          <CatalogEntityImage
            entity={{ name, image_path: itemsById[entry.item_id]?.image_path ?? null }}
            size={50}
            className={cn("border-0", taken && "opacity-35 grayscale")}
          />
          {taken ? (
            <Ban
              aria-hidden
              className="absolute size-10 text-[color:var(--aqt-rose)]"
              strokeWidth={1.25}
            />
          ) : null}
          {shielded || carried != null ? (
            <span
              aria-hidden
              data-carried-from={carried ?? undefined}
              className={cn(
                "absolute -bottom-0.5 -end-0.5 grid size-5 place-items-center rounded-full bg-[color:var(--aqt-card)] ring-1",
                shielded
                  ? "text-[color:var(--aqt-amber)] ring-[color:var(--aqt-amber)]"
                  : "text-[color:var(--aqt-fg-muted)] ring-[color:var(--aqt-border-3)]"
              )}
            >
              {shielded ? <Shield className="size-3" /> : <History className="size-3" />}
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            // A touch wider than the tile: "Widowmaker" stays one word.
            "-mx-1 line-clamp-2 self-stretch text-balance text-center text-label leading-tight wrap-anywhere",
            // Not bold: a wider name wraps ("Junker Queen") and moves every row under it.
            selected
              ? "text-[color:var(--aqt-teal)]"
              : taken
                ? "text-[color:var(--aqt-fg-dim)] line-through"
                : "text-[color:var(--aqt-fg-muted)]"
          )}
        >
          {name}
        </span>
      </RowButton>
    );
  };

  const classes =
    kind === "hero"
      ? groupItemsByClass(
          shown.map((entry) => ({
            entry,
            itemId: entry.item_id,
            name: itemName(entry.item_id),
            group: characterClassOf(itemsById[entry.item_id])
          })),
          characterClasses
        )
      : [];
  const classLabel = (code: string | null) => {
    if (code == null) return t("heroBans.roleUnknown");
    // A class code is catalog data; only a code that happens to have a localized word gets one.
    const key = `roles.${code}` as "roles.tank";
    return tCommon.has(key) ? tCommon(key) : code;
  };

  return (
    <Card className={className}>
      <CardHeader className="flex flex-col gap-4 pb-3">
        {header}
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-4 gap-y-2",
            header != null && "border-t border-[color:var(--aqt-border)] pt-4"
          )}
        >
          <CardTitle asChild className="font-display text-title font-bold">
            <h2>{title ?? t(`${kind}.title`)}</h2>
          </CardTitle>
          {kind === "hero" ? (
            <SearchField
              label={t("hero.search")}
              placeholder={t("hero.search")}
              value={query}
              onValueChange={setQuery}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  selectSoleMatch();
                } else if (event.key === "Escape" && query !== "") {
                  event.preventDefault();
                  setQuery("");
                }
              }}
              containerClassName="w-full sm:w-56"
            />
          ) : reserveItemId != null ? (
            <span className="text-body text-[color:var(--aqt-fg-muted)]">
              {t("round.reserve", { item: itemName(reserveItemId) })}
            </span>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="@container flex flex-col gap-5">
        {shown.length === 0 && needle !== "" ? (
          <p className="text-body text-[color:var(--aqt-fg-muted)]">
            {t("hero.noMatches", { query: query.trim() })}
          </p>
        ) : null}
        {kind === "map" ? (
          <div data-pick-ban-round={live?.round} className={layout.grid}>
            {shown.map(mapTile)}
          </div>
        ) : (
          // A column per class, as wide as it has heroes: they all end on the same row, and every one is in view.
          <div data-pick-ban-round={live?.round} className="flex flex-col gap-x-6 gap-y-5 @3xl:flex-row">
            {classes.map(({ group: code, items: heroes }) => (
              <div key={code ?? ""} className="min-w-18" style={{ flexGrow: heroes.length, flexBasis: 0 }}>
                {classes.length > 1 || code != null ? (
                  <h3 className="mb-2.5 text-caption text-[color:var(--aqt-fg-muted)]">
                    <span className="font-semibold capitalize text-[color:var(--aqt-fg)]">{classLabel(code)}</span>{" "}
                    <span className="tabular-nums">{heroes.length}</span>
                  </h3>
                ) : null}
                <div className="flex flex-wrap gap-y-3">
                  {heroes.map(({ entry }) => heroTile(entry))}
                </div>
              </div>
            ))}
          </div>
        )}
        {later.length > 0 ? (
          <ul className="flex flex-col gap-2 border-t border-[color:var(--aqt-border)] pt-4">
            {later.map((group) => (
              <li
                key={group.round}
                data-pick-ban-later={group.round}
                title={t("round.locked", { n: group.round })}
                className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-caption text-[color:var(--aqt-fg-muted)]"
              >
                <span className="w-16 shrink-0 font-semibold">{t("stage.map", { n: group.round })}</span>
                {group.entries.map((entry) => (
                  <span key={entry.id} className="flex min-w-0 items-center gap-1.5">
                    <PickBanItemThumb
                      kind={kind}
                      item={itemsById[entry.item_id]}
                      name={itemName(entry.item_id)}
                      size={22}
                    />
                    <span className="truncate">{itemName(entry.item_id)}</span>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}
