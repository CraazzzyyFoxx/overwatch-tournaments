"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { ExternalLink, Repeat2, Send } from "lucide-react";

import { DiscordPostStatus } from "@/app/balancer/mix/_components/DiscordPostStatus";
import { CARD_TITLE_CLASS } from "@/app/balancer/mix/pickup-chrome";
import PlayerName from "@/components/PlayerName";
import { useFormatter } from "@/lib/datetime/client";
import { cn } from "@/lib/utils";
import type { CustomGameDiscordPost, MixEvening } from "@/services/custom-game.service";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";

/**
 * What a finished mix came to: every player by wins, how far their rank moved, and the statistics of the matches that
 * have them. Then what a host does next: the same mix again, or this table in Discord.
 *
 * Points are one public number for everybody. The ranker's amounts are each player's own, so then the column holds the
 * reader's total alone (`viewer.rankChange`, off their private seat read) and says nothing about anybody else's.
 */
export function EveningSummary({
  evening,
  discipline,
  viewer,
  onRepeat,
  discord
}: Readonly<{
  evening: MixEvening;
  discipline: string;
  /** The signed-in reader's own row; `null` when they did not play. */
  viewer: { memberId: number; rankChange: number | null } | null;
  /** `null` for whoever may not create a mix here. */
  onRepeat: (() => void) | null;
  /** `null` for whoever does not run the mix, and without a mix channel. */
  discord: { post: CustomGameDiscordPost | null; pending: boolean; onPost: () => void } | null;
}>) {
  const t = useTranslations("mixes.evening");
  const tMe = useTranslations("mixes.me");
  const tBoard = useTranslations("mixes.leaderboard");
  const tMatches = useTranslations("matches");
  const format = useFormatter();
  const titleId = useId();

  const ownOnly = evening.rank_by === "ranker" && viewer?.rankChange != null;
  const showsRank = evening.rank_by === "points" || ownOnly;
  const statCodes = evening.stat_codes;
  const partialStats = statCodes.length > 0 && evening.stat_matches < evening.matches;
  const statLabel = (code: string) => {
    const key = `${discipline}.colTitle.${code}` as Parameters<typeof tMatches>[0];
    return tMatches.has(key) ? tMatches(key) : code;
  };
  const posting = discord !== null && (discord.pending || discord.post?.status === "pending");
  const posted = !posting && discord?.post?.status === "posted";

  return (
    <Card asChild>
      <section aria-labelledby={titleId} className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-4 py-3">
          <h2 id={titleId} className={CARD_TITLE_CLASS}>
            {t("title")}
          </h2>
          <p className="text-body text-[color:var(--aqt-fg-muted)]">
            {t("matches", { count: evening.matches })}
            <span aria-hidden="true" className="mx-2 text-[color:var(--aqt-fg-dim)]">
              ·
            </span>
            {t("players", { count: evening.players.length })}
          </p>
          <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden max-sm:ml-0 max-sm:w-full">
            {discord ? <DiscordPostStatus post={discord.post} sending={discord.pending} /> : null}
            {posted && discord?.post?.url ? (
              <Button asChild variant="link" size="sm" className="px-0">
                <a href={discord.post.url} target="_blank" rel="noreferrer">
                  {t("openPost")}
                  <ExternalLink aria-hidden="true" />
                </a>
              </Button>
            ) : null}
            {discord ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={posting}
                onClick={discord.onPost}
                className="max-sm:h-10 max-sm:flex-1"
              >
                {posting ? <Spinner /> : <Send aria-hidden="true" />}
                {t(posted ? "repost" : "post")}
              </Button>
            ) : null}
            {onRepeat ? (
              <Button type="button" size="sm" onClick={onRepeat} className="max-sm:h-10 max-sm:flex-1">
                <Repeat2 aria-hidden="true" />
                {t("repeat")}
              </Button>
            ) : null}
          </div>
        </div>
        <div
          role="region"
          aria-labelledby={titleId}
          tabIndex={0}
          className="overflow-x-auto border-t border-[color:var(--aqt-border)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
        >
          <Table
            className={cn("border-collapse", statCodes.length > 0 && "sm:min-w-[44rem]")}
            wrapperClassName="overflow-visible"
          >
            <TableHeader>
              <TableRow className="whitespace-nowrap">
                <TableHead scope="col" className="py-2.5 ps-4 pe-0 text-start">
                  {t("player")}
                </TableHead>
                <TableHead scope="col" className={cn("py-2.5 text-end", !showsRank && statCodes.length === 0 && "pe-4")}>
                  {t("wins")}
                </TableHead>
                {showsRank ? (
                  <TableHead scope="col" className={cn("py-2.5 text-end", statCodes.length === 0 && "pe-4")}>
                    {t("rank")}
                  </TableHead>
                ) : null}
                {statCodes.map((code) => (
                  <TableHead key={code} scope="col" className="py-2.5 text-end last:pe-4">
                    {statLabel(code)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {evening.players.map((player) => {
                const own = player.workspace_member_id === viewer?.memberId;
                const change = ownOnly ? (own ? viewer.rankChange : null) : player.rank_change;
                return (
                  <TableRow key={player.workspace_member_id} className="text-body">
                    <TableHead
                      scope="row"
                      // On a phone the name gives way, so the wins and the rank are on screen without scrolling.
                      className={cn(
                        "min-w-0 max-w-[16rem] py-2.5 ps-4 pe-0 text-start text-body font-normal normal-case tracking-normal",
                        statCodes.length > 0 ? "max-sm:min-w-32 max-sm:max-w-32" : "max-sm:w-full max-sm:max-w-0"
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <PlayerName display={player.display} className="text-body text-[color:var(--aqt-fg)]" />
                        {own ? (
                          <span className="shrink-0 text-caption font-semibold text-[color:var(--aqt-teal)]">
                            {tBoard("you")}
                          </span>
                        ) : null}
                      </span>
                    </TableHead>
                    <TableCell className="whitespace-nowrap py-2.5 text-end text-body tabular-nums last:pe-4">
                      {tMe("winsOf", { wins: player.wins, games: player.games })}
                    </TableCell>
                    {showsRank ? (
                      <TableCell
                        className={cn(
                          "whitespace-nowrap py-2.5 text-end text-body font-semibold tabular-nums last:pe-4",
                          change != null && change > 0 && "text-success",
                          change != null && change < 0 && "text-danger"
                        )}
                      >
                        {change == null
                          ? null
                          : `${change > 0 ? "+" : change < 0 ? "−" : ""}${format.number(Math.abs(change))}`}
                      </TableCell>
                    ) : null}
                    {statCodes.map((code) => {
                      const value = player.stats?.[code];
                      return (
                        <TableCell key={code} className="py-2.5 text-end text-body tabular-nums last:pe-4">
                          {value == null ? "—" : format.number(value, { maximumFractionDigits: 0 })}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        {ownOnly || partialStats ? (
          <div className="space-y-1 border-t border-[color:var(--aqt-border)] px-4 py-2.5 text-caption text-[color:var(--aqt-fg-muted)]">
            {ownOnly ? <p>{t("ownOnly")}</p> : null}
            {partialStats ? (
              <p>{t("statsOf", { count: evening.stat_matches, total: evening.matches })}</p>
            ) : null}
          </div>
        ) : null}
      </section>
    </Card>
  );
}
