"use client";

import Link from "next/link";
import { Snowflake } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { useTranslations } from "next-intl";

import { PopoverClose } from "@craazzzyyfoxx/admin-kit/ui/popover";

import Image from "@/components/ui/image";
import type { RecapCatalog } from "@/types/recap.types";
import { useRecapCatalog } from "./RecapEntryCatalog";
import { menuSeason, nextCampaignChange, personalHref } from "./RecapEntryModel";
import styles from "./RecapEntryMenuCard.module.css";

// A timer past ~24.8 days overflows and fires at once; a longer wait just re-arms.
const MAX_TIMER_MS = 2 ** 31 - 1;

// Left edge, size, fall time and phase of each flake; resting height for reduced motion.
const FLAKES = [
  ["8%", "3px", "5.5s", "-1s", "62%"],
  ["19%", "2px", "7s", "-4s", "20%"],
  ["31%", "3px", "6s", "-2.5s", "78%"],
  ["44%", "2px", "8s", "-6s", "35%"],
  ["56%", "3px", "5s", "-3.5s", "12%"],
  ["67%", "2px", "6.5s", "-0.5s", "70%"],
  ["78%", "3px", "7.5s", "-5s", "28%"],
  ["90%", "2px", "5.8s", "-2s", "55%"]
] as const;

/** The clock of an open menu: it ticks at each instant the card's visibility changes, not every second. */
export function useCampaignNow(catalog: RecapCatalog | undefined): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const next = nextCampaignChange(catalog, now);
    if (next === null) return;
    const id = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(next - Date.now(), 0), MAX_TIMER_MS)
    );
    return () => clearTimeout(id);
  }, [catalog, now]);
  return now;
}

export function RecapPortrait({ src }: Readonly<{ src?: string | null }>) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={styles.portrait} aria-hidden>
      {src && !failed ? (
        <Image src={src} alt="" width={52} height={52} onError={() => setFailed(true)} />
      ) : (
        <Snowflake className="size-6" />
      )}
    </span>
  );
}

/** Light snow over the card; its parent is the positioned, clipped box. */
export function RecapSnow() {
  return (
    <span className={styles.snow} aria-hidden>
      {FLAKES.map(([x, s, d, w, y]) => (
        <i
          key={x}
          className={styles.flake}
          style={{ "--x": x, "--s": s, "--d": d, "--w": w, "--y": y } as CSSProperties}
        />
      ))}
    </span>
  );
}

/**
 * The account menu's entry to the viewer's own yearly recap. It shows only
 * while the campaign runs (see `menuSeason`) and retires itself at the end
 * instant even if the menu stays open. The favorite hero is the viewer's own,
 * sent by the server for this season alone; nothing else of the story shows.
 */
export function RecapEntryMenuCard() {
  const t = useTranslations("recapEntry.menu");
  const { data } = useRecapCatalog();
  const now = useCampaignNow(data);
  const season = menuSeason(data, now);
  if (!season) return null;

  return (
    <PopoverClose asChild>
      <Link href={personalHref(season.year)} prefetch={false} className={styles.card}>
        <RecapSnow />
        <span className={styles.text}>
          <span className={styles.title}>
            {t("title", { year: season.year })}
            {season.phase === "preview" ? (
              <span className={styles.preview}>{t("preview")}</span>
            ) : null}
          </span>
          <span className={styles.subtitle}>{t("subtitle")}</span>
        </span>
        <RecapPortrait key={season.heroImage ?? ""} src={season.heroImage} />
      </Link>
    </PopoverClose>
  );
}
