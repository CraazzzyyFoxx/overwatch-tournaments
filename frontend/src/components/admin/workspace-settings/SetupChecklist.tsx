"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { CircleCheck, CircleDashed } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { usePermissions } from "@/hooks/usePermissions";
import { PLATFORM_ZONE } from "@/lib/site/host";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { cn } from "@/lib/utils";
import { workspaceSetupChecklist } from "@/lib/workspace/setup-checklist";
import tournamentService from "@/services/tournament.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { Workspace } from "@/types/workspace.types";

/**
 * The setup checklist of one workspace, as rows: a glyph for done/not yet,
 * the item, and for what is not done yet one sentence on what it gives and a
 * link into the section that sets it.
 *
 * Rendered by the wizard's last step and by the settings overview from the
 * same `workspaceSetupChecklist`, so the two never disagree on what counts
 * as set up. `basePath` is the shell's prefix (`/admin/settings` or
 * `/admin/workspaces/8`), because the same workspace is reached through both.
 *
 * An item whose state is not known yet (or could not be read) is its title
 * alone: neither done nor missing.
 *
 * Unframed, rows flush with the edge: the overview puts it inside a settings
 * group card, and a frame of its own there would be a frame in a frame
 * (DESIGN §5). A host without a surface frames it.
 */
export function SetupChecklist({
  workspace,
  basePath
}: Readonly<{ workspace: Workspace; basePath: string }>) {
  const t = useTranslations("adminWorkspace.workspaceSettings.setup");
  const setCurrentWorkspace = useWorkspaceStore((state) => state.setCurrentWorkspace);
  const { canAccessPermission } = usePermissions();
  // The list's own total: an organizer's read counts hidden tournaments too, and a new one is hidden.
  const { data: tournamentCount } = useQuery({
    queryKey: tournamentQueryKeys.adminCount(workspace.id),
    queryFn: async () =>
      (await tournamentService.listTournaments({ workspaceId: workspace.id, perPage: 1 })).total
  });
  // Whoever may not create tournaments may not see the hidden ones either, so their zero proves nothing.
  const canCreate = canAccessPermission("tournament.create", workspace.id);
  const items = workspaceSetupChecklist(workspace, canCreate ? tournamentCount : tournamentCount || undefined);

  return (
    <ul aria-label={t("title")} className="divide-y divide-[color:var(--aqt-border)]">
      {items.map((item) => {
        const Glyph = item.done ? CircleCheck : CircleDashed;
        return (
          <li key={item.key} className="flex items-center gap-2.5 py-3 first:pt-0 last:pb-0">
            <Glyph
              aria-hidden
              className={cn(
                "mt-0.5 size-4 shrink-0 self-start",
                item.done ? TONE_TEXT.success : TONE_TEXT.neutral,
                item.done === null && "invisible"
              )}
            />
            {item.done === null ? null : <span className="sr-only">{item.done ? t("done") : t("todo")}</span>}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="text-sm font-medium">{t(`items.${item.key}`)}</p>
              {item.done !== false ? null : (
                <p className="text-caption text-[color:var(--aqt-fg-muted)]">
                  {t(`hints.${item.key}`, { zone: PLATFORM_ZONE })}
                </p>
              )}
            </div>
            {item.done === false && item.key === "tournament" ? (
              <Button asChild variant="outline" size="sm">
                {/* The dialog creates in the current workspace, and a superuser may be looking at another one. */}
                <Link href="/admin/tournaments?create=1" onClick={() => setCurrentWorkspace(workspace.id)}>
                  {t("create")}
                </Link>
              </Button>
            ) : null}
            {!item.done && item.section ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`${basePath}/${item.section}${item.group ? `#${item.group}` : ""}`}>{t("setUp")}</Link>
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
