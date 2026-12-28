"use client";

import { useId, useMemo, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Play, Shuffle, TriangleAlert } from "lucide-react";

import { EmptyNote, LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { SettingGroup } from "@/components/kit/SettingRow";
import { SIDE_TEXT } from "@/components/match/EncounterAtoms";
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import { PickBanItemThumb } from "@/components/pick-ban/PickBanItemThumb";
import { useSideLabel } from "@/components/pick-ban/useSideLabel";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useRoleCodeName } from "@/hooks/useRoleName";
import { roundScope, scopeKey, type PlanScope } from "@/lib/tournament/pre-game-plan";
import { cn } from "@/lib/utils";
import type {
  PickBanKind,
  PickBanRound,
  PickBanTrial,
  PickBanTrialTeam
} from "@/types/tournament.types";

import type { CatalogueItem } from "./ItemToggles";
import { matchStory, type StoryMap, type StoryTurn } from "./match-story";
import type { StageRounds } from "./useTournamentRounds";

const SIDE = { 1: "A", 2: "B" } as const;
/** With fewer bans than this the count of heroes left says nothing. */
const MANY_BANS = 8;
/** Past two, names push a turn onto several lines: the portraits stand alone, named for assistive tech. */
const NAMED_ITEMS = 2;

type ItemsById = ReadonlyMap<number, CatalogueItem>;

const byId = (items: readonly CatalogueItem[]): ItemsById =>
  new Map(items.map((item) => [item.id, item]));

