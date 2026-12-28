"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { isNotFoundError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { themeDocument } from "@/lib/cast/template";
import { readAfresh } from "@/lib/realtime/read-afresh";
import castService from "@/services/cast.service";
import type { CastState, CastStyle, CastThemeKey } from "@/types/cast.types";

export type CastSceneStyle = Pick<CastStyle, "document" | "assets">;

const TEMPLATE: CastSceneStyle = { document: themeDocument(null), assets: [] };
/** The looks that are here with the page: nothing to read for them. */
const THEMES = {
  sunset: { document: themeDocument("sunset"), assets: [] },
  poster: { document: themeDocument("poster"), assets: [] },
  arena: { document: themeDocument("arena"), assets: [] }
} satisfies Record<CastThemeKey, CastSceneStyle>;

const retryDelay = (attempt: number) => Math.min(1000 * 2 ** attempt, 15_000);

/** No event tells about the style of a tournament that is not on air. */
const PINNED_REFRESH_MS = 5 * 60_000;

/**
 * The style on air, or the one `tournamentId` renders; while another one is on
 * its way, the one before it. `null` until the first one is there, and for a
 * tournament that is hidden or of another community, also when it is hidden
 * after it was shown.
 */
export function useCastStyle(
  { workspace_id, theme, style_id, style_revision }: CastState,
  tournamentId: number | null = null
): CastSceneStyle | null {
  const queryClient = useQueryClient();
  const pinned = useQuery({
    queryKey: castQueryKeys.pinnedStyle(workspace_id, tournamentId),
    queryFn: async (): Promise<CastSceneStyle | null> => {
      try {
        return (await castService.getCurrentStyle(workspace_id, tournamentId!)) ?? TEMPLATE;
      } catch (error) {
        // An answer, not a failure: as an error it would leave the style from before it in the cache, and on the screen.
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },
    enabled: tournamentId !== null,
    refetchInterval: PINNED_REFRESH_MS,
    retry: true,
    retryDelay,
    meta: { suppressErrorToast: true }
  });
  const onAir = useQuery({
    queryKey: castQueryKeys.currentStyle(workspace_id, style_id, style_revision),
    queryFn: async () => {
      const style = await castService.getCurrentStyle(workspace_id);
      // The server answers with whatever is current by now. Kept under this key, another style would come back with it.
      if (style?.id !== style_id || style?.revision !== style_revision) {
        void readAfresh(queryClient, castQueryKeys.state(workspace_id));
        throw new Error(`Style ${style_id} is no longer the one on air`);
      }
      return style;
    },
    enabled: tournamentId === null && style_id !== null,
    staleTime: Infinity,
    // There is nobody in OBS to reload the page: asked again until it answers.
    retry: true,
    retryDelay,
    meta: { suppressErrorToast: true }
  });
  const fresh = style_id !== null ? onAir.data : theme === null ? TEMPLATE : THEMES[theme];
  const [last, setLast] = useState<CastSceneStyle | null>(fresh ?? null);
  if (fresh && fresh !== last) setLast(fresh);
  return tournamentId === null ? (fresh ?? last) : (pinned.data ?? null);
}
