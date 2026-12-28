"use client";

import { useEffect, useState } from "react";
import PlayerName from "@/components/PlayerName";
import { useTranslations } from "next-intl";

import {
  ContextDivision,
  ContextHeroes,
  ContextPlace,
  ContextTeam
} from "@/components/tournaments/PlayerContextCells";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@craazzzyyfoxx/admin-kit/ui/table";
import { useCatalogById } from "@/hooks/useCatalogEntities";
import { useFormatter } from "@/lib/datetime/client";
import { formatCompact } from "@/lib/format";
import { cn } from "@/lib/utils";
import userService from "@/services/user.service";
import type { LobbyLeaderboard, UserTournamentWithStats } from "@/types/user.types";

// Stats where a lower value is better (rank 1 = lowest). Mirrors the backend's
// `is_ascending_stat`, restricted to the stats the tiles can open.
const INVERSE_STATS = new Set(["deaths", "impact_rank"]);

interface Props {
  userId: number;
  /** Its game and own grid name the characters and draw the divisions. */
  tournament: Pick<UserTournamentWithStats, "id" | "discipline" | "division_grid_version">;
  /** Backend LogStatsName value, e.g. "kda" / "impact_rank". Null = closed. */
  stat: string | null;
  statLabel: string;
  onClose: () => void;
}

const medalColor = (rank: number): string | undefined => {
  if (rank === 1) return "var(--aqt-gold)";
  if (rank === 2) return "var(--aqt-silver)";
  if (rank === 3) return "var(--aqt-bronze)";
  return undefined;
};

// On a phone the rank and the name stay put while the rest of the row scrolls under them.
const STICKY_RANK = "w-8 min-w-8 px-2 text-right sm:w-10 max-sm:sticky max-sm:left-0 max-sm:z-10 max-sm:bg-card";
const STICKY_NAME =
  "px-3 max-sm:sticky max-sm:left-8 max-sm:z-10 max-sm:border-r max-sm:border-[color:var(--aqt-border)] max-sm:bg-card";
// Opaque, so nothing shows through the cells that stay put.
const YOU = "bg-[color-mix(in_srgb,var(--aqt-teal)_12%,var(--aqt-card))]";
const YOU_STICKY = "max-sm:bg-[color-mix(in_srgb,var(--aqt-teal)_12%,var(--aqt-card))]";

