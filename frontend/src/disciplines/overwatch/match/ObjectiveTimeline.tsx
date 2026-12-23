import { useTranslations } from "next-intl";
import { Flag, Package, Timer } from "lucide-react";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { cn } from "@/lib/utils";
import type { TimelineObjective, TimelineSide } from "./timeline";
import { FAINT_TEXT, formatClock, MUTED_TEXT, Pair, SEAT_TEXT } from "./timelineAtoms";
import type { OwTeam } from "./view";

/** The timeline of a log the game wrote no kills into: captures, how far the payload went, and the rounds' scores. */
export default function ObjectiveTimeline({
  objectives,
  home,
  away
}: Readonly<{ objectives: readonly TimelineObjective[]; home: OwTeam; away: OwTeam }>) {
  const t = useTranslations("matches");
  const rounds = [...new Set(objectives.map((row) => row.round))].sort((a, b) => a - b);

  const labelOf = (row: TimelineObjective) => {
    if (row.kind === "round_end") return t("timeline.roundEnd");
    if (row.kind === "payload_progress") return t("timeline.payload", { percent: row.progress ?? 0 });
    if (row.objective === "destination") return t("timeline.destination");
    if (row.objective === "checkpoint") return t("timeline.checkpoint", { n: row.number ?? 1 });
    // Flashpoint's log never says who took a point, only that the next one opened.
    return row.team_id == null ? t("timeline.pointPlayed", { n: row.number ?? 1 }) : t("timeline.point");
  };
  /** The event's own two numbers in the order of the seats: they are written for the team it names first. */
  const pair = (row: TimelineObjective, own: number, other: number, unit: string, colored: boolean) => {
    const [first, second] = row.team_id === away.id ? [other, own] : [own, other];
    return (
      <span role="img" aria-label={`${home.name} ${first}${unit} : ${second}${unit} ${away.name}`}>
        <Pair
          home={`${first}${unit}`}
          away={`${second}${unit}`}
          sep=":"
          homeClass={colored ? SEAT_TEXT.home : undefined}
          awayClass={colored ? SEAT_TEXT.away : undefined}
        />
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <p className="text-caption text-[color:var(--aqt-fg-dim)]">{t("timeline.objectivesOnly")}</p>
      <div className="grid gap-x-8 gap-y-6 lg:grid-cols-2">
        {rounds.map((round) => {
          const rows = objectives.filter((row) => row.round === round);
          const end = rows.find((row) => row.kind === "round_end");
          return (
            <section key={round} aria-label={t("round", { round })} className="flex flex-col">
              <div className="mb-1 flex h-7 items-center gap-3 border-b border-[color:var(--aqt-border)] px-1.5">
                <Eyebrow>{t("round", { round })}</Eyebrow>
                {end?.score != null && end.opponent_score != null ? (
                  <span className="ms-auto text-caption font-semibold">
                    {pair(end, end.score, end.opponent_score, "", true)}
                  </span>
                ) : null}
              </div>
              {rows.map((row, index) => {
                const captured = row.kind !== "round_end";
                const side: TimelineSide | null =
                  row.team_id === home.id ? "home" : row.team_id === away.id ? "away" : null;
                const Icon = !captured ? Timer : row.objective === "point" ? Flag : Package;
                return (
                  <div key={index} className="flex h-[30px] items-center gap-2 px-1.5">
                    <span className={cn("aqt-tnum w-[38px] shrink-0 text-label", FAINT_TEXT)}>
                      {formatClock(row.time)}
                    </span>
                    <Icon
                      className={cn("size-4 shrink-0", captured && side ? SEAT_TEXT[side] : FAINT_TEXT)}
                      aria-hidden="true"
                    />
                    {captured && side ? (
                      <span className={cn("truncate text-caption font-semibold", SEAT_TEXT[side])}>
                        {side === "home" ? home.name : away.name}
                      </span>
                    ) : null}
                    <span className={cn("shrink-0 text-caption", MUTED_TEXT)}>{labelOf(row)}</span>
                    {row.progress != null && row.opponent_progress != null && row.progress + row.opponent_progress > 0 ? (
                      <span className={cn("ms-auto text-label", MUTED_TEXT)} title={t("timeline.control")}>
                        {pair(row, row.progress, row.opponent_progress, "%", false)}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}
