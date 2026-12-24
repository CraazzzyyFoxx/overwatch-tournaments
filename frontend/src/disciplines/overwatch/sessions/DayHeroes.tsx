import { useState } from "react";
import { ChevronDown, UserRound } from "lucide-react";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider
} from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableCell,
  TableRow
} from "@craazzzyyfoxx/admin-kit/ui/table";
import Image from "@/components/ui/image";
import type { PlayCharacter, PlayRate } from "@/types/user.types";
import { metrics, Score, useDayFormat, type Metric } from "./day-format";
import styles from "./sessions.module.css";

function Rate({ rate, stat }: { rate: PlayRate; stat: Metric }) {
  const { t, number } = useDayFormat();
  const [open, setOpen] = useState(false);
  const value = number(rate.value, stat);
  if (rate.usual === null) return value;
  const change = rate.change ?? 0;
  const tone =
    Math.abs(change) <= 0.2
      ? "text-foreground"
      : change > 0 !== (stat === "deaths")
        ? "text-[color:var(--aqt-emerald)]"
        : "text-[color:var(--aqt-rose)]";
  const comparison = [
    t("usual", { value: number(rate.usual, stat) }),
    change !== 0 && t(change > 0 ? "above" : "below", { pct: Math.round(Math.abs(change) * 100) })
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <Button
          variant="link"
          size="inline"
          className={"underline decoration-dotted underline-offset-4 tabular-nums " + tone}
          onClick={(e) => {
            e.preventDefault();
            setOpen(true);
          }}
        >
          {value}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{comparison}</TooltipContent>
    </Tooltip>
  );
}

export default function DayHeroes({ heroes }: { heroes: PlayCharacter[] }) {
  const { t, queue, duration } = useDayFormat();
  const [expanded, setExpanded] = useState(false);
  const long = heroes.filter((c) => c.seconds >= 600);
  // With nobody played for ten minutes there is no table to keep short.
  const short = long.length ? heroes.filter((c) => c.seconds < 600) : [];
  const show = expanded || !long.length ? heroes : long;
  return (
    <section>
      <h3 className="font-display text-heading font-semibold">{t("heroes")}</h3>
      <p className="my-1 text-caption text-muted-foreground">{t("heroHint")}</p>
      <TooltipProvider>
        <Table className={styles.heroTable}>
          <TableHeader className="max-lg:sr-only">
            <TableRow>
              {(["hero", "queue", "result", "duration", ...metrics] as const).map((k, i) => (
                <TableHead key={k} className={i > 1 ? "text-right" : undefined}>
                  {t(k)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {show.map((c) => (
              <TableRow key={c.character + ":" + c.queue}>
                <TableCell className={styles.heroName}>
                  <div className="flex items-center gap-2">
                    {c.image_path ? (
                      <Image
                        width={28}
                        height={28}
                        src={c.image_path}
                        alt=""
                        className="size-7 shrink-0 rounded-sm object-contain"
                      />
                    ) : (
                      <UserRound className="size-7" aria-hidden />
                    )}
                    <div>
                      <span className="font-medium">{c.name}</span>
                      <span className="block text-caption text-muted-foreground lg:hidden">
                        {queue(c.queue)} · {duration(c.seconds)}
                      </span>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="text-muted-foreground max-lg:hidden">
                  {queue(c.queue)}
                </TableCell>
                <TableCell className={styles.heroScore}>
                  <Score won={c.won} lost={c.lost} />
                </TableCell>
                <TableCell className="text-right tabular-nums max-lg:hidden">
                  {duration(c.seconds)}
                </TableCell>
                {metrics.map((k) => (
                  <TableCell key={k} className="text-right tabular-nums">
                    <span aria-hidden className="mr-1 text-caption text-muted-foreground lg:hidden">
                      {t(`short.${k}`)}
                    </span>
                    {c.seconds >= 600 && c.rates[k] ? <Rate rate={c.rates[k]} stat={k} /> : "—"}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TooltipProvider>
      {short.length > 0 && (
        <Button
          variant="link"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? t("fewerHeroes")
            : t("moreHeroes", {
                n: short.length,
                time: duration(short.reduce((s, c) => s + c.seconds, 0))
              })}
          <ChevronDown aria-hidden />
        </Button>
      )}
    </section>
  );
}
