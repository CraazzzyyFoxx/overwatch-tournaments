import { useEffect, useRef } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { useTranslations } from "next-intl";
import { useFormatter } from "@/lib/datetime/client";
import type { PlayDaysResponse } from "@/types/user.types";
import styles from "./sessions.module.css";

export default function DayStrip({
  data,
  chosen,
  choose
}: {
  data: PlayDaysResponse;
  chosen: string | null;
  choose: (day: string) => void;
}) {
  const t = useTranslations("users.sessions");
  const fmt = useFormatter();
  const strip = useRef<HTMLDivElement>(null);
  const paging = useRef(false);
  const pageTo = (day: string) => {
    paging.current = true;
    choose(day);
  };
  useEffect(() => {
    const row = strip.current;
    const selected = row?.querySelector<HTMLElement>('[aria-pressed="true"]')?.parentElement;
    if (selected && paging.current) {
      selected.querySelector("button")?.focus({ preventScroll: true });
      paging.current = false;
    }
    if (row && selected && row.scrollWidth > row.clientWidth) {
      row.scrollLeft = selected.offsetLeft - (row.clientWidth - selected.clientWidth) / 2;
    }
  }, [chosen, data.date_from]);
  const marks = new Map(data.days.map((mark) => [mark.day, mark]));
  const max = Math.max(1, ...data.days.flatMap(({ won, lost }) => [won, lost]));
  const days = [];
  const end = new Date(data.date_to);
  for (const date = new Date(data.date_from); date <= end; date.setUTCDate(date.getUTCDate() + 1)) {
    const day = date.toISOString().slice(0, 10);
    const mark = marks.get(day);
    const label = fmt.dateTime(date, { day: "numeric", month: "short", timeZone: "UTC" });
    const stamp = days.length % 7 === 0;
    const rankOnly = mark?.ranked_hidden && !mark.won && !mark.lost && !mark.tied;
    days.push(
      <div key={day} className={styles.column}>
        {mark ? (
          <Button
            variant="ghost"
            aria-pressed={chosen === day}
            className={styles.mark}
            aria-label={[
              rankOnly
                ? t("rankMark", { date: label })
                : t("mark", { date: label, won: mark.won, lost: mark.lost, tied: mark.tied }),
              mark.spread && t("spreadMark")
            ]
              .filter(Boolean)
              .join(". ")}
            data-spread={mark.spread || undefined}
            onClick={() => choose(day)}
          >
            <span aria-hidden className={styles.bars}>
              <span
                className={styles.win}
                style={{ height: Math.max(mark.won ? 2 : 0, (mark.won / max) * 30) }}
              />
              <span
                className={styles.loss}
                style={{ height: Math.max(mark.lost ? 2 : 0, (mark.lost / max) * 30) }}
              />
              {rankOnly ? (
                <span className={styles.rankMark} />
              ) : (
                !mark.won && !mark.lost && <span className={styles.flat} />
              )}
            </span>
          </Button>
        ) : (
          <span aria-hidden className={styles.gap} />
        )}
        {stamp && (
          <span aria-hidden className={styles.stamp}>
            {label}
          </span>
        )}
      </div>
    );
  }
  return (
    <section aria-label={t("calendar")} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-heading font-semibold">{t("calendar")}</h2>
        <div className="flex gap-2">
          {data.earlier && (
            <Button variant="outline" size="sm" onClick={() => pageTo(data.earlier!)}>
              <ArrowLeft aria-hidden />
              {t("earlier")}
            </Button>
          )}
          {data.later && (
            <Button variant="outline" size="sm" onClick={() => pageTo(data.later!)}>
              {t("later")}
              <ArrowRight aria-hidden />
            </Button>
          )}
        </div>
      </div>
      <div ref={strip} className={styles.strip}>
        {days}
      </div>
      <p className="text-caption text-muted-foreground">
        ↑ {t("wins")} · ↓ {t("losses")}
        {data.days.some((d) => d.spread) && <> · ▨ {t("spreadMark")}</>}
        {data.days.some((d) => d.ranked_hidden && !(d.won + d.lost + d.tied)) && (
          <> · ◆ {t("rankLegend")}</>
        )}
      </p>
    </section>
  );
}
