"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { castSourceOf } from "@/hooks/cast/useCastData";
import { useCastState, type ReceivedCastState } from "@/hooks/cast/useCastState";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { usePermissions } from "@/hooks/usePermissions";
import { getCurrentPathForAuthRedirect } from "@/lib/auth/redirect";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import type { CastObs } from "@/types/cast.types";

import { CastButton, targetClass } from "./CastButton";
import { useCastObs } from "./hooks";
import { MatchPicker, NextMatchFold } from "./MatchPicker";
import { panelAccess } from "./model";
import { ObsSetup } from "./ObsSetup";
import { OnAirMatch } from "./OnAirMatch";
import { SceneControls } from "./SceneControls";
import { useCastMatches } from "./useCastMatches";

export interface CastCommunity {
  id: number;
  slug: string;
  name: string;
  iconUrl: string | null;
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
  const { obs, isError, refetch } = useCastObs(community.id);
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
      {setup ? (
        <ObsSetup community={community} state={state} onBack={() => setSetup(false)} />
      ) : state ? (
        <Controls state={state} obs={obs} />
      ) : isError ? (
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
  const t = useTranslations("cast.panel.onAir");
  const matches = useCastMatches(state.workspace_id, state.tournament_id);
  const onAir = state.encounter_id !== null;

  return (
    <div className="space-y-6">
      {onAir ? (
        <OnAirMatch
          state={state}
          finished={matches.finished.some((match) => match.id === state.encounter_id)}
        />
      ) : (
        <MatchPicker state={state} matches={matches} />
      )}
      <SceneControls state={state} pauseUntil={castSourceOf(state).pauseUntil} obs={obs} />
      {onAir ? (
        <>
          <NextMatchFold state={state} matches={matches} />
          <CastButton workspaceId={state.workspace_id} update={{ encounter_id: null }} className="w-full">
            {t("end")}
          </CastButton>
        </>
      ) : null}
    </div>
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
