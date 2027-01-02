import type { Schema } from "@/types/api";

export interface PaginatedResponse<T> {
  page: number;
  per_page: number;
  total: number;
  results: T[];
}

export type LookupItem = Schema<"tournament.LookupItem">;

export enum SortDirection {
  asc = "asc",
  desc = "desc"
}

interface PaginationParams {
  page: number | undefined;
  per_page: number | undefined;
  sort: string;
  order: SortDirection;
  entities: string[];
}

export interface SearchPaginationParams extends PaginationParams {
  query: string | null;
  fields: string[];
}