const LobbyLeaderboardModal = ({ userId, tournament, stat, statLabel, onClose }: Props) => {
  const t = useTranslations();
  const format = useFormatter();
  const tournamentId = tournament.id;
  const heroes = useCatalogById(stat ? tournament.discipline : null, "character");
  const [data, setData] = useState<LobbyLeaderboard | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [reqStat, setReqStat] = useState<string | null>(null);

  // Reset synchronously when the requested stat changes — a render-time state
  // adjustment (not an effect body), so we never call setState inside useEffect.
  if (stat !== reqStat) {
    setReqStat(stat);
    setData(null);
    setState(stat ? "loading" : "idle");
  }

  useEffect(() => {
    if (!stat) return;
    let cancelled = false;
    userService
      .getTournamentLeaderboard(userId, tournamentId, stat)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setState("idle");
      })
      .catch(() => {
        if (!cancelled) setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [stat, userId, tournamentId]);

  const isInverse = stat != null && INVERSE_STATS.has(stat);
  const entries = data?.entries ?? [];
  const leaderVal = entries.find((e) => e.rank === 1)?.value ?? entries[0]?.value ?? 0;
  const viewer = entries.find((e) => e.player_id === userId) ?? null;

  const barPct = (value: number): number => {
    if (!leaderVal || !value) return 0;
    const p = isInverse ? leaderVal / value : value / leaderVal;
    return Math.max(0, Math.min(100, p * 100));
  };

  return (
    <Dialog open={stat != null} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-[920px]">
        <DialogHeader>
          <DialogTitle>{statLabel}</DialogTitle>
          <DialogDescription className="aqt-tnum">
            {data ? t("users.overview.lastTournament.players", { count: data.total_players }) : null}
            {data ? (
              // The bar is for wider screens only.
              <span className="max-sm:hidden"> · {t("users.overview.leaderboard.vsLeader")}</span>
            ) : null}
            {isInverse ? ` · ${t("users.overview.leaderboard.lowerIsBetter")}` : null}
          </DialogDescription>
        </DialogHeader>

        {viewer ? (
          <div className="aqt-tnum rounded-[8px] border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] px-3 py-2 text-label text-[color:var(--aqt-fg-muted)]">
            {t("users.overview.leaderboard.yourRank", {
              rank: viewer.rank,
              total: data?.total_players ?? entries.length,
              pct: Math.max(0.01, viewer.rank / (data?.total_players ?? entries.length))
            })}
          </div>
        ) : null}

        {state === "loading" ? (
          <div className="flex flex-col gap-1.5 py-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-8 w-full" />
            ))}
          </div>
        ) : state === "error" ? (
          <p className="py-6 text-center text-caption text-[color:var(--aqt-fg-dim)]">{t("common.loadError")}</p>
        ) : entries.length === 0 ? (
          <p className="py-6 text-center text-caption text-[color:var(--aqt-fg-dim)]">{t("common.noData")}</p>
        ) : (
          <Table wrapperClassName="max-h-[60vh] overflow-y-auto" className="border-collapse">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className={STICKY_RANK}>
                  #
                </TableHead>
                <TableHead scope="col" className={STICKY_NAME}>
                  {t("tournamentDetail.stats.players.player")}
                </TableHead>
                <TableHead scope="col" className="px-3 text-right whitespace-nowrap">
                  {statLabel}
                </TableHead>
                <TableHead scope="col">{t("tournamentDetail.stats.players.division")}</TableHead>
                <TableHead scope="col">{t("tournamentDetail.stats.players.team")}</TableHead>
                <TableHead scope="col">{t("tournamentDetail.stats.players.place")}</TableHead>
                <TableHead scope="col">{t("tournamentDetail.stats.players.heroes")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((e) => {
                const isYou = e.player_id === userId;
                return (
                  <TableRow
                    key={e.player_id}
                    className={isYou ? YOU : undefined}
                  >
                    <TableCell className={cn("aqt-tnum py-2", STICKY_RANK, isYou && YOU_STICKY)}>
                      <span className="font-bold" style={{ color: medalColor(e.rank) ?? "var(--aqt-fg-faint)" }}>
                        {e.rank}
                      </span>
                    </TableCell>
                    <TableCell className={cn("py-2", STICKY_NAME, isYou && YOU_STICKY)}>
                      <div className="flex min-w-0 items-center gap-2">
                        <PlayerName display={e.display} className="max-w-[7rem] text-caption sm:max-w-[12rem] text-[color:var(--aqt-fg)]" />
                        {isYou ? (
                          <Eyebrow className="aqt-tnum shrink-0 text-[color:var(--aqt-teal)] max-sm:sr-only">
                            {t("users.overview.leaderboard.you")}
                          </Eyebrow>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      <div className="flex items-center justify-end gap-2">
                        <span className="h-[5px] w-16 shrink-0 max-sm:hidden overflow-hidden rounded-full bg-[color:var(--aqt-card-2)]">
                          <span
                            className="block h-full rounded-full"
                            style={{
                              width: `${barPct(e.value)}%`,
                              background: "linear-gradient(90deg, var(--aqt-teal-deep), var(--aqt-teal))"
                            }}
                          />
                        </span>
                        <span className="aqt-tnum w-14 text-right font-bold text-[color:var(--aqt-fg)]">
                          {formatCompact(format, e.value)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="py-2">
                      <ContextDivision
                        division={e.division}
                        grid={tournament.division_grid_version}
                        discipline={tournament.discipline}
                      />
                    </TableCell>
                    <TableCell className="py-2">
                      <ContextTeam tournament={tournamentId} team={e.team} />
                    </TableCell>
                    <TableCell className="py-2">
                      <ContextPlace place={e.placement} />
                    </TableCell>
                    <TableCell className="py-2">
                      <ContextHeroes ids={e.character_ids} catalog={heroes} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default LobbyLeaderboardModal;
