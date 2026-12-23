import Link from "next/link";
import { useTranslations } from "next-intl";

import { PersonLabel } from "@/components/PlayerName";
import { NumbersReveal } from "@/components/site/NumbersReveal";
import { PODIUM, Podium, PodiumAvatar, PodiumBar, PodiumRows } from "@/components/site/Podium";
import type { Formatter } from "@/lib/datetime";
import { getFormatter } from "@/lib/datetime/server";
import { canonicalDisplay, getPlayerSlug } from "@/lib/player";
import userService from "@/services/user.service";
import type { PlayerStatistics } from "@/types/statistics.types";
import type { UserProfile } from "@/types/user.types";

/**
 * The players with the most titles on the podium, #4–5 as rows scaled to the leader, with what the podium reads for
 * itself: the main character and career, in `profileGame`, of the three on it. A profile that cannot be read leaves
 * the player's initial.
 */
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
      <Titles players={players} profiles={profiles} format={format} />
    </NumbersReveal>
  );
}

function Titles({
  players,
  profiles,
  format
}: Readonly<{ players: PlayerStatistics[]; profiles: (UserProfile | null)[]; format: Formatter }>) {
  const t = useTranslations("workspace.podium");
  const href = (player: PlayerStatistics) => `/users/${getPlayerSlug(player.name)}`;

  return (
    <>
      <Podium
        places={players.slice(0, PODIUM).map((player, index) => {
          const profile = profiles[index] ?? null;
          const main = profile?.most_played_character ?? null;
          const { name, tag } = canonicalDisplay(player.name);
          return {
            key: player.id,
            href: href(player),
            title: player.name,
            name,
            tag,
            portrait: main?.image_path ? { src: main.image_path, title: t("main", { name: main.name }) } : null,
            note: profile
              ? t.rich("career", {
                  tournaments: format.number(profile.tournaments_count),
                  tournamentsCount: profile.tournaments_count,
                  maps: format.number(profile.maps_total),
                  mapsCount: profile.maps_total,
                  b: (chunks) => <b className="font-semibold text-[color:var(--aqt-fg)]">{chunks}</b>
                })
              : null,
            count: player.value,
            shown: format.number(player.value),
            times: true,
            unit: t("titles", { count: player.value })
          };
        })}
      />
      {players.length > PODIUM ? (
        <PodiumRows>
          {players.slice(PODIUM).map((player, index) => (
            <Link
              key={player.id}
              href={href(player)}
              prefetch={false}
              title={player.name}
              className="grid min-h-12 grid-cols-[1.375rem_1.875rem_minmax(0,1fr)_2.5rem] sm:grid-cols-[1.375rem_1.875rem_minmax(0,1fr)_minmax(2.5rem,7.5rem)_2.5rem] items-center gap-3 rounded-[10px] px-3 text-ui transition-colors hover:bg-[color:var(--aqt-overlay-3)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
            >
              <span className="text-center text-caption font-semibold tabular-nums text-[color:var(--aqt-fg-faint)]">
                {PODIUM + 1 + index}
              </span>
              <PodiumAvatar name={player.name} className="size-[30px] text-caption" />
              <PersonLabel display={canonicalDisplay(player.name)} className="font-semibold text-[color:var(--aqt-fg)]" />
              <PodiumBar share={player.value / players[0].value} className="max-sm:hidden" />
              <span className="text-right font-display text-heading font-bold tabular-nums text-[color:var(--aqt-fg)]">
                {format.number(player.value)}×
              </span>
            </Link>
          ))}
        </PodiumRows>
      ) : null}
    </>
  );
}
