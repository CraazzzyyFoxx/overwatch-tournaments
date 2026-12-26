"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { tournamentStreamsQueryOptions } from "@/app/(site)/tournaments/[slug]/_queries/tournamentStreams";
import { SectionHead } from "@/components/match/EncounterAtoms";
import { StreamRow } from "@/components/stream/StreamRow";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { streamEntryKey } from "@/lib/social/stream-platform";
import type { Encounter } from "@/types/encounter.types";

import { liveStreamsOf, showsLiveStreams } from "./encounter-streams";

/** Who of the two teams streams the series now, each a link to the channel. Absent while nobody does. */
export default function EncounterLiveStreams({ encounter }: Readonly<{ encounter: Encounter }>) {
  const t = useTranslations("stream.page");
  const now = useMinuteClock();
  const shown = showsLiveStreams(encounter);
  // This page has no realtime subscription of the tournament: a poll at the streams poller's own pace stands in for it.
  const { data } = useQuery({
    ...tournamentStreamsQueryOptions(encounter.tournament_id),
    enabled: shown,
    refetchInterval: 60_000
  });
  const streams = shown ? liveStreamsOf(encounter, data) : [];
  if (streams.length === 0) return null;

  return (
    <section aria-labelledby="encounter-live-heading">
      <SectionHead titleId="encounter-live-heading" title={t("channels")} />
      <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 md:grid-cols-2">
        {streams.map((entry) => (
          <li key={streamEntryKey(entry)} className="min-w-0">
            <StreamRow entry={entry} isSelected={false} onSelect={null} now={now} />
          </li>
        ))}
      </ul>
    </section>
  );
}
