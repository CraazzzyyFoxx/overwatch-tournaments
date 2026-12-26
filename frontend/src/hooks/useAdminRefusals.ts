"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";

import { lendAdminRefusals, type RefusalDictionary } from "@/hooks/useErrorDescriber";

/**
 * The admin layout calls it once: while the admin is open, failures speak its dictionary (`adminErrors.<code>`). A
 * module of its own because `check-zone-boundaries` ships a namespace to every zone that can import its reader.
 */
export function useAdminRefusals() {
  const t = useTranslations("adminErrors") as unknown as RefusalDictionary;
  useEffect(() => {
    lendAdminRefusals(t);
    return () => lendAdminRefusals(null);
  }, [t]);
}
