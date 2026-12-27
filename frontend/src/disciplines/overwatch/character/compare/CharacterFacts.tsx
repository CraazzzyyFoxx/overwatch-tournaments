"use client";

import { Fragment } from "react";
import { useTranslations } from "next-intl";

import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import type { CharacterCompareProps } from "@/disciplines/types";

import { useCharacterLeaderboard } from "./useCharacterLeaderboard";

const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** How many play the character, for how long together, and the games a player usually has on it. */
const CharacterFacts = (props: CharacterCompareProps) => {
  const t = useTranslations("users.heroesCompare.facts");
  const { rows, isLoading } = useCharacterLeaderboard(props);

  if (isLoading) return <Skeleton variant="text" className="w-72 max-w-full" />;
  if (rows.length === 0) return null;
  const facts = [
    t("players", { count: rows.length }),
    t("hours", { count: Math.round(rows.reduce((sum, row) => sum + row.playtime_seconds, 0) / 3600) }),
    t("median", { count: median(rows.map((row) => row.games_played)) })
  ];
  return facts.map((fact, i) => (
    <Fragment key={fact}>
      {i > 0 ? <span aria-hidden className="text-[color:var(--aqt-fg-dim)]"> · </span> : null}
      {fact}
    </Fragment>
  ));
};

export default CharacterFacts;
