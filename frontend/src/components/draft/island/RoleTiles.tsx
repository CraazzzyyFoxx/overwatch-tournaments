"use client";

import type { CSSProperties } from "react";
import { useTranslations } from "next-intl";
import { aggregateRoleStats } from "@/lib/roster/role-ref";

import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { tint } from "@/lib/colors";
import { useFormatter } from "@/lib/datetime/client";
import { getDivisionLabel, resolveDivisionFromRank } from "@/lib/divisions/grid";
import { canSeat, type RoomSelection, type TeamView } from "@/lib/draft/room-model";
import { playerRoles, roleTopHeroes } from "@/lib/draft/workspace-model";
import { formatPercent } from "@/lib/format";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { useSubRoleLabel } from "@/hooks/useSubRoleLabel";
import { ratedDimension, roleTint, showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type { DraftPlayer, DraftRole } from "@/types/draft.types";
import type { UserDraftCard } from "@/types/user.types";
import type { DivisionGrid } from "@/types/workspace.types";
import { getHeroIconUrl } from "@/lib/player";

import { MIN_WINRATE_MAPS, winrateColor } from "./PlayerCareer";

const PRIORITY_KEYS = ["primary", "second", "third"] as const;

interface RoleTilesProps {
  player: DraftPlayer;
  selection: RoomSelection | null;
  onSelectRole: (role: DraftRole) => void;
  /** Tiles are buttons only when the seat selects for this team and the player is still available. */
  actingTeam: TeamView | null;
  /** The player's career card; `null` without one (no account, error, or still loading). */
  card: UserDraftCard | null;
  /** The card is on its way: its lines hold their place instead of popping in. */
  cardPending: boolean;
  /** Only an organizer can act on a missing rank, so only an organizer is told how. */
  isAdmin: boolean;
  divisionGrid: DivisionGrid;
  /** The session owner's role dictionary: names, glyphs and colours of every tile. */
  ontology: RoleOntology | null;
}

/** One tile per role the player plays: rank, crest, sub-role, maps/WR on the role, top characters with their WR. */
export function RoleTiles({
  player,
  selection,
  onSelectRole,
  actingTeam,
  card,
  cardPending,
  isAdmin,
  divisionGrid,
  ontology
}: Readonly<RoleTilesProps>) {
  const t = useTranslations("draftRedesign");
  const format = useFormatter();
  const slotLabel = useSlotLabel(ontology);
  const subRoleLabel = useSubRoleLabel();
  const ratedCode = ontology ? (ratedDimension(ontology)?.code ?? null) : null;
  const roles = playerRoles(player);
  // A one-role game's tile is the player, not a role: no role name, no priority.
  const named = showsRoles(ontology);
  const displayName = player.display.name;
  // The team a tile selects for; tiles are read-only chips without one.
  const team = player.status === "available" ? actingTeam : null;
  const interactive = team != null;
  // Stats lines render whenever a card exists or is coming, so arriving data fills them in place.
  const withStats = card != null || cardPending;
  const characterRecords = new Map(card?.characters?.map((entry) => [entry.character.slug, entry]) ?? []);
  const roleTotals = aggregateRoleStats(card?.roles ?? []);

  if (roles.length === 0) {
    return (
      <p className="px-3.5 py-3 text-body text-[color:var(--aqt-fg-muted)]">
        {isAdmin ? t("noRoleHint") : t("noRoleHintViewer")}
      </p>
    );
  }

  return (
    <div
      role="group"
      aria-label={t("island.rolesGroup")}
      className="grid grid-cols-1 gap-2 px-4 py-3.5 @md/card:grid-cols-[repeat(var(--tiles),minmax(0,1fr))]"
      style={{ "--tiles": roles.length } as CSSProperties}
    >
      {roles.map((role, index) => {
        const roleLabel = slotLabel(role);
        const accent = roleTint(ontology, role);
        // The role's OWN rank, never another role's: an unranked role shows the em-dash.
        const rank = player.role_ranks[role] ?? null;
        const division = resolveDivisionFromRank(divisionGrid, rank);
        const crestLabel = division != null ? getDivisionLabel(divisionGrid, division) : null;
        // Provenance only when it is NOT the registration itself.
        const source = player.role_sources[role] ?? null;
        const borrowed = rank != null && source != null && source !== "registration" ? source : null;
        const subRole = subRoleLabel(player.role_sub_roles?.[role]);
        const heroes = roleTopHeroes(player, role).slice(0, 4);
        const usable = team != null && canSeat(team, role);
        const on = selection?.playerId === player.id && selection.role === role;
        // A single role has nothing to be first of.
        const priority = named && roles.length > 1 ? PRIORITY_KEYS[index] : undefined;
        const roleStats = roleTotals.find((entry) => entry.role?.dimension === ratedCode && entry.role.role === role) ?? null;
        const share = roleStats && roleStats.maps > 0 ? roleStats.maps_won / roleStats.maps : 0;
        const lowMaps = (roleStats?.maps ?? 0) < MIN_WINRATE_MAPS;

        const title = [
          named ? roleLabel : null,
          subRole,
          rank ?? "—",
          crestLabel,
          borrowed ? t(`rankSource.${borrowed}`) : null,
          team != null && !usable ? t("island.tile.noSlot", { team: team.team.name }) : null
        ]
          .filter((part) => part != null)
          .join(" · ");

        const content = (
          <>
            {/* A tile too narrow for both moves the rank under the name: the sub-role is never cut. */}
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <PlayerRoleIcon role={role} ontology={ontology} size={20} decorative />
              <span className="flex min-w-0 grow basis-28 flex-wrap items-baseline gap-x-2">
                {named && <span className="whitespace-nowrap text-ui font-semibold">{roleLabel}</span>}
                {(priority || subRole) && (
                  <span className="min-w-0 wrap-anywhere text-caption text-[color:var(--aqt-fg-muted)]">
                    {[priority ? t(`island.priority.${priority}`) : null, subRole].filter(Boolean).join(", ")}
                  </span>
                )}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                {borrowed && (
                  <span
                    className="rounded border border-[color:var(--aqt-border-2)] px-1 text-label uppercase tracking-label text-[color:var(--aqt-fg-faint)]"
                    title={t(`rankSource.${borrowed}`)}
                  >
                    {t(`rankSourceShort.${borrowed}`)}
                  </span>
                )}
                <RankCrest division={division} grid={divisionGrid} size={26} tooltip={false} />
                <span className="whitespace-nowrap text-heading font-semibold leading-none tabular-nums">{rank ?? "—"}</span>
              </span>
            </span>
            {(heroes.length > 0 || withStats) && (
              <span className="flex min-w-0 items-center gap-2">
                {heroes.length > 0 && (
                  <span className="flex items-start gap-1.5">
                    {heroes.map((hero) => {
                      const record = characterRecords.get(hero.slug);
                      const name = record?.character.name ?? hero.slug;
                      const heroShare = record && record.maps > 0 ? record.maps_won / record.maps : 0;
                      const heroLow = record == null || record.maps < MIN_WINRATE_MAPS;
                      const heroTitle =
                        card == null
                          ? name
                          : record == null
                            ? `${name} · ${t("island.tile.noMaps")}`
                            : `${name} · ${t("island.tile.maps", { n: record.maps })} · ${
                                heroLow ? t("island.stats.winrateHidden") : formatPercent(format, heroShare)
                              }`;
                      return (
                        <span key={hero.slug} className="flex w-7 flex-col items-center gap-1" title={heroTitle}>
                          <CatalogEntityImage
                            entity={{ name, image_path: getHeroIconUrl(hero.slug, hero.imagePath) }}
                            size={28}
                            title={heroTitle}
                          />
                          {/* A winrate only where there are maps enough to tell one. */}
                          {record && !heroLow ? (
                            <span
                              className="text-label font-semibold leading-none tabular-nums"
                              style={{ color: winrateColor(heroShare, record.maps) }}
                            >
                              {formatPercent(format, heroShare)}
                            </span>
                          ) : null}
                        </span>
                      );
                    })}
                  </span>
                )}
                {withStats && (
                  <span
                    className="ml-auto shrink-0 whitespace-nowrap text-caption tabular-nums text-[color:var(--aqt-fg-muted)]"
                    title={roleStats && roleStats.maps > 0 && lowMaps ? t("island.tile.wrHidden") : t("island.tile.wrTitle")}
                  >
                    {cardPending ? (
                      <Skeleton variant="text" aria-hidden className="w-20" />
                    ) : roleStats && roleStats.maps > 0 ? (
                      <>
                        {t("island.tile.maps", { n: roleStats.maps })}
                        {lowMaps ? null : (
                          <>
                            {", "}
                            <span className="font-semibold" style={{ color: winrateColor(share, roleStats.maps) }}>
                              {formatPercent(format, share)}
                            </span>
                          </>
                        )}
                      </>
                    ) : (
                      t("island.tile.noMaps")
                    )}
                  </span>
                )}
              </span>
            )}
          </>
        );

        const tileClass =
          "flex min-w-0 flex-col items-stretch gap-2 rounded-lg bg-[color:var(--aqt-overlay-3)] px-3 py-2.5 text-left text-[color:var(--aqt-fg)]";

        const selectLabel = named
          ? t("island.tile.select", { player: displayName, role: roleLabel })
          : t("island.tile.selectPlayer", { player: displayName });

        if (!interactive) {
          return (
            <div
              key={role}
              title={title}
              className={tileClass}
            >
              {content}
            </div>
          );
        }

        return (
          <RowButton
            key={role}
            aria-pressed={on}
            aria-disabled={!usable || undefined}
            aria-label={subRole ? `${selectLabel}, ${subRole}` : selectLabel}
            title={title}
            onClick={() => {
              if (usable) onSelectRole(role);
            }}
            className={cn(
              tileClass,
              "min-h-11 motion-reduce:transition-none",
              on && "ring-[1.5px] ring-inset ring-[color:var(--tile-hue)]",
              usable ? "cursor-pointer" : "cursor-default opacity-55",
              usable && !on && "hover:ring-1 hover:ring-inset hover:ring-[color:var(--tile-hue)]"
            )}
            style={{ "--tile-hue": accent, background: on ? tint(accent, 14) : undefined } as CSSProperties}
          >
            {content}
          </RowButton>
        );
      })}
    </div>
  );
}
