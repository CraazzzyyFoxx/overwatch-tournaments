"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { BackLink } from "@/components/site/BackLink";

export const STYLES_HREF = "/admin/settings/cast";

/** The editor's window when there is no editor in it: without the admin around it, the way back is here. */
export function EditorDetour({ children }: Readonly<{ children: ReactNode }>) {
  const t = useTranslations("cast.editor");
  return (
    <div className="flex h-dvh flex-col items-start gap-4 overflow-y-auto p-4 *:shrink-0 [&>:not(a)]:w-full">
      <BackLink href={STYLES_HREF}>{t("back")}</BackLink>
      {children}
    </div>
  );
}
