import type { ReactNode } from "react";
import type { PlayDay, PlaySession } from "@/types/user.types";
import DayHighlights from "./DayHighlights";
import DayHeroes from "./DayHeroes";
import { byQueue, Score, useDayFormat } from "./day-format";

function Figure({ label, value, detail }: { label: string; value: ReactNode; detail: string }) {
  return (
    <div>
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="font-display text-headline font-bold tabular-nums">{value}</dd>
      <dd className="text-caption text-muted-foreground">{detail}</dd>
    </div>
  );
}
function Visits({
  sessions,
  multipleAccounts
}: {
  sessions: PlaySession[];
  multipleAccounts: boolean;
}) {
  const { t, fmt, queue, duration } = useDayFormat();
  return (
    <section>
      <h3 className="mb-1 font-display text-heading font-semibold">{t("visits")}</h3>
      <ul className="divide-y divide-border border-y border-border">
        {sessions.map((s, i) => {
          const total = s.queues.reduce(
            (a, q) => ({ won: a.won + q.won, lost: a.lost + q.lost, tied: a.tied + q.tied }),
            { won: 0, lost: 0, tied: 0 }
          );
          return (
            <li
              key={i}
              className="grid grid-cols-[auto_auto_1fr_auto] items-baseline gap-x-3 py-1.5 text-caption sm:gap-x-4"
            >
              <time dateTime={s.ended_at}>
                {t("ended", {
                  time: fmt.dateTime(new Date(s.ended_at), { hour: "2-digit", minute: "2-digit" })
                })}
              </time>
              <span>
                <Score won={total.won} lost={total.lost} />
                {total.tied > 0 && ", " + t("draws", { n: total.tied })}
              </span>
              <span className="text-muted-foreground max-sm:col-span-full max-sm:row-start-2">
                {[
                  ...byQueue(s.queues).map(
                    (q) => queue(q.queue).toLocaleLowerCase() + " " + q.won + "–" + q.lost
                  ),
                  multipleAccounts && s.handle
                ]
                  .filter(Boolean)
                  .join(", ")}
              </span>
              <span className="col-start-4 row-start-1 text-right tabular-nums">
                {duration(s.seconds)}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
export default function DayDetails({
  day,
  multipleAccounts
}: {
  day: PlayDay;
  multipleAccounts: boolean;
}) {
  const { t, fmt, queue, duration } = useDayFormat();
  const since = day.sessions
    .filter((s) => s.spread && s.since)
    .map((s) => s.since!)
    .sort((a, b) => a.localeCompare(b))[0];
  const decided = day.won + day.lost;
  const queues = byQueue(day.queues);
  const rankOnly = day.ranked_hidden && !day.games;
  return (
    <article className="min-w-0 space-y-4 sm:space-y-6">
      <header>
        <h2 className="font-display text-title font-semibold first-letter:uppercase">
          {fmt.dateTime(new Date(day.day), {
            weekday: "long",
            day: "numeric",
            month: "long",
            timeZone: "UTC"
          })}
        </h2>
        {day.spread && (
          <p className="mt-1 text-[color:var(--aqt-amber)]">
            {since
              ? t("since", {
                  date: fmt.dateTime(new Date(since), { month: "long", day: "numeric" })
                })
              : t("spread")}
          </p>
        )}
        {rankOnly ? (
          <p className="mt-2 text-heading font-semibold sm:mt-4">{t("noVisible")}</p>
        ) : (
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 sm:mt-4 sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none">
            <Figure
              label={t("score")}
              value={<Score won={day.won} lost={day.lost} />}
              detail={[
                decided > 0 && t("rate", { rate: Math.round((day.won / decided) * 100) }),
                day.tied > 0 && t("draws", { n: day.tied })
              ]
                .filter(Boolean)
                .join(", ")}
            />
            {queues.length > 1 &&
              queues.map((q) => (
                <Figure
                  key={q.queue}
                  label={queue(q.queue)}
                  value={<Score won={q.won} lost={q.lost} />}
                  detail={[t("games", { n: q.games }), q.tied > 0 && t("draws", { n: q.tied })]
                    .filter(Boolean)
                    .join(", ")}
                />
              ))}
            <Figure
              label={t("time")}
              value={duration(day.seconds)}
              detail={[
                t("games", { n: day.games }),
                queues.length === 1 && queue(queues[0].queue).toLocaleLowerCase()
              ]
                .filter(Boolean)
                .join(", ")}
            />
          </dl>
        )}
      </header>
      {day.ranked_hidden && (
        <p className="text-muted-foreground">
          {day.ruleset ? t("hiddenRuleset", { ruleset: day.ruleset }) : t("hidden")}
        </p>
      )}
      <DayHighlights day={day} />
      {day.sessions.length > 1 && (
        <Visits sessions={day.sessions} multipleAccounts={multipleAccounts} />
      )}
      {day.characters.length > 0 && <DayHeroes key={day.day} heroes={day.characters} />}
    </article>
  );
}
