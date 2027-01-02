"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";

import { formatSubRoleLabel } from "@/lib/player";

/**
 * Names a sub-role slug for display: the localized `common.subRoles.<slug>` message when the bundle has one, else the
 * slug itself, spelled out -- a workspace's own sub-role (`flex`) reads as its organizers wrote it.
 */
export function useSubRoleLabel(): (slug: string | null | undefined) => string | null {
  const t = useTranslations("common.subRoles");
  return useCallback(
    (slug) => (slug && t.has(slug as never) ? t(slug as never) : formatSubRoleLabel(slug)),
    [t]
  );
}