/** The whole match as the captains will play it, on an example the server plays out by the same rules. */
export function MatchPreview({
  discipline,
  example,
  stale,
  chosen,
  round,
  stages,
  roundName,
  otherRules,
  maps: mapItems,
  heroes: heroItems,
  error,
  onRetry,
  onSelectRound,
  onWinner,
  onShuffle,
  onTry,
  children
}: Readonly<{
  discipline: string;
  /** The round's example, with the series length it was played for; undefined while it is on its way. */
  example: { trial: PickBanTrial | null; round: PickBanRound } | undefined;
  /** The example plays an older draft: the next one is on its way. */
  stale: boolean;
  /** Whether there are any rules to play an example by. */
  chosen: boolean;
  round: PickBanRound | null;
  stages: readonly StageRounds[];
  roundName: (scope: PlanScope) => string;
  /** The round plays by other rules than the ones being edited; opens those. */
  otherRules: { onOpen: () => void } | null;
  maps: readonly CatalogueItem[];
  heroes: readonly CatalogueItem[];
  /** Why the server could not judge the rules. */
  error: Error | null;
  onRetry: () => void;
  onSelectRound: (round: string) => void;
  onWinner: (map: number, team: PickBanTrialTeam) => void;
  onShuffle: () => void;
  onTry: () => void;
  /** The rules in words, below the example. */
  children: ReactNode;
}>) {
  const t = useTranslations("pickBan.admin.example");
  const maps = useMemo(() => byId(mapItems), [mapItems]);
  const heroes = useMemo(() => byId(heroItems), [heroItems]);
  const played = stages.filter((one) => one.rounds.length > 0);
  const story = example?.trial == null ? null : matchStory(example.trial, example.round.best_of);

  let body: ReactNode;
  if (!chosen) body = <EmptyNote>{t("noRules")}</EmptyNote>;
  else if (round == null) body = <EmptyNote>{t("noRounds")}</EmptyNote>;
  else if (error) body = <LoadErrorNote title={t("failed")} error={error} onRetry={onRetry} />;
  else if (example == null) body = <Skeleton className="h-64 w-full" />;
  else if (story == null) body = <EmptyNote>{t("broken")}</EmptyNote>;
  else {
    body = (
      <>
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">
          {t.rich("teamA", { a: () => <TeamMark team={1} /> })}
        </p>
        <ol className="mt-3 flex flex-col gap-4">
          {story.before.length > 0 ? (
            <li>
              <h3 className="text-body font-semibold text-[color:var(--aqt-fg)]">
                {t("beforeMatch")}
              </h3>
              <Turns discipline={discipline} kind="map" turns={story.before} items={maps} />
            </li>
          ) : null}
          {story.maps.map((map) => (
            <li key={map.position}>
              <MapStory
                discipline={discipline}
                map={map}
                last={map.position === example.round.best_of}
                maps={maps}
                heroes={heroes}
                onWinner={(team) => onWinner(map.position, team)}
              />
            </li>
          ))}
        </ol>
        {example.trial?.dead_end != null ? (
          <p className="mt-4 flex gap-2 text-body text-[color:var(--aqt-fg)]">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
            {t("deadEnd", {
              reason: example.trial.dead_end.code,
              kind: example.trial.dead_end.kind
            })}
          </p>
        ) : null}
        {story.seconds == null || story.seconds > 0 ? (
          <p className="mt-4 text-caption text-[color:var(--aqt-fg-muted)]">
            {story.seconds == null
              ? t("noLimit")
              : t("duration", { count: Math.ceil(story.seconds / 60) })}
          </p>
        ) : null}
      </>
    );
  }

  return (
    <SettingGroup id="example" title={t("title")} flush>
      <div className="flex flex-col gap-3 px-5 py-4">
        {chosen && round != null && (played.length > 1 || played[0].rounds.length > 1) ? (
          <Select value={scopeKey(roundScope(round))} onValueChange={onSelectRound}>
            <SelectTrigger aria-label={t("round")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {played.map(({ stage, rounds }) => (
                <SelectGroup key={stage.id}>
                  {played.length > 1 ? <SelectLabel>{stage.name}</SelectLabel> : null}
                  {rounds.map((one) => (
                    <SelectItem key={scopeKey(roundScope(one))} value={scopeKey(roundScope(one))}>
                      {t("roundOption", { round: roundName(roundScope(one)), count: one.best_of })}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {otherRules == null || !chosen ? null : (
          <p className="text-caption text-[color:var(--aqt-fg-muted)]">
            {t("otherRules")}{" "}
            <Button type="button" variant="link" size="inline" onClick={otherRules.onOpen}>
              {t("openThem")}
            </Button>
          </p>
        )}
        {story != null ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onTry}>
              <Play aria-hidden />
              {t("try")}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onShuffle}>
              <Shuffle aria-hidden />
              {t("another")}
            </Button>
          </div>
        ) : null}
        <div aria-busy={stale} className={cn("transition-opacity", stale && "opacity-60")}>
          {body}
        </div>
      </div>
      {children}
    </SettingGroup>
  );
}

function TeamMark({ team }: Readonly<{ team: PickBanTrialTeam }>) {
  return <b className={cn("font-semibold", SIDE_TEXT[team])}>{SIDE[team]}</b>;
}

function MapStory({
  discipline,
  map,
  last,
  maps,
  heroes,
  onWinner
}: Readonly<{
  discipline: string;
  map: StoryMap;
  last: boolean;
  maps: ItemsById;
  heroes: ItemsById;
  onWinner: (team: PickBanTrialTeam) => void;
}>) {
  const t = useTranslations("pickBan.admin.example");
  const roleName = useRoleCodeName();
  const winnerId = useId();
  const item = map.mapId == null ? undefined : maps.get(map.mapId);
  const catalog = [...heroes.keys()];
  const only = map.playable?.item_ids.toSorted(
    (left, right) => catalog.indexOf(left) - catalog.indexOf(right)
  );
  if (!map.needed) {
    return (
      <p className="text-body text-[color:var(--aqt-fg-dim)]">
        {t("notNeeded", { number: map.position })}
      </p>
    );
  }
  return (
    <>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="text-body font-semibold text-[color:var(--aqt-fg)]">
          {t("map", { number: map.position })}
        </h3>
        {!last && map.winner != null ? (
          <div className="flex items-center gap-2">
            <span id={winnerId} className="text-caption text-[color:var(--aqt-fg-muted)]">
              {t("winner")}
            </span>
            <ToggleGroup
              size="sm"
              aria-labelledby={winnerId}
              value={String(map.winner)}
              onValueChange={(team) => onWinner(team === "1" ? 1 : 2)}
            >
              <ToggleGroupItem value="1" accent="var(--aqt-teal)">
                {SIDE[1]}
              </ToggleGroupItem>
              <ToggleGroupItem value="2" accent="var(--aqt-rose)">
                {SIDE[2]}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        ) : null}
      </div>
      <Turns
        discipline={discipline}
        kind="map"
        turns={map.mapTurns.filter((turn) => turn.team != null)}
        items={maps}
      />
      {map.mapId != null && !map.mapTurns.some((turn) => turn.action === "pick") ? (
        <p className="mt-1.5 flex items-center gap-2 text-body font-medium text-[color:var(--aqt-fg)]">
          <PickBanItemThumb
            kind="map"
            item={item && { name: item.name, image_path: item.imageSrc }}
            name={item?.name ?? `#${map.mapId}`}
            size={28}
          />
          {t("plays", { map: item?.name ?? `#${map.mapId}` })}
        </p>
      ) : null}
      {only != null ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-body text-[color:var(--aqt-fg-muted)]">
          {t("only", {
            bans: String(map.playable?.bans),
            roles: countByRole(only, heroes, roleName)
          })}
          <Faces kind={CHARACTER_PICK_BAN_KIND} ids={only} items={heroes} />
        </div>
      ) : null}
      <Turns
        discipline={discipline}
        kind={CHARACTER_PICK_BAN_KIND}
        turns={map.heroTurns}
        items={heroes}
      />
      {map.carried.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-body text-[color:var(--aqt-fg-muted)]">
          {t("carried")}
          <Faces kind={CHARACTER_PICK_BAN_KIND} ids={map.carried} items={heroes} />
        </div>
      ) : null}
      {map.bannedCount >= MANY_BANS ? (
        <p className="mt-1.5 text-caption text-[color:var(--aqt-fg-muted)]">
          {t("left", { banned: map.bannedCount, roles: countByRole(map.left, heroes, roleName) })}
        </p>
      ) : null}
    </>
  );
}

function countByRole(
  ids: readonly number[],
  heroes: ItemsById,
  roleName: (code: string) => string
): string {
  const counts = new Map<string, number>();
  for (const id of ids) {
    const role = heroes.get(id)?.group;
    if (role != null) counts.set(role, (counts.get(role) ?? 0) + 1);
  }
  return [...counts].map(([role, count]) => `${roleName(role)} ${count}`).join(", ");
}

function Turns({
  discipline,
  kind,
  turns,
  items
}: Readonly<{
  discipline: string;
  kind: PickBanKind;
  turns: readonly StoryTurn[];
  items: ItemsById;
}>) {
  const t = useTranslations("pickBan.admin.example.turn");
  const sideLabel = useSideLabel();
  if (turns.length === 0) return null;
  return (
    <ul className="mt-1.5 flex flex-col gap-1.5">
      {turns.map((turn) => (
        <li
          key={turn.key}
          className="flex flex-wrap items-center gap-1.5 text-body text-[color:var(--aqt-fg-muted)]"
        >
          {turn.team == null ? null : <TeamMark team={turn.team} />}
          {t(turn.action)}
          {turn.side == null ? null : (
            <span className="text-[color:var(--aqt-fg)]">{sideLabel(discipline, turn.side)}</span>
          )}
          <Faces kind={kind} ids={turn.items} items={items} />
        </li>
      ))}
    </ul>
  );
}

function Faces({
  kind,
  ids,
  items
}: Readonly<{ kind: PickBanKind; ids: readonly number[]; items: ItemsById }>) {
  return ids.map((id) => {
    const item = items.get(id);
    const name = item?.name ?? `#${id}`;
    return (
      <span
        key={id}
        className="inline-flex min-w-0 items-center gap-1.5 text-[color:var(--aqt-fg)]"
      >
        <PickBanItemThumb
          kind={kind}
          item={item && { name: item.name, image_path: item.imageSrc }}
          name={name}
          size={22}
        />
        {ids.length > NAMED_ITEMS ? <span className="sr-only">{name}</span> : name}
      </span>
    );
  });
}
