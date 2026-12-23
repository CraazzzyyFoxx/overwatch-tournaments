"use client";

import { useTranslations } from "next-intl";

import { PickBanItemThumb } from "@/components/pick-ban/PickBanItemThumb";
import type { SlotProps } from "@/disciplines/types";
import { playedCharacters } from "./view";

/** The heroes one player played on a map, as portraits named in their titles; nothing when they played none. */
export default function MatchCharacters({ match, userId }: Readonly<SlotProps["matchCharacters"]>) {
  const t = useTranslations("pickBan.room.playerHeroes");
  const heroes = playedCharacters(match, userId);

  if (heroes.length === 0) return null;
  return (
    <ul aria-label={t("title")} className="flex gap-1">
      {heroes.map((hero) => (
        <li key={hero.id}>
          <PickBanItemThumb kind="hero" item={hero} name={hero.name} size={24} />
        </li>
      ))}
    </ul>
  );
}
