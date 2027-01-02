import { cache } from "react";
import Link from "next/link";
import encounterService from "@/services/encounter.service";
import { isNotFoundError } from "@/lib/api/error";
import { cn } from "@/lib/utils";
import { Metadata } from "next";
import Image from "@/components/ui/image";
import MatchStatistics from "@/components/match/MatchStatistics";
import { MissingPage } from "@/components/site/MissingPage";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS } from "@/components/site/PageHero";
import { getFormatter } from "@/lib/datetime/server";
import { observedScore } from "@/lib/encounter/detail";
import { formatLength } from "@/lib/format";
import TeamName from "@/components/TeamName";
import { EntityWorkspace } from "@/components/workspace/EntityWorkspace";
import { RawLogStatus } from "@/components/match/MatchLogIndicator";
import { getTranslations } from "next-intl/server";
import { SITE_NAME, SITE_URL } from "@/config/site";
import { seatsBySlot } from "@/lib/encounter/seats";
import { groupDisplayName } from "@/lib/tournament/group";
import Loading from "./loading";

const CRUMB_LINK = "font-semibold text-[color:var(--aqt-fg)] transition-colors hover:text-[color:var(--aqt-teal)]";

/** One accent per participant, in seat order; a lobby cycles through them. Full literals so Tailwind sees them. */
const ACCENT_CLASSES = [
  "text-[color:var(--aqt-teal)]",
  "text-[color:var(--aqt-rose)]",
  "text-[color:var(--aqt-amber)]",
  "text-[color:var(--aqt-violet)]"
];

// One read for the metadata and the page: `null` for an unknown id, or a map hidden from this visitor.
const loadMatch = cache(async (id: string) => {
  if (!/^\d+$/.test(id)) return null;
  try {
    return await encounterService.getMatch(Number(id));
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
});

export async function generateMetadata(props: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const params = await props.params;
  const [match, t] = await Promise.all([loadMatch(params.id), getTranslations()]);
  if (!match) return {};

  const [home, away] = seatsBySlot(match.participants);
  const matchTitle = t("matches.meta.matchTitle", { home: home?.name ?? "—", away: away?.name ?? "—" });
  const matchDescription = t("matches.meta.matchDescription", {
    home: home?.name ?? "—",
    away: away?.name ?? "—",
    siteName: SITE_NAME
  });

  return {
    title: `${matchTitle} | ${SITE_NAME}`,
    description: matchDescription,
    openGraph: {
      title: `${matchTitle} | ${SITE_NAME}`,
      description: matchDescription,
      url: SITE_URL,
      type: "website",
      siteName: SITE_NAME,
      images: match.map?.image_path
        ? [{ url: match.map.image_path, width: 1200, height: 630 }]
        : undefined,
      locale: "en_US"
    }
  };
}

const EncounterPage = async (props: { params: Promise<{ id: string }> }) => {
  const params = await props.params;
  const [match, t, format] = await Promise.all([loadMatch(params.id), getTranslations(), getFormatter()]);
  if (!match) return <MissingPage skeleton={<Loading />} />;

  const length = formatLength(format, match.duration_s);
  const participants = seatsBySlot(match.participants);
  const mode = match.mode ?? match.map?.parent ?? null;
  const stageName = match.encounter?.stage_item?.name ?? match.encounter?.stage?.name;
  const stageLabel = stageName
    ? groupDisplayName(stageName, t("common.group"))
    : t("common.unassignedStage");

  return (
    <div className="flex flex-col gap-4">
      <EntityWorkspace workspaceId={match.encounter?.tournament?.workspace_id} discipline={match.encounter?.discipline} />
      <ObjectBackdrop src={match.map?.image_path} />
      <header data-over-art="" className="mb-2 grid gap-6 md:pt-3">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui text-[color:var(--aqt-fg-muted)]">
          {/* A mix's match has no tournament, and its series no page. */}
          {match.encounter?.tournament ? (
            <>
              <Link href={`/tournaments/${match.encounter.tournament_id}`} className={CRUMB_LINK}>
                {match.encounter.tournament.name}
              </Link>
              <span aria-hidden>·</span>
              <Link href={`/encounters/${match.encounter.id}`} className={CRUMB_LINK}>{stageLabel}</Link>
            </>
          ) : null}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-x-10 gap-y-6">
          <div className="flex min-w-0 items-center gap-4">
            {/* A map without a mode (every LoL map) or a mode without an image has no badge: never an empty src. */}
            {mode?.image_path ? (
              <Image src={mode.image_path} alt="" height={56} width={56} className="shrink-0" />
            ) : null}
            <div className="min-w-0">
              <h1 className={OBJECT_TITLE_CLASS}>{match.map?.name}</h1>
              <p className="aqt-tnum mt-2 flex flex-wrap items-center gap-x-2 text-ui text-[color:var(--aqt-fg-muted)]">
                {[mode?.name, length && `${t("matches.playtime")} ${length}`].filter(Boolean).join(" · ")}
              </p>
            </div>
          </div>
          <ol className="flex flex-wrap items-center gap-x-8 gap-y-3 rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:color-mix(in_srgb,var(--aqt-bg)_78%,transparent)] px-5 py-4 backdrop-blur-md">
            {participants.map((participant, index) => (
              <li key={participant.encounter_team_id} className="grid justify-items-start gap-1">
                <TeamName
                  team={{
                    name: participant.name,
                    image_url: match.encounter?.teams?.find((seat) => seat.id === participant.encounter_team_id)?.team?.image_url
                  }}
                  size="sm"
                  nameClassName="font-semibold"
                />
                <span
                  className={cn(
                    "font-display text-display font-extrabold leading-none tabular-nums",
                    ACCENT_CLASSES[index % ACCENT_CLASSES.length]
                  )}
                >
                  {observedScore(participant) ?? "—"}
                </span>
              </li>
            ))}
          </ol>
        </div>
        {match.log_name ? (
          <p className="flex flex-wrap items-center gap-x-1.5 text-caption text-[color:var(--aqt-fg-dim)]">
            <span title={t("matches.logName")}>{match.log_name}</span>
            <RawLogStatus raw_status={match.raw_status} raw_available={match.raw_available} variant="icon" />
          </p>
        ) : null}
      </header>
      <MatchStatistics match={match} />
    </div>
  );
};

export default EncounterPage;
