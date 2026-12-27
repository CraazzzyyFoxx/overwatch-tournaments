import { cache } from "react";

import { isTenantHost } from "@/lib/site/tenant-host";
import statisticsService from "@/services/statistics.service";

import { PER_PAGE } from "./statistics.model";

// Two sections stand on each of these; `cache` makes them one read per request.

/** A page of a season's ranking. The podium and the table's first page are the same one. */
export const readSeason = cache(async (discipline: string | null, year: number | null, query: string, page: number) =>
  statisticsService.getSeason(
    discipline,
    { year, query, page, perPage: PER_PAGE },
    { skipWorkspace: !(await isTenantHost()) }
  )
);

export const readRecords = cache(async (discipline: string | null) =>
  statisticsService.getRecords(discipline, { skipWorkspace: !(await isTenantHost()) })
);
