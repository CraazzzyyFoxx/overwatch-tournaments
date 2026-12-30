"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";

import { Fact, FactGrid, SectionHead } from "@/components/match/EncounterAtoms";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { liveMapChance } from "@/disciplines/registry/live-log";
import { ApiError } from "@/lib/api/error";
import { useFormatter } from "@/lib/datetime/client";
import { duelSeats } from "@/lib/encounter/seats";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { clock, formatLength, formatPercent, formatSeconds } from "@/lib/format";
import { cn } from "@/lib/utils";
import streamService from "@/services/stream.service";
import type { Encounter } from "@/types/encounter.types";
import type { EncounterLiveState } from "@/types/stream.types";

import { showsLiveStreams } from "./encounter-streams";

const ROW = "border-t border-[color:var(--aqt-border)] px-4.5 py-3.25";
/** The lobby reports every five seconds while the log grows: half a minute without a word is not a quiet map. */
const SILENT_S = 30;
/** The server forgets a report after this long, and a page it no longer answers does too. */
const KEEP_S = 960;
const POLL_MS = 5_000;

/** `null` when the match is no longer this viewer's to see: it replaces the last answer, which a mere failure keeps. */
const readLive = (encounterId: number) =>
  streamService.getEncounterLive(encounterId).catch((error: unknown) => {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  });

/** Seconds since the last answer came, by this computer's clock alone: the server's may be minutes off. */
function useAge(answeredAt: number): number {
  const [tick, setTick] = useState({ answeredAt, age: 0 });
  useEffect(() => {
    const came = Date.now();
    const timer = setInterval(
      () => setTick({ answeredAt, age: Math.floor((Date.now() - came) / 1000) }),
      POLL_MS
    );
    return () => clearInterval(timer);
  }, [answeredAt]);
  return tick.answeredAt === answeredAt ? tick.age : 0;
}

/** To 5 %, and never certain: the map is still played. */
const rounded = (chance: number) => Math.min(95, Math.max(5, Math.round(chance * 20) * 5)) / 100;

/** The map in play as the game's log tells it, late enough to be of no use to the players. Absent while nobody tells. */
export default function EncounterLiveMatch({ encounter }: Readonly<{ encounter: Encounter }>) {
  const t = useTranslations("encounters.detail");
  const format = useFormatter();
  const router = useRouter();
  const shown = showsLiveStreams(encounter);
  const { data, dataUpdatedAt } = useQuery({
    queryKey: encounterQueryKeys.live(encounter.id),
    queryFn: () => readLive(encounter.id),
    enabled: shown,
    refetchInterval: ({ state }) => (state.data?.state ? POLL_MS : 30_000),
    // The next poll is the retry.
    retry: false,
    meta: { suppressErrorToast: true }
  });
  const [open, setOpen] = useState(true);
  const silence = (data?.silent_s ?? 0) + useAge(dataUpdatedAt);
  const state = shown && data && data.delay_s + silence < KEEP_S ? data.state : null;

  const finished = state?.finished;
  const before = useRef(finished);
  useEffect(() => {
    // The log is parsed by the time its end is shown: the page has the map's result to read.
    if (finished && before.current === false) router.refresh();
    before.current = finished;
  }, [finished, router]);

  const seats = duelSeats(encounter.teams);
  const [one, two] = seats.map((seat) => state?.sides.find((side) => side.team_id === seat?.team_id));
  if (!data || !state || !one || !two) return null;

  const names = { first: seats[0]?.name ?? "", second: seats[1]?.name ?? "" };
  // A lobby may write no kills at all: then there is nothing to say of them.
  const kills = one.kills + two.kills > 0;
  const chanceOf = liveMapChance(encounter.discipline);
  const chance = kills && !state.finished && chanceOf ? rounded(chanceOf(one.kills, two.kills)) : null;
  const place = [state.map, state.round > 0 ? t("live.round", { n: state.round }) : null].filter(Boolean).join(" · ");
  const news = state.finished ? t("live.finished") : silence >= SILENT_S ? t("live.silent") : null;
  const delay = data.delay_s % 60 ? formatLength(format, data.delay_s) : formatSeconds(format, data.delay_s);

  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <section aria-labelledby="encounter-map-heading">
        <SectionHead
          titleId="encounter-map-heading"
          title={
            <CollapsibleTrigger className="group/trigger flex items-center gap-2 rounded-md text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
              {t("live.title")}
              <ChevronDown aria-hidden className={triggerChevronClass} />
            </CollapsibleTrigger>
          }
          meta={open ? place : null}
        />
        <CollapsibleContent>
          <Card className="overflow-hidden">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-4 px-4.5 py-4">
              <Side name={names.first} ready={state.finished ? [] : one.ready} />
              <p className="font-display text-headline font-bold tabular-nums">
                <span className="sr-only">
                  {t("mapScoreAria", { ...names, firstScore: one.score, secondScore: two.score })}
                </span>
                <span aria-hidden>{`${one.score} – ${two.score}`}</span>
              </p>
              <Side name={names.second} ready={state.finished ? [] : two.ready} className="text-right" />
            </div>
            {kills ? (
              <FactGrid>
                <Fact label={t("live.kills")}>{`${one.kills} – ${two.kills}`}</Fact>
                {chance === null ? null : (
                  <Fact label={t("live.chance")}>
                    {`${formatPercent(format, chance)} – ${formatPercent(format, 1 - chance)}`}
                  </Fact>
                )}
              </FactGrid>
            ) : null}
            {state.feed.length > 0 ? <LastKills feed={state.feed} /> : null}
            <p className={cn(ROW, "text-caption text-pretty text-[color:var(--aqt-fg-muted)]")}>
              {/* The one thing told aloud: the score and the kills change too often. */}
              <span role="status">{news}</span> {t("live.delay", { delay: delay ?? "" })}
            </p>
          </Card>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}

function Side({ name, ready, className }: Readonly<{ name: string; ready: string[]; className?: string }>) {
  const t = useTranslations("encounters.detail.live");
  return (
    <div className={cn("min-w-0 wrap-anywhere", className)}>
      <p className="text-ui font-semibold">{name}</p>
      {ready.length > 0 ? (
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("ready", { players: ready.join(", ") })}</p>
      ) : null}
    </div>
  );
}

function LastKills({ feed }: Readonly<{ feed: EncounterLiveState["feed"] }>) {
  const t = useTranslations("encounters.detail.live");
  return (
    <div className={cn(ROW, "space-y-1.5")}>
      <Eyebrow>{t("feed")}</Eyebrow>
      <ul className="m-0 grid list-none grid-cols-1 gap-x-6 gap-y-1 p-0 text-caption md:grid-cols-2">
        {feed.toReversed().map((kill, index) => (
          // Two kills can share every field, and the whole list is replaced at once.
          <li key={index} className="flex min-w-0 gap-2">
            <span className="aqt-tnum shrink-0 text-[color:var(--aqt-fg-dim)]">{clock(kill.at)}</span>
            <span className="min-w-0 wrap-anywhere">
              {t.rich("killed", { player: kill.player, victim: kill.victim, b: (name) => <b>{name}</b> })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
