"use client";

import { useQuery } from "@tanstack/react-query";

import { useAuthProfile } from "@/hooks/useAuthProfile";

import { fetchRecapCatalog } from "./RecapEntryClient";

export const recapEntryCatalogKey = (accountId: number | null | undefined) =>
  ["recap", "entry-catalog", accountId ?? "anonymous"] as const;

/**
 * The catalog every entry point reads: one request per page, shared by the
 * account menu card, the profile link and the community link. It waits for
 * the session read so the one request is the viewer's own, not an anonymous
 * one followed by a second. A failure is quiet: an entry point that cannot
 * learn what exists simply does not appear.
 */
export function useRecapCatalog({ enabled = true }: { enabled?: boolean } = {}) {
  const { status, user } = useAuthProfile();
  const settled = status === "authenticated" || status === "anonymous" || status === "error";
  return useQuery({
    queryKey: recapEntryCatalogKey(user?.id),
    queryFn: ({ signal }) => fetchRecapCatalog(signal),
    enabled: enabled && settled,
    staleTime: 5 * 60_000,
    retry: false,
    meta: { suppressErrorToast: true }
  });
}
