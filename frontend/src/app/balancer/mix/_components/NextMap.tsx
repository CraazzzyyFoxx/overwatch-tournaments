"use client";

import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";

import { ChevronDown, Dices } from "lucide-react";

import { inPool, rollNextMap, rollableModes, soleMap } from "@/app/balancer/mix/pickup-map-roll";
import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import Image from "@/components/ui/image";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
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

type Tab = "all" | "other" | `${number}`;

/**
 * The map a lobby's next match is on: its picture, its name and mode, and for a host the roll and the list to pick
 * from. The verdict is the lobby's `next_map_id`, so every viewer reads the same map and the next recorded result
 * carries it.
 *
 * A game with one competitive map plays every match on it, which is news to nobody: nothing is shown.
 */
export function LobbyMap({
  canWrite,
  capturing,
  ...roll
}: Readonly<RollProps & { canWrite: boolean; capturing: boolean }>) {
  const t = useTranslations("mixes.room");
  const { nextMapId, maps } = roll;
  const nextMap = nextMapId == null ? null : (maps.find((map) => map.id === nextMapId) ?? null);
  const editable = canWrite && !capturing;
  if (soleMap(maps) != null || (nextMap == null && !editable)) return null;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-3 @max-xl/lobby:basis-full">
      <CatalogEntityImage
        entity={{ name: nextMap?.name ?? "", image_path: nextMap?.image_path ?? null }}
        size={44}
        shape="wide"
        decorative
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-label text-[color:var(--aqt-fg-dim)]">
          {[t("mapLabel"), nextMap?.parent?.name].filter(Boolean).join(" · ")}
        </p>
        <p
          className={cn(
            "truncate text-ui font-semibold",
            nextMap == null ? "text-[color:var(--aqt-fg-dim)]" : "text-[color:var(--aqt-fg)]"
          )}
        >
          {nextMap?.name ?? t("notRolled")}
        </p>
      </div>
      {editable ? <MapRollControls {...roll} /> : null}
    </div>
  );
}

/**
 * A host's ways to the next map: the roll across every mode, past the maps already played (`rollNextMap`), and the
 * panel to pick one from or to roll inside one mode. The lobby card and the room's banner show the same pair.
 */
