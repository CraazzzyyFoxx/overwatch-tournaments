"use client";

import Image from "@/components/ui/image";
import { UserMapRead } from "@/types/user.types";
import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import CharacterCard, { CharacterMapStats } from "@/components/profile/CharacterCard";
import ProfileWidget from "@/components/profile/ProfileWidget";
import { AvatarStack } from "@/components/ui/avatar";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Progress } from "@/components/ui/progress";
import { winrateColor, winrateTone } from "@/lib/colors";
import { useFormatter } from "@/lib/datetime/client";
import { formatPercent } from "@/lib/format";
import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import { cn } from "@/lib/utils";

/**
 * The table's columns, shared with its head. Under 640px six of them do not fit: the record moves under the winrate
 * and the heroes under the map's name, and the games column goes, being the record's own sum.
 */
export const MAP_GRID =
  "grid grid-cols-[3rem_minmax(0,1fr)_3.5rem] items-center gap-x-2.5 gap-y-1.5 px-3.5 sm:grid-cols-[64px_1fr_1fr_minmax(0,1.2fr)_60px_50px] sm:gap-3.5 sm:px-4.5";

const MapRow = ({ row, discipline, axis }: { row: UserMapRead; discipline: string; axis: WorkspaceAxis }) => {
  const format = useFormatter();
  const wr = row.win_rate * 100;
  const wrColor = winrateColor(wr);
  const characterStats = row.character_stats ?? [];
  return (
    <div
      key={row.map.id}
      className={cn(
        MAP_GRID,
        "border-b border-[color:var(--aqt-border)] py-2.75 transition-colors last:border-b-0 hover:bg-[color:var(--aqt-overlay-2)]"
      )}
    >
      <div className="relative flex h-8 w-14 items-center justify-center overflow-hidden rounded-md max-sm:row-span-2 max-sm:w-12 border border-[color:var(--aqt-border-2)] bg-linear-135 from-[color:var(--aqt-card-2)] to-[color:var(--aqt-bg-2)] font-display text-label font-extrabold text-[color:var(--aqt-fg-muted)]">
        {row.map.image_path ? (
          <Image src={row.map.image_path} alt={row.map.name} fill sizes="56px" className="object-cover" />
        ) : (
          <span>{row.map.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</span>
        )}
      </div>
      <div className="flex min-w-0 flex-col leading-tight">
        <div className="text-body font-semibold text-[color:var(--aqt-fg)]">{row.map.name}</div>
        <Eyebrow as="div" tone="dim" className="aqt-tnum">
          {row.map.parent?.name ?? "—"}
        </Eyebrow>
      </div>
      <div className="flex items-center gap-2.5 max-sm:justify-end">
        {/* The number beside it is what a reader hears; the bar is its picture. */}
        <Progress
          value={wr}
          size="sm"
          tone={winrateTone(wr)}
          aria-hidden
          className="flex-1 max-sm:hidden"
        />
        <span className="aqt-tnum min-w-9 text-right text-label font-semibold" style={{ color: wrColor }}>
          {formatPercent(format, row.win_rate)}
        </span>
      </div>
      {characterStats.length > 0 ? (
        <AvatarStack max={8} size={26}>
          {characterStats.map((hs) => (
            <CatalogEntityImage
              key={`${row.map.id}:${hs.character.id}`}
              entity={hs.character}
              size="sm"
              popover={
                <ProfileWidget
                  axis={axis}
                  discipline={discipline}
                  slot="characterPopover"
                  props={{ entity: hs.character, mapStats: hs, mapCharacters: characterStats, mapWinRate: row.win_rate }}
                  fallback={
                    <CharacterCard entity={hs.character}>
                      <CharacterMapStats stats={hs} characters={characterStats} mapWinRate={row.win_rate} />
                    </CharacterCard>
                  }
                />
              }
            />
          ))}
        </AvatarStack>
      ) : (
        <span className="aqt-tnum text-label text-[color:var(--aqt-fg-faint)]">—</span>
      )}
      <span className="aqt-tnum text-right text-caption font-semibold text-[color:var(--aqt-fg-muted)]">
        {row.win}–{row.loss}–{row.draw}
      </span>
      <span className="aqt-tnum text-right text-body font-semibold max-sm:hidden">{row.count}</span>
    </div>
  );
};

export default MapRow;
