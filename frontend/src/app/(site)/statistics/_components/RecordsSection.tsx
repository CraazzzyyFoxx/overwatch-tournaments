import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";

import { MapArt } from "@/components/match/MapArt";
import { OpenEmptyRow, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import { getFormatter } from "@/lib/datetime/server";
import type { StatRecord } from "@/types/statistics.types";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { RecordContext, RecordFigure, RecordHolder } from "./records";
import { readRecords } from "./statistics.reads";

const TITLE_ID = "stats-records-title";
const MAPS_TITLE_ID = "stats-map-records-title";
const SKELETON_ROWS = 4;
const SKELETON_CARDS = 6;
const CARDS_CLASS = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3";

/** The map a record was set on, when it has a picture: such a record is a card, any other a row. */
const pictureOf = (record: StatRecord) => record.map?.image_path ?? null;

function Shell({ children }: Readonly<{ children: ReactNode }>) {
  const t = useTranslations("statistics.records");
  return (
    <Section id="records" labelledBy={TITLE_ID} className="flex min-w-0 flex-col">
      <SectionHead title={t("title")} titleId={TITLE_ID} sub={t("sub")} />
      {children}
    </Section>
  );
}

/** The almanac's records, a row each. A record the server has no data for is simply not in the list. */
export async function RecordsSection({ discipline }: Readonly<{ discipline: string | null }>) {
  const [t, format, data] = await Promise.all([
    getTranslations("statistics.records"),
    getFormatter(),
    readRecords(discipline).catch(() => null)
  ]);

  if (data === null) {
    return (
      <Shell>
        <OpenLoadError what={t("what")} dashed />
      </Shell>
    );
  }
  const rows = data.records.filter((record) => !pictureOf(record));
  if (rows.length === 0) {
    // Every record is a card: the section below them says it all.
    return data.records.length > 0 ? null : (
      <Shell>
        <OpenEmptyRow>{t("empty")}</OpenEmptyRow>
      </Shell>
    );
  }

  return (
    <Shell>
      <Card asChild className="flex min-w-0 flex-1 flex-col divide-y divide-[color:var(--aqt-border)] overflow-hidden">
        <ul>
          {rows.map((record) => (
            <li
              key={record.code}
              className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_fit-content(45%)] items-center gap-x-4 px-4 py-3"
            >
              <div className="min-w-0">
                <Eyebrow as="h3">{t(`code.${record.code}`)}</Eyebrow>
                <RecordHolder
                  record={record}
                  className="mt-0.5 block truncate text-body font-semibold text-[color:var(--aqt-fg)]"
                />
                <RecordContext record={record} format={format} className="mt-0.5" />
              </div>
              <RecordFigure record={record} format={format} size="md" />
            </li>
          ))}
        </ul>
      </Card>
    </Shell>
  );
}

function MapRecordsShell({ children }: Readonly<{ children: ReactNode }>) {
  const t = useTranslations("statistics.records");
  return (
    <Section labelledBy={MAPS_TITLE_ID}>
      <SectionHead title={t("onMaps")} titleId={MAPS_TITLE_ID} sub={t("subGame")} />
      {children}
    </Section>
  );
}

/** One game's records from its match logs, each over the map it was set on. A failed read is `RecordsSection`'s to say. */
export async function MapRecordsSection({ discipline }: Readonly<{ discipline: string }>) {
  const [t, format, data] = await Promise.all([
    getTranslations("statistics.records"),
    getFormatter(),
    readRecords(discipline).catch(() => null)
  ]);
  const cards = (data?.records ?? []).flatMap((record) => {
    const picture = pictureOf(record);
    return picture ? [{ record, picture }] : [];
  });
  if (cards.length === 0) return null;

  return (
    <MapRecordsShell>
      <ul className={CARDS_CLASS}>
        {cards.map(({ record, picture }) => (
          <li
            key={record.code}
            className="relative isolate flex min-h-44 min-w-0 flex-col justify-end overflow-hidden rounded-xl border border-[color:var(--aqt-border)] p-4"
          >
            <MapArt src={picture} sizes="(min-width: 1024px) 30rem, (min-width: 640px) 50vw, 100vw" />
            <Eyebrow as="h3" tone="muted">
              {t(`code.${record.code}`)}
            </Eyebrow>
            <RecordFigure record={record} format={format} size="lg" />
            <RecordHolder
              record={record}
              className="mt-1 block truncate text-body font-semibold text-[color:var(--aqt-fg)]"
            />
            <RecordContext record={record} format={format} className="mt-0.5" />
          </li>
        ))}
      </ul>
    </MapRecordsShell>
  );
}

export function RecordsSkeleton() {
  return (
    <Shell>
      <Card aria-hidden className="flex flex-1 flex-col divide-y divide-[color:var(--aqt-border)]">
        {Array.from({ length: SKELETON_ROWS }, (_, row) => (
          <div key={row} className="flex min-h-24 flex-1 items-center justify-between gap-4 px-4 py-3">
            <div className="grid flex-1 gap-2">
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-full max-w-56" />
            </div>
            <Skeleton className="h-7 w-16" />
          </div>
        ))}
      </Card>
    </Shell>
  );
}

export function MapRecordsSkeleton() {
  return (
    <MapRecordsShell>
      <div aria-hidden className={CARDS_CLASS}>
        {Array.from({ length: SKELETON_CARDS }, (_, card) => (
          <Skeleton key={card} className="h-44 rounded-xl" />
        ))}
      </div>
    </MapRecordsShell>
  );
}
