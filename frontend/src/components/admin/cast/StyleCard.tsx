"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import type { CastData } from "@/hooks/cast/useCastData";
import { castQueryKeys } from "@/lib/cast/query-keys";
import castService from "@/services/cast.service";
import type { CastStyleSummary } from "@/types/cast.types";
import { SceneThumbnail } from "./SceneThumbnail";

export function StyleCard({
  workspaceId,
  style,
  data,
  onRename,
  onCopy,
  onDelete
}: Readonly<{
  workspaceId: number;
  style: CastStyleSummary;
  data: CastData | null;
  onRename: () => void;
  onCopy: () => void;
  onDelete: () => void;
}>) {
  const t = useTranslations("cast.styles");
  // The list carries no documents; a picture that failed to load is only a picture.
  const full = useQuery({
    queryKey: castQueryKeys.style(workspaceId, style.id),
    queryFn: () => castService.getStyle(workspaceId, style.id),
    meta: { suppressErrorToast: true }
  }).data;
  const href = `/admin/settings/cast/${style.id}`;

  return (
    <Card className="flex flex-col overflow-hidden">
      <Link
        href={href}
        tabIndex={-1}
        aria-hidden
        className="relative block aspect-video bg-[color:var(--aqt-card-2)]"
      >
        {full && data ? (
          <SceneThumbnail document={full.document} assets={full.assets} data={data} />
        ) : null}
      </Link>
      <div className="flex items-start gap-2 border-t border-border p-4">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-baseline gap-2 text-ui font-semibold">
            <Link
              href={href}
              title={style.name}
              className="truncate rounded-sm hover:text-[color:var(--aqt-teal)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              {style.name}
            </Link>
            {style.on_air ? (
              <span className="shrink-0 text-caption font-medium text-[color:var(--aqt-status-live)]">
                {t("onAir")}
              </span>
            ) : null}
          </h2>
          <p className="mt-0.5 line-clamp-2 text-caption text-[color:var(--aqt-fg-muted)]">
            {style.tournaments.length > 0
              ? t("usedBy", {
                  count: style.tournaments.length,
                  names: style.tournaments.map(({ name }) => name).join(", ")
                })
              : t("unused")}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("actions", { name: style.name })}>
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <Link href={href}>{t("open")}</Link>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onRename}>{t("rename")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={onCopy}>{t("copy")}</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              {t("delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Card>
  );
}
