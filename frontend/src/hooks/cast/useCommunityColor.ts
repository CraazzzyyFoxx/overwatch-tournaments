"use client";

import { useQuery } from "@tanstack/react-query";

import { settled } from "@/hooks/cast/reads";
import { logoColor } from "@/lib/cast/logo-color";
import { castQueryKeys } from "@/lib/cast/query-keys";

/** The colour a community's broadcast wears: the brand's own, else the logo's. `settled` once it will not change. */
export function useCommunityColor(
  brand: string | null,
  logoUrl: string | null
): { color: string | null; settled: boolean } {
  const query = useQuery({
    queryKey: castQueryKeys.logoColor(logoUrl),
    queryFn: ({ signal }) => logoColor(logoUrl!, signal),
    enabled: brand === null && logoUrl !== null,
    staleTime: Infinity,
    meta: { suppressErrorToast: true }
  });
  return { color: brand ?? query.data ?? null, settled: !query.isEnabled || settled(query) };
}
