"use client";

import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";

import { RoomChat } from "@/components/chat/RoomChat";
import { HEADER_TOP } from "@/components/match/EncounterAtoms";
import { EncounterCrumbs } from "@/components/match/EncounterCrumbs";
import { BackLink } from "@/components/site/BackLink";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import TeamName from "@/components/TeamName";
import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { encounterChatRoom } from "@/lib/realtime/chat-rooms";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import ffaService from "@/services/ffa.service";
import type { Encounter } from "@/types/encounter.types";

/**
 * The pre-game room of an FFA lobby: who is in it, and the chat.
 *
 * A lobby has no veto, no hero bans and no readiness gate — there are no two
 * sides to take turns, and the organizer enters every game's result — so the
 * duel room's whole phase machine is absent here rather than rendered as a
 * string of empty states. What is left is the one thing the room exists for:
 * the private channel where the lobby code and the rules are posted, on the
 * same `encounter:{id}:chat` topic the duel room uses.
 */
export function FfaPregameRoom({ encounter }: Readonly<{ encounter: Encounter }>) {
  const t = useTranslations();
  const lobbyQuery = useQuery({
    queryKey: tournamentQueryKeys.ffaLobby(encounter.tournament_id, encounter.id),
    queryFn: () => ffaService.getLobby(encounter.id)
  });
  const lobby = lobbyQuery.data ?? null;

  return (
    <>
      <div className="flex flex-col gap-5 pb-6">
        <ObjectBackdrop src={encounter.tournament?.cover_image_url} kind="field" />
        <header data-over-art="" className="grid gap-4">
          <div className={HEADER_TOP}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui text-[color:var(--aqt-fg-muted)]">
              <BackLink href={`/encounters/${encounter.id}`} className="me-2">
                {t("ffa.backToLobby")}
              </BackLink>
              <EncounterCrumbs encounter={encounter} compact />
            </div>
          </div>
          <h1 className="font-display text-headline font-bold leading-tight md:text-display">
            {lobby?.name ?? encounter.name}
          </h1>
          <p className="max-w-prose text-body text-[color:var(--aqt-fg-muted)]">
            {`${t("ffa.gamesPerLobby")}: ${lobby?.best_of ?? encounter.best_of}. ${t("ffa.roomHint")}`}
          </p>
        </header>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle asChild className="font-display text-title font-bold">
              <h2>{t("ffa.roomParticipants")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {lobbyQuery.isPending ? (
              <Skeleton className="h-24 w-full rounded-lg" />
            ) : lobby == null || lobby.rows.length === 0 ? (
              <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("ffa.lobbyEmpty")}</p>
            ) : (
              <ul className="grid gap-x-8 sm:grid-cols-2 xl:grid-cols-3">
                {[...lobby.rows]
                  .sort((left, right) => left.slot - right.slot)
                  .map((row) => (
                    <li
                      key={row.team_id}
                      className="flex min-h-12 items-center gap-3 border-b border-[color:var(--aqt-border)]"
                    >
                      <span className="w-6 shrink-0 text-body tabular-nums text-[color:var(--aqt-fg-dim)]">
                        {row.slot}
                      </span>
                      <TeamName team={{ name: row.team_name, image_url: row.team_image_url }} size="sm" />
                    </li>
                  ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <RoomChat room={encounterChatRoom(encounter.id)} />
    </>
  );
}
