import { useTranslations } from "next-intl";
import { useFormatter } from "@/lib/datetime/client";
import type { PlayQueue } from "@/types/user.types";

export const metrics = ["eliminations", "deaths", "hero_damage_done", "healing_done"] as const;
export type Metric = (typeof metrics)[number];

/** The queues without their seasons: a day a season changes on holds two competitive ones. */
export function byQueue(queues: PlayQueue[]): PlayQueue[] {
  const merged = new Map<string | null, PlayQueue>();
  for (const queue of queues) {
    const sum = merged.get(queue.queue);
    merged.set(
      queue.queue,
      sum
        ? {
            ...sum,
            won: sum.won + queue.won,
            lost: sum.lost + queue.lost,
            tied: sum.tied + queue.tied,
            games: sum.games + queue.games,
            seconds: sum.seconds + queue.seconds
          }
        : queue
    );
  }
  return [...merged.values()];
}

export function useDayFormat() {
  const t = useTranslations("users.sessions");
  const fmt = useFormatter();
  const queue = (key: string | null) =>
    t(key === "competitive" || key === "quickplay" ? key : "unknownQueue");
  const number = (value: number, stat?: string) =>
    fmt.number(value, {
      maximumFractionDigits: stat === "hero_damage_done" || stat === "healing_done" ? 0 : 1
    });
  const duration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    if (!mins && seconds) return t("underMinute");
    return [
      mins >= 60 && t("hour", { n: Math.floor(mins / 60) }),
      (mins % 60 !== 0 || !mins) && t("minute", { n: mins % 60 })
    ]
      .filter(Boolean)
      .join(" ");
  };
  return { t, fmt, queue, number, duration };
}

export function Score({ won, lost }: { won: number; lost: number }) {
  return (
    <span className="whitespace-nowrap tabular-nums">
      <span className="text-[color:var(--aqt-emerald)]">{won}</span>
      <span className="text-muted-foreground">–</span>
      <span className="text-[color:var(--aqt-rose)]">{lost}</span>
    </span>
  );
}
