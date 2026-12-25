"use client";

import { useId, useState, type ComponentProps } from "react";
import { useNow, useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { useCastFacts } from "@/hooks/cast/useCastFacts";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { TITLE_LENGTH, type CastFact } from "@/lib/cast/facts";
import { cn } from "@/lib/utils";
import type { CastBanner, CastUpdate } from "@/types/cast.types";

import { targetClass } from "./CastButton";
import { useCastUpdate } from "./hooks";

const HEADING = "text-caption font-semibold text-[color:var(--aqt-fg-muted)]";
const HINT = "text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere";
const ON_SCREEN = "bg-[color:color-mix(in_srgb,var(--aqt-teal)_10%,transparent)]";

/** What to say about the match, and what to put on the screen for a few seconds: a fact or the caster's own words. */
export function Facts({ state }: Readonly<{ state: ReceivedCastState }>) {
  const t = useTranslations("cast.panel.facts");
  const facts = useCastFacts(state);
  const banner = useBannerOnScreen(state);
  const [text, setText] = useState("");
  const headingId = useId();
  const workspaceId = state.workspace_id;

  const own = text.trim();
  const shows = (title: string, detail: string | null) =>
    banner !== null && banner.kills === null && banner.title === title && banner.detail === detail;
  const ownShown = own !== "" && shows(own, null);
  const shownName =
    banner && (banner.kills === null ? banner.title : t("streak", { name: banner.title, count: banner.kills }));
  // A kill streak from the log, or words that are not in the field any more.
  const other = banner !== null && !ownShown && !facts?.some((fact) => shows(fact.title, fact.detail));

  return (
    <section aria-label={t("title")} className="space-y-4">
      <p role="status" className="sr-only">
        {shownName ? t("onScreen", { title: shownName }) : ""}
      </p>
      {facts === null ? <Skeleton className="h-44 w-full" /> : null}
      {facts?.length ? (
        <div className="space-y-2">
          <h2 id={headingId} className={HEADING}>
            {t("title")}
          </h2>
          <ul
            aria-labelledby={headingId}
            className="divide-y divide-[color:var(--aqt-border)] overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]"
          >
            {facts.map((fact) => {
              const shown = shows(fact.title, fact.detail);
              return (
                <li key={fact.id} className={cn("flex items-center gap-3 px-3 py-2.5", shown && ON_SCREEN)}>
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-semibold wrap-anywhere">{fact.title}</p>
                    {fact.detail ? <p className={HINT}>{fact.detail}</p> : null}
                  </div>
                  <BannerButton
                    workspaceId={workspaceId}
                    title={fact.title}
                    // Only a team on air has a colour on the screen.
                    banner={shown ? null : bannerOf(fact, state.encounter_id !== null)}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <OwnText workspaceId={workspaceId} text={text} onChange={setText} shown={ownShown} />
      {other && shownName ? (
        <div className={cn("flex items-center gap-3 rounded-xl px-3 py-2.5", ON_SCREEN)}>
          <p className="min-w-0 flex-1 text-body wrap-anywhere">{t("onScreen", { title: shownName })}</p>
          <BannerButton workspaceId={workspaceId} title={shownName} banner={null} />
        </div>
      ) : null}
    </section>
  );
}

/** The plate while it is on the screen. `until` is the server's time, and this computer's clock may be minutes off. */
function useBannerOnScreen({ banner, receivedAt, server_time }: ReceivedCastState): CastBanner | null {
  const now = useNow({ updateInterval: 1000 }).getTime();
  return banner && Date.parse(banner.until) + receivedAt - Date.parse(server_time) > now ? banner : null;
}

const bannerOf = (fact: CastFact, onAir: boolean) => ({
  title: fact.title,
  detail: fact.detail,
  team_id: onAir ? fact.teamId : null,
  character_id: fact.heroId
});

/** Puts a plate on the screen, or takes it off with `null`: one button, so the focus stays where the caster pressed. */
function BannerButton({
  workspaceId,
  title,
  banner
}: Readonly<{ workspaceId: number; title: string; banner: NonNullable<CastUpdate["banner"]> | null }>) {
  const t = useTranslations("cast.panel.facts");
  const { mutate, isPending } = useCastUpdate(workspaceId);
  return (
    <PlateButton
      shown={banner === null}
      pending={isPending}
      aria-label={t(banner === null ? "removeFor" : "airFor", { title })}
      onClick={() => {
        if (!isPending) mutate({ banner });
      }}
    />
  );
}

/** Busy, but never disabled: a disabled button loses the focus. */
function PlateButton({
  shown,
  pending,
  ...props
}: Readonly<{ shown: boolean; pending: boolean } & Omit<ComponentProps<typeof Button>, "variant" | "loading">>) {
  const t = useTranslations("cast.panel.facts");
  return (
    <Button
      variant={shown ? "accent" : "outline"}
      aria-busy={pending || undefined}
      className={cn(targetClass, "aria-busy:opacity-50")}
      {...props}
    >
      {t(shown ? "remove" : "air")}
    </Button>
  );
}

function OwnText({
  workspaceId,
  text,
  onChange,
  shown
}: Readonly<{ workspaceId: number; text: string; onChange: (text: string) => void; shown: boolean }>) {
  const t = useTranslations("cast.panel.facts");
  const { mutate, isPending } = useCastUpdate(workspaceId);
  const id = useId();
  const title = text.trim();
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (title && !isPending) mutate({ banner: { title } });
      }}
    >
      <label htmlFor={id} className={cn(HEADING, "block")}>
        {t("own")}
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={text}
          maxLength={TITLE_LENGTH}
          placeholder={t("ownExample")}
          autoComplete="off"
          className="min-h-10 min-w-0 flex-1 pointer-coarse:min-h-11"
          onChange={(event) => onChange(event.target.value)}
        />
        <PlateButton
          // Enter in the field always sends; only a press takes the text off.
          type={shown ? "button" : "submit"}
          shown={shown}
          pending={isPending}
          disabled={!title}
          onClick={() => {
            if (shown && !isPending) mutate({ banner: null });
          }}
        />
      </div>
    </form>
  );
}
