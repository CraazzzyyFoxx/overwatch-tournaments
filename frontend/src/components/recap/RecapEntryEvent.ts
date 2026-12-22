"use client";

import Cookies from "js-cookie";
import { useEffect, useState } from "react";

import type { RecapSeason } from "@/types/recap.types";
import { useRecapCatalog } from "./RecapEntryCatalog";
import { useCampaignNow } from "./RecapEntryMenuCard";
import { menuSeason } from "./RecapEntryModel";

/** The last recap year this browser closed the floating card of, or opened. */
export const RECAP_SEEN_COOKIE = "owt-recap-seen";

function rememberRecapSeen(year: number): void {
  Cookies.set(RECAP_SEEN_COOKIE, String(year), { sameSite: "lax", expires: 365 });
}

/**
 * The story the floating stack announces: the account menu's own, once it is
 * open to everyone (an admin's preview stays in the menu), until this browser
 * closes the card or opens the recap.
 */
export function useRecapEvent(
  enabled: boolean,
  pathname: string
): { season: RecapSeason | null; close: () => void } {
  const { data } = useRecapCatalog({ enabled });
  const now = useCampaignNow(data);
  const [closed, setClosed] = useState<number | null>(null);
  const candidate = enabled ? menuSeason(data, now) : null;
  const year = candidate && candidate.phase !== "preview" ? candidate.year : null;
  const onRecap = pathname.startsWith("/recap");
  // Opening the recap is reading the card.
  useEffect(() => {
    if (year !== null && onRecap) rememberRecapSeen(year);
  }, [year, onRecap]);

  const season =
    year !== null && !onRecap && closed !== year && Cookies.get(RECAP_SEEN_COOKIE) !== String(year)
      ? candidate
      : null;
  const close = () => {
    if (!season) return;
    setClosed(season.year);
    rememberRecapSeen(season.year);
  };
  return { season, close };
}
