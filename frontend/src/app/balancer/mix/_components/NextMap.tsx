"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Dices } from "lucide-react";

import { rollNextMap, rollableModes, soleMap } from "@/app/balancer/mix/pickup-map-roll";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Combobox, ComboboxCheck } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { CommandGroup, CommandItem } from "@craazzzyyfoxx/admin-kit/ui/command";
import { FilterChip, FilterChipGroup } from "@craazzzyyfoxx/admin-kit/ui/filter-chip";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import type { CustomGameMatch } from "@/services/custom-game.service";
import type { CatalogEntityRead } from "@/types/catalog.types";

type RollProps = {
  nextMapId: number | null;
  maps: CatalogEntityRead[];
  matches: CustomGameMatch[];
  saving: boolean;
  onNextMapChange: (mapId: number | null) => void;
};

type MapRoll = {
  /** The mode to roll inside; `null` for any. */
  modeId: number | null;
  setModeId: (modeId: number | null) => void;
  roll: () => void;
};

/**
 * The roll: inside one mode, or mode-first across all of them (`rollNextMap`), past the maps already played. Only the
 * mode filter is local: it is a preference of whoever is rolling, not a fact about the mix.
 */
function useMapRoll({
  maps,
  matches,
  onNextMapChange
}: Pick<RollProps, "maps" | "matches" | "onNextMapChange">): MapRoll {
  const t = useTranslations("mixes.room");
  const [modeId, setModeId] = useState<number | null>(null);
  const roll = () => {
    const rolled = rollNextMap(maps, {
      gamemodeId: modeId,
      playedMapIds: matches.flatMap((match) => (match.map_id == null ? [] : [match.map_id]))
    });
    if (rolled == null) {
      notify.error(t("noMapsToRoll"));
      return;
    }
    onNextMapChange(rolled.id);
  };
  return { modeId, setModeId, roll };
}

/**
 * The map a lobby's next match is on, said in the lobby's own header: its name, and for a host the dice beside it. The
 * name opens the rest -- the mode to roll in and the list to pick from. The verdict is the lobby's `next_map_id`, so
 * every viewer reads the same map and the next recorded result carries it.
 *
 * A game with one competitive map plays every match on it, which is news to nobody: nothing is shown.
 */
export function LobbyMap({
  canWrite,
  capturing,
  ...roll
}: Readonly<RollProps & { canWrite: boolean; capturing: boolean }>) {
  const t = useTranslations("mixes.room");
  const { nextMapId, maps, saving } = roll;
  const mapRoll = useMapRoll(roll);
  const nextMap = nextMapId == null ? null : (maps.find((map) => map.id === nextMapId) ?? null);
  if (soleMap(maps) != null) return null;

  if (!canWrite || capturing) {
    return nextMap == null ? null : (
      <span className="min-w-0 truncate text-caption font-semibold text-[color:var(--aqt-fg)]">{nextMap.name}</span>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="link"
            size="inline"
            aria-label={t("nextMap", { map: nextMap?.name ?? t("noMap") })}
            className={cn(
              "min-w-0 shrink text-caption",
              nextMap == null
                ? "font-normal text-[color:var(--aqt-fg-dim)]"
                : "font-semibold text-[color:var(--aqt-fg)]"
            )}
          >
            <span className="truncate">{nextMap?.name ?? t("noMap")}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[22rem] p-3">
          <MapRollControls {...roll} {...mapRoll} />
        </PopoverContent>
      </Popover>
      <IconTooltip control label={t(nextMap == null ? "roll" : "rollAnother")}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={saving || maps.length === 0}
          aria-label={t(nextMap == null ? "roll" : "rollAnother")}
          onClick={mapRoll.roll}
        >
          {saving ? <Spinner className="size-3.5" /> : <Dices aria-hidden="true" />}
        </Button>
      </IconTooltip>
    </div>
  );
}

/** A host's ways to the next map, spelled out in a row: the room's match stage has the width for it. */
export function NextMapRoll({ className, ...roll }: Readonly<RollProps & { className?: string }>) {
  return <MapRollControls {...roll} {...useMapRoll(roll)} className={className} />;
}

function MapRollControls({
  nextMapId,
  maps,
  saving,
  onNextMapChange,
  modeId,
  setModeId,
  roll,
  className
}: Readonly<RollProps & MapRoll & { className?: string }>) {
  const t = useTranslations("mixes.room");
  const tCommon = useTranslations("common");
  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  const modes = rollableModes(maps);
  const nextMap = nextMapId == null ? null : (maps.find((map) => map.id === nextMapId) ?? null);

  const pickMap = (mapId: number | null) => {
    onNextMapChange(mapId);
    setMapPickerOpen(false);
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <FilterChipGroup label={t("rollMode")} className="gap-1">
        <FilterChip active={modeId == null} onClick={() => setModeId(null)}>
          {tCommon("any")}
        </FilterChip>
        {modes.map((mode) => (
          <FilterChip key={mode.id} active={modeId === mode.id} onClick={() => setModeId(mode.id)}>
            {mode.name}
          </FilterChip>
        ))}
      </FilterChipGroup>
      <Button type="button" variant="outline" size="sm" disabled={saving || maps.length === 0} onClick={roll}>
        {saving ? <Spinner className="mr-1.5 size-3.5" /> : <Dices className="mr-1.5 size-3.5" aria-hidden="true" />}
        {t("roll")}
      </Button>
      <Combobox
        open={mapPickerOpen}
        onOpenChange={setMapPickerOpen}
        label={nextMap?.name}
        placeholder={t("noMap")}
        variant="surface"
        size="sm"
        triggerClassName="w-40"
        searchPlaceholder={t("searchMaps")}
        emptyMessage={t("noMapsMatch")}
        clear={{ label: t("noMap"), value: t("noMap"), onSelect: () => pickMap(null), selected: nextMapId == null }}
      >
        <CommandGroup>
          {maps.map((map) => (
            <CommandItem key={map.id} value={map.name} onSelect={() => pickMap(map.id)}>
              <span className="min-w-0 flex-1 truncate">{map.name}</span>
              <ComboboxCheck selected={nextMapId === map.id} />
            </CommandItem>
          ))}
        </CommandGroup>
      </Combobox>
    </div>
  );
}
