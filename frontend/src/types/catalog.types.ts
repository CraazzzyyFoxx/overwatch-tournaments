import type { Narrow, Schema } from "@/types/api";
import type { CatalogKind } from "@/types/discipline.types";

export type { CatalogKind };

/**
 * One `catalog.entity` row of any discipline and kind: the single catalog wire for public reads, admin CRUD and
 * every relationship embedded in other payloads. `parent` is the same shape, one level deep (a map's mode).
 * `attrs` carries kind-specific display metadata (`class`, `color`, `in_competitive`, …) and never confers a role.
 */
export type CatalogEntityRead = Schema<"tournament.CatalogEntityRead">;

/** What a portrait or chip needs of an entity — also what a stand-in for a name the catalog does not know carries. */
export type CatalogEntityChip = Pick<CatalogEntityRead, "name" | "slug" | "image_path" | "attrs">;

/** An entity reference embedded where a list only draws it (a roster's signature characters): portrait and name. */
export type CatalogEntityRef = Schema<"stats.CatalogEntityRef">;

export type CatalogEntityWrite = Schema<"app.CatalogEntityCreate">;

/** What a catalog list can be narrowed by; every value ends up in the query key. */
export interface CatalogListFilters {
  page?: number;
  per_page?: number;
  sort?: "id" | "name" | "slug" | "parent_id" | "created_at" | "updated_at";
  order?: "asc" | "desc";
  search?: string;
  parent_id?: number;
  /** Rows whose `attrs` contain this object (`{ class: "tank" }`, `{ in_competitive: false }`). */
  attrs?: Record<string, unknown>;
  /** The public list defaults to active rows; `false` asks for the retired ones. */
  active?: boolean;
}

/**
 * One stage of a catalog sync: `source` (the module fetching its whole source), then each kind the game declares
 * in sync order (`mode`, `map`, `character`).
 */
export type CatalogSyncStage = Narrow<Schema<"stats.CatalogSyncStage">, { key: "source" | CatalogKind }>;

/**
 * The whole sync snapshot of one discipline: the `POST`/`GET /admin/catalog-sync/{discipline}` body and the data of
 * every `catalog_sync.progress` event, always replaced wholesale.
 */
export type CatalogSyncState = Narrow<Schema<"stats.CatalogSyncState">, { stages: CatalogSyncStage[] }>;