export function MapRollControls({ nextMapId, maps, matches, saving, onNextMapChange }: Readonly<RollProps>) {
  const t = useTranslations("mixes.room");
  const [open, setOpen] = useState(false);
  const playedMapIds = new Set(matches.flatMap((match) => (match.map_id == null ? [] : [match.map_id])));
  const rollLabel = t(nextMapId == null ? "roll" : "rollAnother");

  const pick = (mapId: number | null) => {
    onNextMapChange(mapId);
    setOpen(false);
  };
  const roll = (gamemodeId: number | null) => {
    const rolled = rollNextMap(maps, { gamemodeId, playedMapIds });
    if (rolled == null) notify.error(t("noMapsToRoll"));
    else pick(rolled.id);
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={saving || maps.length === 0}
        aria-label={rollLabel}
        onClick={() => roll(null)}
        className="@max-xl/lobby:px-2"
      >
        {saving ? <Spinner /> : <Dices aria-hidden="true" />}
        <span className="@max-xl/lobby:hidden">{rollLabel}</span>
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <IconTooltip control label={t("pickMap")}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="icon-toolbar" disabled={saving} aria-label={t("pickMap")}>
              <ChevronDown aria-hidden="true" />
            </Button>
          </PopoverTrigger>
        </IconTooltip>
        <PopoverContent
          align="end"
          collisionPadding={8}
          aria-label={t("pickMap")}
          // The panel itself takes the focus: on its first tab it would draw a ring nobody asked for.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          className="flex max-h-[min(31rem,var(--radix-popover-content-available-height))] w-[31.25rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden p-0"
        >
          <MapPicker nextMapId={nextMapId} maps={maps} playedMapIds={playedMapIds} onPick={pick} onRoll={roll} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** The maps as pictures, by mode; the ones outside the competitive pool are never rolled and keep to the last tab. */
function MapPicker({
  nextMapId,
  maps,
  playedMapIds,
  onPick,
  onRoll
}: Readonly<{
  nextMapId: number | null;
  maps: CatalogEntityRead[];
  playedMapIds: ReadonlySet<number>;
  onPick: (mapId: number | null) => void;
  onRoll: (gamemodeId: number) => void;
}>) {
  const t = useTranslations("mixes.room");
  const tCommon = useTranslations("common");
  const [tab, setTab] = useState<Tab>("all");
  const modes = rollableModes(maps);
  const pool = maps.filter(inPool);
  const others = maps.filter((map) => !inPool(map));

  const tiles = (rows: CatalogEntityRead[]) =>
    rows
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((map) => (
        <MapTile
          key={map.id}
          map={map}
          selected={map.id === nextMapId}
          played={playedMapIds.has(map.id)}
          onPick={() => onPick(map.id)}
        />
      ));

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)} className="flex min-h-0 flex-col">
      {modes.length > 1 || others.length > 0 ? (
        <div className="shrink-0 border-b border-[color:var(--aqt-border-2)] p-2">
          <TabsList variant="pill" aria-label={t("mapModes")} className="flex border-0 bg-transparent p-0">
            <TabsTrigger value="all" className="h-8 grow px-2.5">
              {tCommon("all")}
            </TabsTrigger>
            {modes.map((mode) => (
              <TabsTrigger key={mode.id} value={`${mode.id}`} className="h-8 grow px-2.5">
                {mode.name}
              </TabsTrigger>
            ))}
            {others.length > 0 ? (
              <TabsTrigger value="other" className="h-8 grow px-2.5">
                {t("otherMaps")}
              </TabsTrigger>
            ) : null}
          </TabsList>
        </div>
      ) : null}
      <TabsContent
        // Keyed so another tab starts from its top.
        key={tab}
        value={tab}
        className="mt-0 min-h-0 overflow-y-auto p-2.5 [scrollbar-width:thin] focus-visible:ring-inset focus-visible:ring-offset-0"
      >
        {/* Its own box: a scroller that is itself the grid squeezes its rows to its height. */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {tab === "other" ? tiles(others) : null}
          {modes
            .filter((mode) => tab === "all" || tab === `${mode.id}`)
            .map((mode) => (
              <Fragment key={mode.id}>
                {tab === "all" ? (
                  <p className="col-span-full flex items-center gap-1.5 text-caption font-semibold text-[color:var(--aqt-fg-muted)] not-first:mt-1.5">
                    {mode.image_path ? <Image src={mode.image_path} alt="" width={16} height={16} aria-hidden /> : null}
                    {mode.name}
                  </p>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="inline"
                  onClick={() => onRoll(mode.id)}
                  className="aspect-video min-w-0 flex-col gap-1.5 rounded-lg px-1.5 text-center text-caption font-semibold leading-tight whitespace-normal"
                >
                  <Dices aria-hidden="true" className="size-5 text-[color:var(--aqt-teal)]" />
                  {t("rollInMode", { mode: mode.name })}
                </Button>
                {tiles(pool.filter((map) => map.parent?.id === mode.id))}
              </Fragment>
            ))}
          {tab === "all" ? tiles(pool.filter((map) => map.parent == null)) : null}
        </div>
      </TabsContent>
      {nextMapId != null ? (
        <div className="shrink-0 border-t border-[color:var(--aqt-border-2)] p-1.5">
          <Button type="button" variant="ghost" size="sm" onClick={() => onPick(null)}>
            {t("clearMap")}
          </Button>
        </div>
      ) : null}
    </Tabs>
  );
}

/** One map to pick. A played one is dimmed, since the roll skips it, and still there to pick by hand. */
function MapTile({
  map,
  selected,
  played,
  onPick
}: Readonly<{ map: CatalogEntityRead; selected: boolean; played: boolean; onPick: () => void }>) {
  const t = useTranslations("mixes.room");
  return (
    <Button
      type="button"
      variant="ghost"
      size="inline"
      aria-pressed={selected}
      onClick={onPick}
      className={cn(
        "relative aspect-video min-w-0 overflow-hidden rounded-lg border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card)] hover:border-[color:var(--aqt-fg-muted)]",
        selected && "border-[color:var(--aqt-teal)] ring-1 ring-[color:var(--aqt-teal)]"
      )}
    >
      {map.image_path ? (
        <Image
          src={map.image_path}
          alt=""
          fill
          sizes="(min-width: 640px) 160px, 45vw"
          className={cn("object-cover", played && "brightness-50 grayscale")}
        />
      ) : null}
      <span
        className={cn(
          "absolute inset-x-0 bottom-0 bg-linear-to-b from-transparent to-[color-mix(in_srgb,var(--aqt-bg)_88%,transparent)] to-60% px-2 pb-1.5 pt-6 text-left text-caption font-semibold leading-tight whitespace-normal",
          played ? "text-[color:var(--aqt-fg-muted)]" : "text-[color:var(--aqt-fg)]"
        )}
      >
        {map.name}
      </span>
      {played ? (
        <span className="absolute left-2 top-1.5 text-label text-[color:var(--aqt-fg)]">{t("mapPlayed")}</span>
      ) : null}
    </Button>
  );
}
