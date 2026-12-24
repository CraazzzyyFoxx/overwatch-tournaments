import { TrendingUp, TrendingDown, Trophy, UserRound } from "lucide-react";
import Image from "@/components/ui/image";
import type { PlayDay, PlayHighlight } from "@/types/user.types";
import { metrics, useDayFormat } from "./day-format";

function Highlight({ h, day, good }: { h: PlayHighlight; day: PlayDay; good: boolean }) {
  const { t, queue, number } = useDayFormat();
  const hero = h.character
    ? day.characters.find((c) => c.character === h.character && c.queue === h.queue)
    : undefined;
  const mode = h.queue ? queue(h.queue).toLocaleLowerCase() : null;
  const label = (key: string) => {
    const k = key as Parameters<typeof t>[0];
    return t.has(k) ? t(k) : key.replaceAll("_", " ");
  };
  let title: string;
  let detail = mode;
  const image = h.rank_to?.icon_url || (hero && hero.image_path);
  const Icon = h.kind === "record" ? Trophy : hero ? UserRound : good ? TrendingUp : TrendingDown;
  switch (h.kind as `${PlayHighlight["kind"]}`) {
    case "rank":
      title = t("rank", {
        role: label(h.role ?? ""),
        from: h.rank_from!.name,
        to: h.rank_to!.name
      });
      break;
    case "balance":
      title = queue(h.queue) + ": " + h.won + "–" + h.lost;
      detail = null;
      break;
    case "record":
      title = t(h.queue === "competitive" ? "seasonRecords" : "record");
      detail = [...Object.entries(h.records).map(([k, v]) => label(k) + ": " + number(v)), mode]
        .filter(Boolean)
        .join(", ");
      break;
    case "character":
      title = hero!.name + ": " + h.won + "–" + h.lost;
      break;
    case "rate": {
      const stat = metrics.find((key) => key === h.stat)!;
      const r = hero!.rates[stat];
      title = t(r.change! > 0 ? "more" : "less", {
        hero: hero!.name,
        stat: t(`rateNames.${stat}`),
        pct: Math.round(Math.abs(r.change!) * 100),
        amount: stat === "hero_damage_done" || stat === "healing_done" ? "much" : "many"
      });
      detail = [
        t("compared", { value: number(r.value, stat), usual: number(r.usual!, stat) }),
        mode
      ]
        .filter(Boolean)
        .join(", ");
      break;
    }
  }
  return (
    <li className="flex items-center gap-2.5 py-1.5 sm:py-2">
      {image ? (
        <Image
          alt=""
          src={image}
          width={32}
          height={32}
          className="size-8 shrink-0 rounded-sm object-contain"
        />
      ) : (
        <span className="grid size-8 shrink-0 place-items-center">
          <Icon
            aria-hidden
            className={
              good
                ? "size-5 text-[color:var(--aqt-emerald)]"
                : "size-5 text-[color:var(--aqt-rose)]"
            }
          />
        </span>
      )}
      <div>
        <p className="text-ui font-medium">{title}</p>
        {detail && <p className="text-caption text-muted-foreground">{detail}</p>}
      </div>
    </li>
  );
}

export default function DayHighlights({ day }: { day: PlayDay }) {
  const { t } = useDayFormat();
  if (!day.good.length && !day.bad.length) {
    if (day.ranked_hidden && !day.games) return null;
    if (day.games < 3) return <p>{t("tooFew")}</p>;
    return day.spread ? null : <p>{t("ordinary")}</p>;
  }
  return (
    <div className="grid gap-x-7 gap-y-3 md:grid-cols-2">
      {(["good", "bad"] as const).map(
        (side) =>
          day[side].length > 0 && (
            <section key={side}>
              <h3 className="mb-1 font-display text-heading font-semibold">{t(side)}</h3>
              <ul className="divide-y divide-border border-t border-border">
                {day[side].map((h, i) => (
                  <Highlight key={i} h={h} day={day} good={side === "good"} />
                ))}
              </ul>
            </section>
          )
      )}
    </div>
  );
}
