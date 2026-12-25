"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNow, useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";

import { Switch } from "@/components/ui/switch";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { casterCall } from "@/lib/cast/lobby";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { clock } from "@/lib/format";
import { cn } from "@/lib/utils";
import encounterService from "@/services/encounter.service";

import { CastButton, targetClass } from "./CastButton";
import { CopyRow } from "./CopyRow";
import { useCastCrew, useCastUpdate } from "./hooks";

const HINT = "text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere";
/** The server's own limit. */
const TAG_LENGTH = 64;

interface LobbyCallProps {
  state: ReceivedCastState;
  encounterId: number;
  /** A map of the match is over: whether the caster came is old news, unless its teams still wait for him. */
  started?: boolean;
  className?: string;
}

/**
 * The teams of a picked match do not start until the caster answers them: he is
 * in the lobby, or they go without him. Either they make it and invite him, or
 * he makes it himself and invites them (`caster_hosts`).
 */
export function LobbyCall({ state, encounterId, started = false, className }: Readonly<LobbyCallProps>) {
  const t = useTranslations("cast.panel.lobby");
  const now = useNow({ updateInterval: 1000 }).getTime();
  const call = casterCall(state, encounterId, now);
  if (call === null || (started && call.told !== "waiting")) return null;

  const hosts = state.caster_hosts;
  const answer = (told: "joined" | "released" | null) => ({ lobby: { encounter_id: encounterId, state: told } });

  if (call.told !== "waiting") {
    // The time ran out and nobody pressed anything: there is no answer to take back, but he may still come.
    return (
      <div className={cn("space-y-3", className)}>
        <div className="flex items-center justify-between gap-3">
          <p role="status" className={HINT}>
            {t(hosts ? `hosts.${call.told}` : call.told)}
          </p>
          <CastButton workspaceId={state.workspace_id} update={answer(call.answered ? null : "joined")}>
            {t(call.answered ? "undo" : hosts ? "hosts.join" : "join")}
          </CastButton>
        </div>
        <HostSwitch state={state} />
        {hosts && call.told === "joined" ? <Invitees state={state} encounterId={encounterId} /> : null}
      </div>
    );
  }
  const title = t(hosts ? "hosts.title" : "title");
  return (
    <section
      aria-label={title}
      className={cn(
        "space-y-3 rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] p-3",
        className
      )}
    >
      <div>
        <p className="text-ui font-semibold">{title}</p>
        {call.left === null ? null : <p className={HINT}>{t("left", { time: clock(call.left / 1000) })}</p>}
      </div>
      <HostSwitch state={state} />
      <div className="grid grid-cols-2 gap-2">
        <CastButton workspaceId={state.workspace_id} update={answer("joined")} variant="default">
          {t(hosts ? "hosts.join" : "join")}
        </CastButton>
        <CastButton workspaceId={state.workspace_id} update={answer("released")}>
          {t("release")}
        </CastButton>
      </div>
      {hosts ? (
        <Invitees state={state} encounterId={encounterId} />
      ) : (
        <InviteTag workspaceId={state.workspace_id} />
      )}
    </section>
  );
}

function HostSwitch({ state }: Readonly<{ state: ReceivedCastState }>) {
  const t = useTranslations("cast.panel.lobby.hosts");
  const { mutate, isPending, variables } = useCastUpdate(state.workspace_id);
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="flex min-h-10 flex-1 cursor-pointer items-center text-body pointer-coarse:min-h-11">
        {t("switch")}
      </label>
      <Switch
        id={id}
        checked={(isPending ? variables.caster_hosts : undefined) ?? state.caster_hosts}
        onCheckedChange={(caster_hosts) => mutate({ caster_hosts })}
      />
    </div>
  );
}

/** Whom the caster invites to the lobby he makes. */
function Invitees({ state, encounterId }: Readonly<{ state: ReceivedCastState; encounterId: number }>) {
  const t = useTranslations("cast.panel.lobby.hosts");
  const { players } = useCastCrew(state.workspace_id);
  const { data: encounter } = useQuery({
    queryKey: encounterQueryKeys.detail(encounterId),
    queryFn: () => encounterService.getEncounter(encounterId),
    meta: { suppressErrorToast: true }
  });
  // The server lists the players of the match on air first, and of the next one only without it.
  if (state.encounter_id !== null && state.encounter_id !== encounterId) {
    return <p className={HINT}>{t("later")}</p>;
  }
  if (!encounter) return null;
  const teams = [...new Set(players.map((player) => player.team_id))].map((teamId) => ({
    id: teamId,
    seat: encounter.teams.find((seat) => seat.team_id === teamId),
    players: players.filter((player) => player.team_id === teamId)
  }));
  return teams.map(({ id, seat, players: roster }) =>
    // A team of another match: the list read for this one is still on its way.
    !seat ? null : (
      <section key={id} aria-label={seat.name} className="space-y-2">
        <h3 className="text-ui font-semibold wrap-anywhere">{seat.name}</h3>
        <ul className="space-y-2">
          {roster.map(({ name, battletag }) => (
            <li key={name}>
              {battletag === null ? (
                <>
                  <p className="text-caption font-medium wrap-anywhere">{name}</p>
                  <p className="text-caption text-warning">{t("noTag")}</p>
                </>
              ) : (
                <CopyRow label={name} value={battletag} what={battletag} />
              )}
            </li>
          ))}
        </ul>
      </section>
    )
  );
}

/** Whom the teams invite. The server fills in the caster's own BattleTag; an observer's may be typed instead. */
function InviteTag({ workspaceId }: Readonly<{ workspaceId: number }>) {
  const t = useTranslations("cast.panel.lobby");
  const { invite_tag: tag } = useCastCrew(workspaceId);
  const { mutate, isPending } = useCastUpdate(workspaceId);
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const [edited, setEdited] = useState(false);
  const close = () => {
    setEdited(true);
    setDraft(null);
  };

  if (draft === null) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className={HINT}>{tag ? t("invited", { tag }) : t("noTag")}</p>
        <Button
          // The field it replaces had the focus.
          autoFocus={edited}
          variant="outline"
          size="sm"
          className="pointer-coarse:min-h-11"
          aria-label={t(tag ? "changeTag" : "addTag")}
          onClick={() => setDraft(tag ?? "")}
        >
          {t(tag ? "change" : "add")}
        </Button>
      </div>
    );
  }
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        mutate({ invite_tag: draft.trim() || null }, { onSuccess: close });
      }}
    >
      <label htmlFor={id} className="text-caption font-medium">
        {t("tagLabel")}
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          autoFocus
          value={draft}
          maxLength={TAG_LENGTH}
          placeholder="Name#1234"
          autoComplete="off"
          spellCheck={false}
          className="min-h-10 min-w-0 flex-1 pointer-coarse:min-h-11"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        />
        <Button type="submit" className={targetClass} loading={isPending}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}
