"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { castSourceOf, useCastData, type CastNeed } from "@/hooks/cast/useCastData";
import { useCastState, type ReceivedCastState } from "@/hooks/cast/useCastState";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useLocalStorageState } from "@/hooks/useLocalStorageState";
import { usePermissions } from "@/hooks/usePermissions";
import { getCurrentPathForAuthRedirect } from "@/lib/auth/redirect";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import type { CastObs, CastUpdate } from "@/types/cast.types";

import { AirPressContext, isFocusLost, targetClass } from "./CastButton";
import { Casters } from "./Casters";
import { Facts } from "./Facts";
import { useAirEncounter, useCastCrew, useCastObs, useHasDraft } from "./hooks";
import { LiveLog } from "./LiveLog";
import { findMatch, MatchPicker, NextMatchFold } from "./MatchPicker";
import { isOver, panelAccess, shownScene, tellsScene } from "./model";
import { ObsSetup } from "./ObsSetup";
import { EndMatch, MatchTeams, OnAirMatch } from "./OnAirMatch";
import { SceneControls } from "./SceneControls";
import { endedGame, nextStep, offerMatch } from "./steps";
import { useCastMatches } from "./useCastMatches";

const NEEDS: readonly CastNeed[] = ["series"];

export interface CastCommunity {
  id: number;
  slug: string;
  name: string;
  iconUrl: string | null;
  /** Its brand colour; `null` without one. */
  color: string | null;
}

/** The caster's panel: a dock in OBS, a browser tab or a phone. */
export function CastPanel({ community }: Readonly<{ community: CastCommunity }>) {
  const t = useTranslations("cast.panel.access");
  const { status, refetch } = useAuthProfile();
  const { canAccessPermission } = usePermissions();
  const openAuthModal = useAuthModalStore((store) => store.open);
  const access = panelAccess(status, canAccessPermission("cast.control", community.id));

  return (
    <main className="mx-auto w-full max-w-120 px-4 py-4">
      {access === "open" ? (
        <Broadcast community={community} />
      ) : (
        <>
          <PanelHeader community={community} />
          {access === "loading" ? <PanelSkeleton /> : null}
          {access === "signIn" ? (
            <Notice title={t("signIn")} text={t("signInHint")}>
              <Button
                className={targetClass}
                onClick={() => openAuthModal(getCurrentPathForAuthRedirect(window.location))}
              >
                {t("signInAction")}
              </Button>
            </Notice>
          ) : null}
          {access === "forbidden" ? (
            <Notice title={t("forbidden")} text={t("forbiddenHint", { name: community.name })} />
          ) : null}
          {access === "failed" ? <LoadFailed onRetry={refetch} /> : null}
        </>
      )}
    </main>
  );
}

function Broadcast({ community }: Readonly<{ community: CastCommunity }>) {
  const t = useTranslations("cast.panel");
  const { data: state } = useCastState(community.id);
  const { obs, isPending, isError, refetch } = useCastObs(community.id);
  const [setup, setSetup] = useState(false);

  return (
    <>
      <PanelHeader
        community={community}
        status={state ? t(obs ? "obsOn" : "obsOff") : undefined}
        action={
          setup ? null : (
            <Button
              variant="outline"
              size="sm"
              className="pointer-coarse:min-h-11"
              onClick={() => setSetup(true)}
            >
              {t("setup.title")}
            </Button>
          )
        }
      />
      {setup ? <ObsSetup community={community} state={state} obs={obs} onBack={() => setSetup(false)} /> : null}
      {state && !isPending ? (
        // Which matches were on air comes with OBS: an offer made before it could be one of them.
        // Only hidden under the setup: the log of the map in play is being followed here.
        <div hidden={setup}>
          <Controls state={state} obs={obs} />
        </div>
      ) : setup ? null : isError ? (
        <LoadFailed onRetry={refetch} />
      ) : (
        <PanelSkeleton />
      )}
    </>
  );
}

