"use client";

import { useContext, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useNow, useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useCastState } from "@/hooks/cast/useCastState";
import { airStateOf, OnAirContext } from "@/hooks/cast/useTournamentCast";
import { ApiError } from "@/lib/api/error";
import { casterCall } from "@/lib/cast/lobby";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { notify } from "@/lib/notify";
import castService from "@/services/cast.service";
import { useAuthProfileStore, type AuthProfile } from "@/stores/auth-profile.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { Encounter } from "@/types/encounter.types";

/** The caster may correct his tag while the teams wait, and no event carries it: it is not public. */
const INVITE_POLL_MS = 20_000;

type Viewer = AuthProfile["id"];

/**
 * The community's broadcast shows this match next, or now. Its players are asked
 * to wait for the caster until he answers, so it speaks to anyone on the two
 * rosters; the room knows only its captains by itself.
 */
export function AirNotice({ encounter, captain }: Readonly<{ encounter: Encounter; captain: boolean }>) {
  const t = useTranslations("pickBan.room.air");
  const air = useContext(OnAirContext);
  const user = useAuthProfileStore((state) => state.user);
  const community = useWorkspaceStore((state) =>
    state.workspaces.find((item) => item.id === encounter.workspace_id)
  );
  const state = airStateOf(air, encounter.id);
  if (state === null) return null;

  const shown = t(state === "onAir" ? "onAir" : "next");
  const plays =
    captain ||
    encounter.teams.some((seat) =>
      seat.team?.players?.some((player) =>
        user?.linkedPlayers?.some((linked) => linked.playerId === player.user_id)
      )
    );

  return (
    <Alert className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 bg-[color:var(--aqt-card)]">
      <div className="min-w-0 space-y-1">
        {user && plays ? (
          <PlayersNotice encounter={encounter} viewerId={user.id} otherwise={shown} />
        ) : (
          <Title>{shown}</Title>
        )}
      </div>
      {community ? <p>{t("community", { name: community.name })}</p> : null}
    </Alert>
  );
}

function Title({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <AlertTitle className="mb-0 font-display text-heading font-bold text-[color:var(--aqt-fg)]">{children}</AlertTitle>
  );
}

/** Read straight from the broadcast: the picks the site knows say nothing about the caster's answer. */
function PlayersNotice({
  encounter,
  viewerId,
  otherwise
}: Readonly<{ encounter: Encounter; viewerId: Viewer; otherwise: string }>) {
  const t = useTranslations("pickBan.room.air");
  const now = useNow({ updateInterval: 5_000 }).getTime();
  const { data: cast } = useCastState(encounter.workspace_id);
  const told = cast ? casterCall(cast, encounter.id, now)?.told : undefined;
  // "Start without him" is news only until they have.
  const stale = told === "released" && encounter.games?.some((game) => game.state === "confirmed");
  return (
    <>
      <Title>{told && !stale ? t(told) : otherwise}</Title>
      {told === "waiting" ? <Invite encounter={encounter} viewerId={viewerId} /> : null}
    </>
  );
}

function Invite({ encounter, viewerId }: Readonly<{ encounter: Encounter; viewerId: Viewer }>) {
  const t = useTranslations("pickBan.room.air");
  const workspaceId = encounter.workspace_id;
  const { data, error } = useQuery({
    queryKey: castQueryKeys.invite(workspaceId, encounter.id, viewerId),
    queryFn: () => castService.getInvite(workspaceId!, encounter.id),
    enabled: workspaceId != null,
    refetchInterval: INVITE_POLL_MS,
    retry: false,
    meta: { suppressErrorToast: true }
  });
  // Refused after it was allowed (signed out, off the roster): what was read before is not theirs any more.
  const refused = error instanceof ApiError && error.status < 500;
  const tag = refused ? null : data?.invite_tag;
  if (!tag) return <AlertDescription>{t("watch")}</AlertDescription>;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <AlertDescription className="wrap-anywhere">
        {t.rich("invite", {
          tag,
          strong: (chunks) => <strong className="text-[color:var(--aqt-fg)] select-all">{chunks}</strong>
        })}
      </AlertDescription>
      <Button
        variant="outline"
        size="sm"
        className="pointer-coarse:min-h-11"
        onClick={() =>
          void navigator.clipboard
            .writeText(tag)
            .then(() => notify.success(t("copied")))
            .catch(() => notify.error(t("copyFailed")))
        }
      >
        <Copy aria-hidden />
        {t("copy")}
      </Button>
    </div>
  );
}
