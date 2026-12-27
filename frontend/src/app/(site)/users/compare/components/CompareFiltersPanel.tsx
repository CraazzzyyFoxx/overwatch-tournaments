"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";

import type { CompareScope } from "@/app/(site)/users/compare/types";
import { getMapIconSrc, parseOptionalInt } from "@/app/(site)/users/compare/utils";
import { DivisionRangePicker } from "@/components/DivisionRangePicker";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { TournamentCombobox } from "@/components/tournaments/TournamentCombobox";
import { SearchableImageSelect, type SearchableImageOption } from "@/components/ui/searchable-image-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { GameFilterHint } from "@/components/workspace/GameFilterHint";
import { useRoleName } from "@/hooks/useRoleName";
import type { DivisionGridLike } from "@/lib/divisions/grid";
import { registrationRoles, showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { Tournament } from "@/types/tournament.types";

/** A narrow phone shares the row by the labels' own lengths, and a label that still does not fit takes a second line. */
const SCOPE_CLASS = "flex-auto max-sm:h-auto max-sm:min-h-6 max-sm:px-2 max-sm:py-0.5 sm:flex-none";
const FIELD = "min-w-0 sm:w-44";

interface CompareFiltersPanelProps {
  /**
   * Under "all games" the page shows one game it picked itself: its name, worn by a chip that opens the site's game
   * switcher. `null` when the switcher already names the game.
   */
  gameHint: string | null;
  scope: CompareScope;
  /** A rated role code of the browsed game. */
  role?: string;
  ontology?: RoleOntology | null;
  divMin?: number;
  divMax?: number;
  tournamentId?: number;
  mapId?: number;
  isTargetBaseline: boolean;
  /** The grid the backend reads div_min/div_max against. */
  divisionGrid: DivisionGridLike;
  maps: CatalogEntityRead[];
  tournaments: Tournament[];
  isMapsLoading: boolean;
  isMapsError: boolean;
  isTournamentsLoading: boolean;
  isTournamentsError: boolean;
  updateParams: (updates: Record<string, string | number | undefined>) => void;
}

/** What is compared, and the filters that narrow it: only the ones that work in the comparison on screen. */
const CompareFiltersPanel = ({
  gameHint,
  scope,
  role,
  ontology,
  divMin,
  divMax,
  tournamentId,
  mapId,
  isTargetBaseline,
  divisionGrid,
  maps,
  tournaments,
  isMapsLoading,
  isMapsError,
  isTournamentsLoading,
  isTournamentsError,
  updateParams
}: CompareFiltersPanelProps) => {
  const t = useTranslations();
  const nameOf = useRoleName();
  const isHeroScope = scope === "hero";

  const mapOptions: SearchableImageOption[] = useMemo(
    () => maps.map((map) => ({ value: String(map.id), label: map.name, imageSrc: getMapIconSrc(map) })),
    [maps]
  );
  // The browsed game's own rated roles; the cohort never filters on the open slot.
  const roleOptions: SearchableImageOption[] = registrationRoles(ontology).map((node) => ({
    value: node.code,
    label: nameOf(node),
    icon: <PlayerRoleIcon role={{ dimension: node.dimension, role: node.code }} ontology={ontology} size={20} decorative />
  }));

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <ToggleGroup
        variant="pill"
        size="sm"
        value={scope}
        onValueChange={(value) => updateParams({ scope: value })}
        aria-label={t("users.compare.filters.compareScope")}
        className="w-full sm:w-auto"
      >
        <ToggleGroupItem value="overall" className={SCOPE_CLASS}>
          {t("users.compare.filters.overallPerformance")}
        </ToggleGroupItem>
        <ToggleGroupItem value="hero" className={SCOPE_CLASS}>
          {t("users.compare.filters.heroMapPerformance")}
        </ToggleGroupItem>
      </ToggleGroup>
      {gameHint ? (
        <GameFilterHint className="self-start sm:self-auto">
          {t("common.discipline.gameHint", { game: gameHint })}
        </GameFilterHint>
      ) : null}

      <div className="grid grid-cols-2 gap-2 sm:ml-auto sm:flex sm:flex-wrap sm:justify-end">
        {/* A character already names its role, and a one-role game has nothing to filter by. */}
        {!isHeroScope && showsRoles(ontology) ? (
          <div className={FIELD}>
            <SearchableImageSelect
              value={role}
              onValueChange={(value) => updateParams({ role: value })}
              options={roleOptions}
              placeholder={t("users.compare.allRoles")}
              ariaLabel={t("users.compare.filters.roleFilter")}
              size="sm"
            />
          </div>
        ) : null}
        {isTargetBaseline ? null : (
          <div className={FIELD}>
            <DivisionRangePicker
              grid={divisionGrid}
              min={divMin}
              max={divMax}
              onChange={(min, max) => updateParams({ div_min: min, div_max: max })}
              ariaLabel={t("users.compare.filters.divisions")}
            />
          </div>
        )}
        {isHeroScope ? (
          <div className={FIELD}>
            <SearchableImageSelect
              value={mapId ? String(mapId) : undefined}
              onValueChange={(value) => updateParams({ map_id: value ? parseOptionalInt(value) : undefined })}
              options={mapOptions}
              placeholder={t("users.compare.filters.allMaps")}
              searchPlaceholder={t("users.compare.filters.searchMap")}
              ariaLabel={t("users.compare.filters.mapFilter")}
              isLoading={isMapsLoading}
              disabled={isMapsLoading || isMapsError}
              size="sm"
            />
          </div>
        ) : null}
        <div className={FIELD}>
          <TournamentCombobox
            tournaments={tournaments}
            value={tournamentId}
            onValueChange={(id) => updateParams({ tournament_id: id })}
            ariaLabel={t("common.tournament")}
            isLoading={isTournamentsLoading}
            disabled={isTournamentsLoading || isTournamentsError}
            size="sm"
          />
        </div>
      </div>
    </div>
  );
};

export default CompareFiltersPanel;