function Controls({
  state,
  obs
}: Readonly<{ state: ReceivedCastState; obs: CastObs | null }>) {
  const { workspace_id: workspaceId, tournament_id: tournamentId, encounter_id: onAirId, next_encounter_id: nextId } = state;
  const matches = useCastMatches(workspaceId, tournamentId, onAirId ?? nextId);
  const { aired } = useCastCrew(workspaceId);
  const hasDraft = useHasDraft(tournamentId);
  const offer = onAirId === null ? offerMatch(matches, nextId, aired) : null;
  const source = castSourceOf(state);
  const shownId = onAirId ?? offer?.match.id ?? null;
  const encounter = useAirEncounter(onAirId);
  const { data } = useCastData({ ...source, encounterId: shownId, upNext: onAirId === null }, NEEDS);
  // The last snapshot stays while the next match loads: its buttons would score the wrong one.
  const match = data?.match && data.match.encounterId === shownId ? data.match : null;
  const brand = data?.workspace.color ?? null;
  const onAir = onAirId === null ? null : match;

  // The map whose results viewers have seen. Forgotten when its mark is taken back or proves wrong: they are news again.
  const ended = onAir && endedGame(onAir);
  const endedKey = ended ? `${onAirId}:${ended.position}:${ended.winner}` : null;
  const [shownKey, setShownKey] = useState<string | null>(null);
  const onScreen = tellsScene(obs) && shownScene(obs, state) === "result";
  const nextShownKey = onAir === null ? shownKey : onScreen || shownKey === endedKey ? endedKey : null;
  if (nextShownKey !== shownKey) setShownKey(nextShownKey);

  const step = nextStep({
    state,
    obs,
    match: onAir,
    encounter,
    resultsShown: nextShownKey !== null,
    stage: findMatch(matches, onAirId)?.stage,
    offer,
    open: matches.open
  });
  // Kept here and not beside the button: with a storage that refuses, the choice still outlives one match.
  const [autopilotOn, turnAutopilot] = useLocalStorageState(`owt-cast-autopilot:${workspaceId}`, false);
  const autopilot = { on: autopilotOn, turn: turnAutopilot };

  const root = useRef<HTMLDivElement>(null);
  const airPress = useRef<CastUpdate | null>(null);
  useEffect(() => {
    if (onAirId !== null) return;
    // No step has taken the focus over: the last match of the tournament is over, and only the list is left.
    if (airPress.current && isFocusLost()) root.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    airPress.current = null;
  }, [onAirId]);

  return (
    <AirPressContext value={airPress}>
      <div ref={root} className="space-y-6">
        {onAirId === null ? (
          <MatchPicker state={state} matches={matches} offer={offer} step={step} autopilot={autopilot}>
            {match ? <MatchTeams state={state} match={match} brand={brand} /> : null}
          </MatchPicker>
        ) : (
          <>
            <OnAirMatch
              key={onAirId}
              state={state}
              match={onAir}
              brand={brand}
              finished={matches.finished.some((finished) => finished.id === onAirId)}
              step={step}
              autopilot={autopilot}
            />
            <LiveLog state={state} encounterId={onAirId} discipline={encounter?.discipline} />
          </>
        )}
        <SceneControls
          state={state}
          pauseUntil={source.pauseUntil}
          startsAt={matches.startsAt}
          obs={obs}
          hasDraft={hasDraft}
        />
        <Casters state={state} />
        {/* The server shows no plate without a tournament: the caster's words would go nowhere. */}
        {tournamentId === null ? null : <Facts state={state} />}
        {onAirId === null ? null : (
          <>
            <NextMatchFold state={state} matches={matches} />
            {onAir && isOver(onAir) ? null : (
              <EndMatch workspaceId={workspaceId} encounterId={onAirId} className="w-full" />
            )}
          </>
        )}
      </div>
    </AirPressContext>
  );
}

function PanelHeader({
  community,
  status,
  action
}: Readonly<{ community: CastCommunity; status?: string; action?: ReactNode }>) {
  const t = useTranslations("cast.panel");
  return (
    <header className="mb-5 flex items-center gap-3">
      <Avatar className="size-9 rounded-lg">
        <AvatarImage src={community.iconUrl ?? undefined} alt="" />
        <AvatarFallback className="rounded-lg">{community.name.slice(0, 1)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <h1 className="font-display text-heading font-bold wrap-anywhere">
          {t("title", { name: community.name })}
        </h1>
        <p role="status" className="text-caption text-[color:var(--aqt-fg-muted)]">
          {status}
        </p>
      </div>
      {action}
    </header>
  );
}

function Notice({ title, text, children }: Readonly<{ title: string; text: string; children?: ReactNode }>) {
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-ui font-semibold wrap-anywhere">{title}</h2>
        <p className="text-body text-[color:var(--aqt-fg-muted)] wrap-anywhere">{text}</p>
      </div>
      {children}
    </section>
  );
}

function LoadFailed({ onRetry }: Readonly<{ onRetry: () => Promise<unknown> }>) {
  const t = useTranslations("cast.panel");
  const [pending, startRetry] = useTransition();
  return (
    <div role="alert">
      <Notice title={t("access.failed")} text={t("access.failedHint")}>
        <Button
          variant="outline"
          className={targetClass}
          loading={pending}
          onClick={() =>
            startRetry(async () => {
              await onRetry();
            })
          }
        >
          {t("retry")}
        </Button>
      </Notice>
    </div>
  );
}

function PanelSkeleton() {
  return (
    <div aria-hidden className="space-y-6">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-44 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}
