import { ApiError, isNotFoundError } from "@/lib/api/error";
import { apiFetch } from "@/lib/api/fetch";
import type { RecapCatalog, RecapCommunityStory, RecapStory } from "@/types/recap.types";

/**
 * What a recap request came to. The four refusals are different screens, so they are different outcomes instead of
 * one thrown error: `login` (no session), `forbidden` (session, no right), `absent` (nothing to show).
 */
export type Outcome<T> =
  { status: "ready"; data: T } | { status: "login" | "forbidden" | "absent" | "error" };

async function load<T>(
  path: string,
  query: Record<string, string | undefined>,
  signal: AbortSignal,
  valid: (data: unknown) => data is T
): Promise<Outcome<T>> {
  try {
    // The recap domain is global and never cached in `apiFetch` itself: no workspace or cache options here.
    const response = await apiFetch(path, { query, signal });
    const data: unknown = await response.json();
    return valid(data) ? { status: "ready", data } : { status: "error" };
  } catch (error) {
    // The caller drops anything that finished after its own cancellation.
    if (signal.aborted) throw error;
    if (error instanceof ApiError) {
      if (error.status === 401) return { status: "login" };
      if (error.status === 403) return { status: "forbidden" };
      if (isNotFoundError(error)) return { status: "absent" };
    }
    return { status: "error" };
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const isCatalog = (data: unknown): data is RecapCatalog =>
  isObject(data) && Array.isArray(data.years);
export const isStory = (data: unknown): data is RecapStory =>
  isObject(data) && isObject(data.player);
export const isCommunityStory = (data: unknown): data is RecapCommunityStory =>
  isObject(data) && isObject(data.community);

export const fetchCatalog = (signal: AbortSignal) => load("/api/v1/recap", {}, signal, isCatalog);

/** `playerId` is the superuser preview only; the server ignores it from everyone else, and so does the caller. */
export const fetchStory = (
  year: number,
  scope: string,
  playerId: string | null,
  signal: AbortSignal
) =>
  load(`/api/v1/recap/${year}/story`, { scope, player_id: playerId ?? undefined }, signal, isStory);

export const fetchCommunity = (year: number, scope: string, signal: AbortSignal) =>
  load(`/api/v1/recap/${year}/community`, { scope }, signal, isCommunityStory);
