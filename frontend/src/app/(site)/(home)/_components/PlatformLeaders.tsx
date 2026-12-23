import type { CSSProperties } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Crown } from "lucide-react";

import { PersonLabel } from "@/components/PlayerName";
import { MoreLink, OpenEmptyRow, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import Image from "@/components/ui/image";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { ServerGameScopeNotice } from "@/components/workspace/ServerGameScopeNotice";
import type { Formatter } from "@/lib/datetime";
import { getFormatter } from "@/lib/datetime/server";
import { canonicalDisplay, getPlayerSlug } from "@/lib/player";
import { resolveServerPageGame } from "@/lib/site/discipline-server";
import { cn, initials } from "@/lib/utils";
import statisticsService from "@/services/statistics.service";
import userService from "@/services/user.service";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { PlayerStatistics } from "@/types/statistics.types";
import type { UserProfile } from "@/types/user.types";

import { homeScope } from "./home-scope";
import { NumbersReveal } from "./NumbersReveal";
import styles from "./PlatformLeaders.module.css";

const TITLE_ID = "home-leaders-title";
const TOP = 5;
const PODIUM = 3;

/** By place: #1 stands in the middle, #2 on its left, #3 on its right. */
const PLACE_CLASS = [styles.p1, styles.p2, styles.p3];

/**
 * The players with the most titles in the viewed scope, on a podium (#4–5 as rows under it). Titles span every game
 * under "all games" and the game's own under one (spec §6.5); the main characters and careers are one game's: the
 * page's, or under all games the first one installed. An invalid or empty game reads nothing and shows its notice,
 * never another game's. A failed read says so, a failed profile leaves the player's initial.
 */
export async function PlatformLeaders({ discipline }: Readonly<{ discipline: string | string[] | undefined }>) {
  const [{ init, resolution }, { workspaceId }] = await Promise.all([resolveServerPageGame("multi", discipline), homeScope()]);
  const page = resolution?.game ?? null;
  const boards = page?.kind === "all" || page?.kind === "game";
  const game = page?.kind === "game" ? page.code : null;
  const profileGame = game ?? (init.disciplines ?? []).find((entry) => entry.enabled)?.code ?? null;

  const [t, champions] = await Promise.all([
    getTranslations("home.leaders"),
    boards
      ? statisticsService.getChampions(game, workspaceId === "all" ? { skipWorkspace: true } : { workspaceId }).catch(() => null)
      : null
  ]);
  const top = champions === null ? null : champions.results.slice(0, TOP);

  return (
    <Section labelledBy={TITLE_ID} className="flex flex-col">
      <SectionHead title={t("mostWins")} titleId={TITLE_ID} aside={<MoreLink href="/statistics">{t("more")}</MoreLink>} />
      <ServerGameScopeNotice initial={init} />
      {!boards ? null : top === null ? (
        <OpenLoadError />
      ) : top.length === 0 ? (
        <OpenEmptyRow />
      ) : (
        <div className="flex flex-1 flex-col rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]">
          <TitlesPodium players={top} profileGame={profileGame} />
        </div>
      )}
    </Section>
  );
}

/** The podium with what it reads for itself: the main character and career, in `profileGame`, of the three on it. */
export async function TitlesPodium({
  players,
  profileGame
}: Readonly<{ players: PlayerStatistics[]; profileGame: string | null }>) {
  const [format, profiles] = await Promise.all([
    getFormatter(),
    Promise.all(
      players
        .slice(0, PODIUM)
        .map((player) => (profileGame ? userService.getUserProfile(player.id, profileGame, "all").catch(() => null) : null))
    )
  ]);
  return (
    <NumbersReveal className="flex flex-1 flex-col justify-end px-4 pb-2 pt-3">
      <Podium players={players} profiles={profiles} format={format} />
    </NumbersReveal>
  );
}

/**
 * The top three on a podium in medal colours, the title counts on the steps, then #4–5 as rows with a bar scaled to
 * the leader. A podium player shows their main character and career when their profile was read.
 */
function Podium({
  players,
  profiles,
  format
}: Readonly<{ players: PlayerStatistics[]; profiles: (UserProfile | null)[]; format: Formatter }>) {
  const t = useTranslations("home.leaders");
  const leader = players[0].value;

  return (
    <>
      <ol className={styles.podium}>
        {players.slice(0, PODIUM).map((player, index) => {
          const profile = profiles[index] ?? null;
          const portrait = profile?.most_played_character ?? null;
          const { name, tag: suffix } = canonicalDisplay(player.name);
          return (
            <li key={player.id} className={cn(PLACE_CLASS[index], "min-w-0")}>
              <Link
                href={`/users/${getPlayerSlug(player.name)}`}
                prefetch={false}
                title={player.name}
                className={cn(
                  styles.place,
                  "flex flex-col items-center rounded-xl text-center focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-[color:var(--aqt-teal)]"
                )}
              >
                <span className={cn(styles.who, "flex max-w-full flex-col items-center px-1 pb-3.5")}>
                  {index === 0 ? (
                    <Crown
                      aria-hidden
                      className={cn(styles.crown, "mb-1.5 size-[34px] fill-current text-[color:var(--aqt-medal-gold)]")}
                    />
                  ) : null}
                  <Avatar
                    name={player.name}
                    portrait={portrait}
                    title={portrait ? t("main", { name: portrait.name }) : undefined}
                    className={cn("mb-2.5", index === 0 ? "size-[72px] text-headline" : "size-[46px] text-title")}
                  />
                  <span
                    className={cn(
                      "block max-w-full truncate font-display font-bold text-[color:var(--aqt-fg)]",
                      index === 0 ? "text-title" : "text-heading"
                    )}
                  >
                    {name}
                  </span>
                  {suffix ? <span className="mt-0.5 text-label text-[color:var(--aqt-fg-faint)]">{suffix}</span> : null}
                  {profile ? (
                    <span className="mt-1.5 text-label text-[color:var(--aqt-fg-muted)]">
                      {t.rich("career", {
                        tournaments: format.number(profile.tournaments_count),
                        tournamentsCount: profile.tournaments_count,
                        maps: format.number(profile.maps_total),
                        mapsCount: profile.maps_total,
                        b: (chunks) => <b className="font-semibold text-[color:var(--aqt-fg)]">{chunks}</b>
                      })}
                    </span>
                  ) : null}
                </span>
                <span className={styles.slot}>
                  <span className={styles.block}>
                    <span className="flex items-baseline font-display text-display">
                      <b data-count={player.value} className={cn(styles.gradient, "font-extrabold tabular-nums")}>
                        {format.number(player.value)}
                      </b>
                      <span aria-hidden className={cn(styles.times, "font-extrabold")}>×</span>
                    </span>
                    <span className="mt-1.5 text-label text-[color:var(--aqt-fg-muted)]">
                      {t("titles", { count: player.value })}
                    </span>
                    <span aria-hidden className={styles.rank}>
                      {index + 1}
                    </span>
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
      {players.length > PODIUM ? (
        <ol start={PODIUM + 1} className={cn(styles.rows, "mt-2.5")}>
          {players.slice(PODIUM).map((player, index) => (
            <li key={player.id} className={styles.rise} style={{ "--d": `${1250 + index * 90}ms` } as CSSProperties}>
              <Link
                href={`/users/${getPlayerSlug(player.name)}`}
                prefetch={false}
                title={player.name}
                className="grid min-h-12 grid-cols-[1.375rem_1.875rem_minmax(0,1fr)_2.5rem] sm:grid-cols-[1.375rem_1.875rem_minmax(0,1fr)_minmax(2.5rem,7.5rem)_2.5rem] items-center gap-3 rounded-[10px] px-3 text-ui transition-colors hover:bg-[color:var(--aqt-overlay-3)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
              >
                <span className="text-center text-caption font-semibold tabular-nums text-[color:var(--aqt-fg-faint)]">
                  {PODIUM + 1 + index}
                </span>
                <Avatar name={player.name} portrait={null} className="size-[30px] text-caption" />
                <PersonLabel display={canonicalDisplay(player.name)} className="font-semibold text-[color:var(--aqt-fg)]" />
                <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-3)] max-sm:hidden">
                  <span
                    className={cn(styles.bar, "block h-full rounded-full bg-[color:var(--aqt-teal)]")}
                    style={{ width: `${(player.value / leader) * 100}%` }}
                  />
                </span>
                <span className="text-right font-display text-heading font-bold tabular-nums text-[color:var(--aqt-fg)]">
                  {format.number(player.value)}×
                </span>
              </Link>
            </li>
          ))}
        </ol>
      ) : null}
    </>
  );
}

/** A player's main character, or the first letter of their name when their profile could not tell. */
function Avatar({
  name,
  portrait,
  title,
  className
}: Readonly<{ name: string; portrait: CatalogEntityRead | null; title?: string; className: string }>) {
  return (
    <span
      aria-hidden
      title={title}
      className={cn(
        styles.avatar,
        "relative grid shrink-0 place-items-center overflow-hidden rounded-full font-display font-bold",
        className
      )}
    >
      {portrait?.image_path ? (
        <Image src={portrait.image_path} alt="" fill sizes="72px" className="object-cover" />
      ) : (
        initials(name, 1)
      )}
    </span>
  );
}

export function PlatformLeadersSkeleton() {
  return (
    <div aria-hidden>
      <Skeleton className="mb-4 h-6 w-52" />
      <Skeleton className="h-[31rem] w-full rounded-xl" />
    </div>
  );
}
