import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { ImageOff } from "lucide-react";

import { MapArt } from "@/components/match/MapArt";
import { OpenEmptyRow, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import Image from "@/components/ui/image";
import type { Formatter } from "@/lib/datetime";
import { getFormatter } from "@/lib/datetime/server";
import { clock } from "@/lib/format";
import { isTenantHost } from "@/lib/site/tenant-host";
import statisticsService from "@/services/statistics.service";
import type { MapStatsResponse } from "@/types/statistics.types";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";

import { MoreRows } from "./MoreRows";

type ModeStats = MapStatsResponse["modes"][number];

const TITLE_ID = "stats-maps-title";
const GRID_CLASS = "grid grid-cols-1 gap-3 lg:grid-cols-2 lg:items-start";
const SKELETON_MODES = 2;
/** The rows under a mode's most played map; the rest are folded. */
const SHOWN = 4;

const PERCENT = { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;

function Shell({ children }: Readonly<{ children: ReactNode }>) {
  const t = useTranslations("statistics.maps");
  return (
    <Section labelledBy={TITLE_ID}>
      <SectionHead title={t("title")} titleId={TITLE_ID} sub={t("sub")} />
      {children}
    </Section>
  );
}

/** Which maps one game's finished series were played on, a card per mode under its most played map. */
export async function MapsSection({ discipline }: Readonly<{ discipline: string }>) {
  const skipWorkspace = !(await isTenantHost());
  const [t, format, data] = await Promise.all([
    getTranslations("statistics.maps"),
    getFormatter(),
    statisticsService.getMaps(discipline, { skipWorkspace }).catch(() => null)
  ]);

  if (data === null) {
    return (
      <Shell>
        <OpenLoadError what={t("what")} dashed />
      </Shell>
    );
  }
  if (data.total_games === 0) {
    return (
      <Shell>
        <OpenEmptyRow>{t("empty")}</OpenEmptyRow>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className={GRID_CLASS}>
        {data.modes.map((stats) => (
          <ModeCard key={stats.mode?.id ?? "none"} stats={stats} format={format} />
        ))}
      </div>
    </Shell>
  );
}

function ModeCard({ stats: { mode, games, maps }, format }: Readonly<{ stats: ModeStats; format: Formatter }>) {
  const t = useTranslations("statistics.maps");
  const [top, ...rest] = maps;
  return (
    <Card className="min-w-0 overflow-hidden">
      <div className="relative isolate flex min-h-32 flex-col justify-end gap-0.5 overflow-hidden px-3.5 py-3">
        {top.map.image_path ? <MapArt src={top.map.image_path} sizes="(min-width: 1024px) 45rem, 100vw" /> : null}
        <h3 className="flex items-center gap-2 text-caption font-medium text-[color:var(--aqt-fg-muted)]">
          {mode?.image_path ? <Image src={mode.image_path} alt="" width={16} height={16} aria-hidden /> : null}
          {mode?.name ?? t("noMode")} · {t("games", { count: games })}
        </h3>
        <p className="font-display text-title font-bold text-[color:var(--aqt-fg)]">{top.map.name}</p>
        <p className="aqt-tnum text-caption text-[color:var(--aqt-fg-muted)]">
          {[
            t("games", { count: top.games }),
            format.number(top.share, PERCENT),
            top.avg_duration_s === null ? null : t("average", { duration: clock(top.avg_duration_s) })
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {rest.length > 0 ? <MapRows maps={rest.slice(0, SHOWN)} format={format} /> : null}
      {rest.length > SHOWN ? (
        <MoreRows count={rest.length - SHOWN}>
          <MapRows maps={rest.slice(SHOWN)} format={format} />
        </MoreRows>
      ) : null}
    </Card>
  );
}

function MapRows({ maps, format }: Readonly<{ maps: ModeStats["maps"]; format: Formatter }>) {
  const t = useTranslations("statistics.maps");
  return (
    <Table className="border-t border-[color:var(--aqt-overlay-border)]">
      <TableHeader className="sr-only">
        <TableRow>
          <TableHead scope="col">{t("col.map")}</TableHead>
          <TableHead scope="col">{t("col.games")}</TableHead>
          <TableHead scope="col">{t("col.share")}</TableHead>
          <TableHead scope="col">{t("col.avgDuration")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {maps.map((row) => (
          <TableRow key={row.map.id} className="border-[color:var(--aqt-overlay-border)]">
            <TableCell className="w-full max-w-0 py-1.5 pl-3.5 pr-3">
              <span className="flex min-w-0 items-center gap-3">
                <span className="relative hidden aspect-video w-14 shrink-0 overflow-hidden rounded border border-[color:var(--aqt-border)] sm:block">
                  {row.map.image_path ? (
                    <Image src={row.map.image_path} alt="" fill sizes="56px" className="object-cover" />
                  ) : (
                    <span className="grid h-full place-items-center text-[color:var(--aqt-fg-faint)]">
                      <ImageOff aria-hidden width={12} height={12} />
                    </span>
                  )}
                </span>
                <span className="truncate font-semibold text-[color:var(--aqt-fg)]" title={row.map.name}>
                  {row.map.name}
                </span>
              </span>
            </TableCell>
            <TableCell className="aqt-tnum py-1.5 pl-0 pr-3 text-right">{format.number(row.games)}</TableCell>
            <TableCell className="aqt-tnum min-w-18 whitespace-nowrap py-1.5 pl-0 pr-3 text-right">
              {format.number(row.share, PERCENT)}
            </TableCell>
            <TableCell className="aqt-tnum min-w-16 py-1.5 pl-0 pr-3.5 text-right text-[color:var(--aqt-fg-muted)]">
              {row.avg_duration_s === null ? "—" : clock(row.avg_duration_s)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function MapsSkeleton() {
  return (
    <Shell>
      <div aria-hidden className={GRID_CLASS}>
        {Array.from({ length: SKELETON_MODES }, (_, mode) => (
          <Card key={mode} className="overflow-hidden">
            <Skeleton className="h-32 w-full rounded-none" />
            <div className="grid gap-2.5 px-3.5 py-3">
              {Array.from({ length: SHOWN }, (_, row) => (
                <Skeleton key={row} className="h-8 w-full" />
              ))}
            </div>
          </Card>
        ))}
      </div>
    </Shell>
  );
}
