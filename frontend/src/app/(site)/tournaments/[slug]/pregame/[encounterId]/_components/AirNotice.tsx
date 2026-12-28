"use client";

import { useContext, useState, type ReactNode } from "react";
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
import { canPickLogDirectory, directoryErrorCode } from "@/lib/logs/browser-directory";
import { useLogAutoUploadStore } from "@/lib/logs/use-log-auto-upload";
import { useLogDirectory } from "@/lib/logs/use-log-directory";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import castMatchService from "@/services/cast-match.service";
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
export function AirNotice({
  encounter,
  captain,
  onConnectLogs
}: Readonly<{
  encounter: Encounter;
  captain: boolean;
  /** Opens the log dialog; absent for a viewer or a room without one. */
  onConnectLogs?: () => void;
}>) {
  const t = useTranslations("pickBan.room.air");
  const state = airStateOf(useContext(OnAirContext), encounter.id);
  const user = useAuthProfileStore((store) => store.user);
  const plays =
    captain ||
    encounter.teams.some((seat) =>
      seat.team?.players?.some((player) =>
        user?.linkedPlayers?.some((linked) => linked.playerId === player.user_id)
      )
    );
  if (user && plays) {
    return (
      <PlayersNotice
        encounter={encounter}
        viewerId={user.id}
        onConnectLogs={captain ? onConnectLogs : undefined}
      />
    );
  }
  return state === null ? null : <Notice encounter={encounter} title={t(state)} />;
}

function Notice({
  encounter,
  title,
  children
}: Readonly<{ encounter: Encounter; title: string; children?: ReactNode }>) {
  const t = useTranslations("pickBan.room.air");
  const community = useWorkspaceStore((state) =>
    state.workspaces.find((item) => item.id === encounter.workspace_id)
  );
  return (
    <Alert className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 bg-[color:var(--aqt-card)]">
      <div className="min-w-0 space-y-1">
        <AlertTitle className="mb-0 font-display text-heading font-bold text-[color:var(--aqt-fg)]">{title}</AlertTitle>
        {children}
      </div>
      {community ? <p>{t("community", { name: community.name })}</p> : null}
    </Alert>
  );
}

/** Reads the broadcast itself: what the page knows of it comes from a cache and says nothing about the caster's answer. */
function PlayersNotice({
  encounter,
  viewerId,
  onConnectLogs
}: Readonly<{ encounter: Encounter; viewerId: Viewer; onConnectLogs?: () => void }>) {
  const t = useTranslations("pickBan.room.air");
  const now = useNow({ updateInterval: 5_000 }).getTime();
  const known = useContext(OnAirContext);
  const { data: cast } = useCastState(encounter.workspace_id);
  const air = cast ? { encounterId: cast.encounter_id, nextEncounterId: cast.next_encounter_id } : known;
  const state = airStateOf(air, encounter.id);
  if (state === null) return null;
  const told = cast ? casterCall(cast, encounter.id, now)?.told : undefined;
  // "Start without him" is news only until they have.
  const stale = told === "released" && encounter.games?.some((game) => game.state === "confirmed");
  const hosts = cast?.caster_hosts;
  // The game writes the log on the computer that made the lobby, and that may be the caster's.
  const mayHost = cast && (!hosts || told === "released");
  return (
    <Notice
      encounter={encounter}
      title={t(told && !stale ? (hosts ? (`hosts.${told}` as const) : told) : state)}
    >
      {told === "waiting" && !hosts ? <Invite encounter={encounter} viewerId={viewerId} /> : null}
      {mayHost && onConnectLogs ? <ConnectLogs onConnect={onConnectLogs} /> : null}
    </Notice>
  );
}

/** Without the folder nobody reads the score from the game, and without the uploaded log the match has no results on air. */
function ConnectLogs({ onConnect }: Readonly<{ onConnect: () => void }>) {
  const t = useTranslations("pickBan.room.air");
  const logT = useTranslations("accountSettings.logDirectory");
  const { handle, isLoading, autoUpload, access, setAutoUpload } = useLogDirectory();
  // Only the tab that watches the folder has it, and only while the browser keeps the folder closed.
  const grant = useLogAutoUploadStore((store) => store.grant);
  const [failure, setFailure] = useState<unknown>(null);
  if (isLoading || !canPickLogDirectory()) return null;
  if (autoUpload) {
    return grant ? (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <AlertDescription>{t("logsAccess")}</AlertDescription>
        <Button variant="outline" size="sm" className="pointer-coarse:min-h-11" onClick={grant}>
          {t("grantLogs")}
        </Button>
      </div>
    ) : null;
  }

  const turnOn = async () => {
    setFailure(null);
    try {
      if (await access()) setAutoUpload(true);
    } catch (cause) {
      setFailure(cause);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <AlertDescription>{t(handle ? "logsOff" : "logs")}</AlertDescription>
      <Button
        variant="outline"
        size="sm"
        className="pointer-coarse:min-h-11"
        onClick={handle ? () => void turnOn() : onConnect}
      >
        {t(handle ? "turnOnLogs" : "connectLogs")}
      </Button>
      {failure ? (
        <p role="alert" className="w-full text-caption text-danger">
          {logT(`errors.${directoryErrorCode(failure)}`)}
        </p>
      ) : null}
    </div>
  );
}

function Invite({ encounter, viewerId }: Readonly<{ encounter: Encounter; viewerId: Viewer }>) {
  const t = useTranslations("pickBan.room.air");
  const workspaceId = encounter.workspace_id;
  const { data } = useQuery({
    queryKey: castQueryKeys.invite(workspaceId, encounter.id, viewerId),
    // A refusal is an answer: signed out or off the roster, he must not go on seeing what he read before.
    queryFn: () =>
      castMatchService.getInvite(workspaceId!, encounter.id).catch((error: unknown) => {
        if (error instanceof ApiError && error.status < 500) return { invite_tag: null };
        throw error;
      }),
    enabled: workspaceId != null,
    refetchInterval: INVITE_POLL_MS,
    retry: false,
    meta: { suppressErrorToast: true }
  });
  const tag = data?.invite_tag;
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
