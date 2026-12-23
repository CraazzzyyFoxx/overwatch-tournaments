"use client";

import Link from "next/link";
import { Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";

import { owtButton } from "@/components/site/owt-button";

import { useRecapCatalog } from "./RecapEntryCatalog";
import { communityEntry } from "./RecapEntryModel";

/**
 * A community's own year in review, on its page. Public (the community recap
 * is shareable), so it shows to anonymous visitors too; it appears only once
 * the catalog lists a recap that covers this workspace.
 */
export function RecapEntryCommunityLink({ workspaceId }: Readonly<{ workspaceId: number }>) {
  const t = useTranslations("recapEntry.community");
  const { data } = useRecapCatalog();
  const entry = communityEntry(data, workspaceId);
  if (!entry) return null;

  return (
    <Link
      href={entry.href}
      prefetch={false}
      data-variant="outline"
      className={owtButton({ variant: "outline", size: "md" })}
    >
      <Sparkles aria-hidden />
      {t("cta", { year: entry.season.year })}
    </Link>
  );
}
