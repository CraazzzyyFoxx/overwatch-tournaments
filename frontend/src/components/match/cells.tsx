import type * as React from "react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

/**
 * Small match/encounter presentational primitives shared across pages
 * (player profile, encounters, teams). A game's own placement/badge rules
 * live in its discipline module.
 */

export type ResTagKind = "w" | "l" | "d";

/** Results are their own meaning (DESIGN §2): win emerald, loss rose, draw amber. */
const RES_TAG_FILL: Record<ResTagKind, string> = {
  w: "bg-[color:var(--aqt-emerald)]",
  l: "bg-[color:var(--aqt-rose)]",
  d: "bg-[color:var(--aqt-amber)]"
};

/**
 * The result square: a form streak, a match row's result, a map pip. Its letter is the reader's language's and always
 * there (never colour alone); read aloud it is the word.
 */
export const ResTag = ({
  kind,
  className,
  ...props
}: { kind: ResTagKind } & Omit<React.HTMLAttributes<HTMLSpanElement>, "children">) => {
  const t = useTranslations("tournamentDetail.result");
  return (
    <span
      role="img"
      aria-label={t(`word.${kind}`)}
      className={cn(
        "inline-flex size-4.5 shrink-0 items-center justify-center rounded-sm font-display text-label leading-none font-extrabold text-[color:var(--aqt-bg)]",
        RES_TAG_FILL[kind],
        className
      )}
      {...props}
    >
      {t(`letter.${kind}`)}
    </span>
  );
};

export type ScoreKind = "win" | "loss" | "draw";

const SCORE_TEXT: Record<ScoreKind, string> = {
  win: "text-[color:var(--aqt-emerald)]",
  loss: "text-[color:var(--aqt-rose)]",
  draw: "text-[color:var(--aqt-amber)]"
};

/** A score in its result's colour; `kind` is null when whose score it is is unknown. */
export const ScoreCell = ({
  kind,
  value,
  className
}: {
  kind: ScoreKind | null;
  value: string;
  className?: string;
}) => <span className={cn("aqt-tnum text-ui font-bold", kind ? SCORE_TEXT[kind] : "text-[color:var(--aqt-fg-faint)]", className)}>{value}</span>;
