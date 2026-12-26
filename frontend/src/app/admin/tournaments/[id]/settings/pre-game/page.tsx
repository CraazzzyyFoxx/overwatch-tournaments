"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { PageStateCard } from "@/components/ui/page-state-card";
import { useCatalogEntities } from "@/hooks/useCatalogEntities";
import { useGameDescriptors } from "@/hooks/useGameDescriptors";
import { useKindLabel } from "@/hooks/useKindLabel";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import pickBanService from "@/services/pickBan.service";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { Tournament } from "@/types/tournament.types";

import { useHubEncountersQuery, useHubStagesQuery } from "../../hubQueries";
import { SettingsSectionPage } from "../SettingsSection";
import type { CatalogueItem } from "./ItemToggles";
import { PreGameRules, type GameItems } from "./PreGameRules";
import { useRulesCatalog } from "./rules/useRulesCatalog";
import { useTournamentRounds } from "./useTournamentRounds";

export default function PreGameSettingsPage() {
  return (
    <SettingsSectionPage
      section="pre-game"
      description={useTranslations("adminTournament.screenDescriptions")("preGame")}
    >
      {({ tournament }) => <PreGame tournament={tournament} />}
    </SettingsSectionPage>
  );
}

const asItem = ({ id, name, image_path }: CatalogEntityRead, group: string | null): CatalogueItem => ({
  id,
  name,
  group,
  imageSrc: image_path ?? null
});

const heroClass = (hero: CatalogEntityRead) => (typeof hero.attrs.class === "string" ? hero.attrs.class : null);

function PreGame({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations("pickBan.admin");
  const { id, discipline } = tournament;
  const rules = useQuery({
    queryKey: tournamentQueryKeys.pickBanRules(id),
    queryFn: () => pickBanService.getRules(id)
  });
  const stages = useHubStagesQuery(id);
  const encounters = useHubEncountersQuery(id);
  const layout = useTournamentRounds(stages.data, encounters.data?.results);
  const catalog = useRulesCatalog(discipline);
  // Once open, the rules stay on screen: a stage added meanwhile must not take the draft away while it loads.
  const [opened, setOpened] = useState(false);

  const maps = useCatalogEntities(discipline, "map");
  const heroes = useCatalogEntities(discipline, "character");
  // A game whose maps belong to no mode (Deadlock's Midtown hosts all of them) names a match's mode apart from its
  // map, so its pool may hold modes too. A game that files each map under a mode (Overwatch) says it through the map.
  const descriptor = useGameDescriptors().get(discipline);
  const kindLabel = useKindLabel();
  const offersModes =
    descriptor != null &&
    "mode" in descriptor.kinds &&
    maps.data != null &&
    maps.data.every((map) => map.parent_id == null);
  const modes = useCatalogEntities(discipline, "mode", { enabled: offersModes });

  const items = useMemo<GameItems>(() => {
    // A map out of rotation is not something a ranked series picks from.
    const inRotation = (maps.data ?? []).filter((map) => map.attrs.in_competitive !== false);
    const mapItems = inRotation.map((map) => asItem(map, map.parent?.name ?? null));
    const classes = descriptor?.character_classes ?? [];
    return {
      maps: inRotation.map((map) => ({
        id: map.id,
        name: map.name,
        group: map.parent?.slug ?? null,
        aliases: map.aliases
      })),
      mapItems,
      poolItems:
        offersModes && descriptor
          ? [
              ...inRotation.map((map) => asItem(map, kindLabel(descriptor, "map"))),
              ...(modes.data ?? []).map((mode) => asItem(mode, kindLabel(descriptor, "mode")))
            ]
          : mapItems,
      heroItems: (heroes.data ?? [])
        .map((hero) => asItem(hero, heroClass(hero)))
        .sort((left, right) => classes.indexOf(left.group ?? "") - classes.indexOf(right.group ?? ""))
    };
  }, [maps.data, heroes.data, modes.data, offersModes, descriptor, kindLabel]);

  // Only a first load that failed: a refetch that did must not take the draft off the screen.
  const failed = [rules, stages, encounters, catalog, maps, heroes].filter((query) => query.isLoadingError);
  if (failed.length > 0 || (layout.error && !opened)) {
    return (
      <PageStateCard
        state="error"
        title={t("loadFailed")}
        error={[...failed.map((query) => query.error), layout.error]}
        onAction={() => {
          failed.forEach((query) => void query.refetch());
          layout.retry();
        }}
      />
    );
  }
  const loading = stages.isPending || encounters.isPending || maps.isPending || heroes.isPending || layout.loading;
  if (rules.data == null || catalog.data == null || (loading && !opened)) {
    return <Skeleton className="h-96 w-full rounded-xl" />;
  }
  if (!opened) setOpened(true);
  return (
    <PreGameRules
      key={id}
      tournament={tournament}
      rules={rules.data}
      layout={layout}
      items={items}
      presets={catalog.data.presets}
    />
  );
}
