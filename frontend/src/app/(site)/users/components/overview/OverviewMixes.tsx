import { getTranslations } from "next-intl/server";
import { ArrowRight } from "lucide-react";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { ResTag, type ResTagKind } from "@/components/match/cells";
import { CARD_HEAD_LINK, CardSurface } from "@/components/profile/atoms";
import { getFormatter } from "@/lib/datetime/server";
import type { StatsScope } from "@/lib/site/stats-scope";
import { customGameService, type MixOutcome, type MixPlayerRecord } from "@/services/custom-game.service";

const RESULT: Record<MixOutcome, ResTagKind> = { win: "w", loss: "l", draw: "d" };

/** The player's record in one game's mixes; `null` when they never played one there. */
export async function readMixRecord(userId: number, discipline: string, scope: StatsScope): Promise<MixPlayerRecord | null> {
  const record = await customGameService.playerRecord(userId, discipline, scope);
  return record.games > 0 ? record : null;
}

/** The player's place in the mix rating, their wins and the last matches they played in mixes. */
export async function MixesCard({
  record,
  discipline,
  gameName
}: Readonly<{
  record: MixPlayerRecord;
  discipline: string;
  /** Set where the page shows no one game: then the card names its own. */
  gameName?: string;
}>) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);

  return (
    <CardSurface
      flush
      title={t("users.overview.mixes.title")}
      subtitle={gameName}
      action={
        <HoverPrefetchLink href={`/balancer/mix?view=rating&discipline=${discipline}`} className={CARD_HEAD_LINK}>
          {t("users.overview.mixes.rating")}
          <ArrowRight aria-hidden className="size-3" />
        </HoverPrefetchLink>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4.5 py-4">
        {record.place !== null ? (
          <p className="flex items-center gap-3">
            <b className="font-display text-headline font-bold tabular-nums text-[color:var(--aqt-fg)]">
              {format.number(record.place)}
            </b>{" "}
            <span className="text-caption text-[color:var(--aqt-fg-muted)]">
              {t("mixes.me.place", { total: record.ranked })}
            </span>
          </p>
        ) : (
          <p className="min-w-0 flex-1 text-caption text-[color:var(--aqt-fg-muted)]">
            {t("users.overview.mixes.unranked", { games: record.games, minGames: record.min_games })}
          </p>
        )}
        <dl className="flex items-baseline gap-2">
          <dt className="text-caption text-[color:var(--aqt-fg-muted)]">{t("mixes.leaderboard.wins")}</dt>
          <dd className="font-display text-heading font-bold tabular-nums text-[color:var(--aqt-fg)]">
            {t("mixes.me.winsOf", { wins: record.wins, games: record.games })}
          </dd>
        </dl>
      </div>
      <h3 className="border-t border-[color:var(--aqt-border)] px-4.5 pb-1.5 pt-3 text-caption text-[color:var(--aqt-fg-muted)]">
        {t("mixes.me.form")}
      </h3>
      <ul className="divide-y divide-[color:var(--aqt-border)]">
        {record.last.map((match, index) => (
          // One mix holds several of them and the wire names no match.
          <li key={index}>
            <HoverPrefetchLink
              href={`/balancer/mix/${match.custom_game_id}`}
              className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 px-4.5 py-2.5 transition-colors hover:bg-[color:var(--aqt-overlay-2)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
            >
              <ResTag kind={RESULT[match.outcome]} />
              <span className="line-clamp-2 text-caption font-medium text-[color:var(--aqt-fg)] [overflow-wrap:anywhere]">
                {match.mix_name}
              </span>
              <span className="text-label tabular-nums text-[color:var(--aqt-fg-dim)]">
                {format.dateTime(new Date(match.played_at), { day: "numeric", month: "short" })}
              </span>
            </HoverPrefetchLink>
          </li>
        ))}
      </ul>
    </CardSurface>
  );
}

/** The overview's mixes block; absent for whoever never played one, and when that cannot be read. */
export default async function OverviewMixes({
  user,
  scope,
  discipline
}: Readonly<{ user: { id: number }; scope: StatsScope; discipline: string }>) {
  const record = await readMixRecord(user.id, discipline, scope).catch(() => null);
  return record && <MixesCard record={record} discipline={discipline} />;
}
