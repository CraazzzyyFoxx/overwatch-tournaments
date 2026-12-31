"use client";

import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { openChecklistItems, type ChecklistItem } from "@/components/admin/tournament-checklist";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { isSignUpOpen, nodesOfKind } from "@/lib/tournament/flow-nodes";
import { getTournamentWorkspaceQueryKeys, invalidateTournamentWorkspace } from "@/lib/tournament/workspace-query-keys";
import adminService from "@/services/admin.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { Tournament } from "@/types/tournament.types";

/**
 * A hidden tournament's way out: the notice, the button and the dialog that says what is not ready and what publishing
 * does. It warns and never blocks. The same `is_hidden` as the switch in Settings → Preview allowlist, behind the same
 * `tournament.update`. The checklist's own row opens this dialog too, so `open` lives on the page.
 */
export function PublishTournament({
  tournament,
  canUpdate,
  items,
  readiness,
  open,
  onOpenChange
}: Readonly<{
  tournament: Tournament;
  canUpdate: boolean;
  items: readonly ChecklistItem[];
  /** `checking` covers a refetch too: `items` are then the old answer, and no verdict is given on it. */
  readiness: "checking" | "checked" | "failed";
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>) {
  const t = useTranslations("adminTournament.publish");
  const queryClient = useQueryClient();
  // `undefined` while the community is not in the loaded list: then nobody is promised a public page.
  const communityHidden = useWorkspaceStore(
    (state) => state.workspaces.find((workspace) => workspace.id === tournament.workspace_id)?.is_hidden
  );
  const mutation = useMutation({
    meta: { errorTitle: t("error") },
    mutationFn: () => adminService.updateTournament(tournament.id, { is_hidden: false }),
    onSuccess: (saved) => {
      onOpenChange(false);
      queryClient.setQueryData(getTournamentWorkspaceQueryKeys(tournament.id).tournament, saved);
      invalidateTournamentWorkspace(queryClient, tournament.id);
      void queryClient.invalidateQueries({ queryKey: adminQueryKeys.dashboardRoot() });
      notify.success(t("done"));
    }
  });

  if (!tournament.is_hidden || !canUpdate) return null;

  // The setup alone: matches and brackets are work for after publishing, and would bury what matters before it.
  const setup = items.filter((item) => item.phase === "setup");
  const missing = openChecklistItems(setup);
  const partial = setup.some((item) => item.state === "no-access");
  const registrations = nodesOfKind(tournament, "registration");

  return (
    <>
      <Alert>
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{t("hidden")}</span>
          {/* Never disabled while checking: coming back to the window refetches, and would swallow the very click. */}
          <Button type="button" size="sm" className="shrink-0" onClick={() => onOpenChange(true)}>
            {t("action")}
          </Button>
        </AlertDescription>
      </Alert>

      <ConfirmDialog
        open={open}
        onOpenChange={onOpenChange}
        intent={{
          title: t("title", { name: tournament.name }),
          confirmLabel: t("action"),
          tone: "neutral",
          description: (
            <div className="space-y-3">
              {readiness === "checking" ? <p>{t("checking")}</p> : null}
              {readiness === "failed" ? <p>{t("unchecked")}</p> : null}
              {readiness === "checked" && missing.length > 0 ? (
                <div>
                  <p>{t("missing")}</p>
                  <ul className="mt-1 list-disc pl-4">
                    {missing.map((item) => (
                      <li key={item.key}>
                        {item.href ? (
                          <Link href={item.href} className="text-foreground underline underline-offset-4">
                            {item.label}
                          </Link>
                        ) : (
                          item.label
                        )}
                        {item.detail ? ` · ${item.detail}` : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {readiness === "checked" && partial ? <p>{t("partial")}</p> : null}
              {/* A finished tournament is asked nothing about its setup, so there is nothing to call ready. */}
              {readiness === "checked" && setup.length > 0 && missing.length === 0 && !partial ? (
                <p>{t("ready")}</p>
              ) : null}
              <ul className="list-disc space-y-1 pl-4">
                <li>
                  {communityHidden === undefined
                    ? t("communityUnknown")
                    : communityHidden
                      ? t("communityHidden")
                      : t("visible")}
                </li>
                <li>{t("silent")}</li>
                {communityHidden ? null : registrations.some((node) => isSignUpOpen(node)) ? (
                  <li>{t("openNow")}</li>
                ) : registrations.some((node) => node.status === "draft") ? (
                  <li>{t("later")}</li>
                ) : null}
                {tournament.status === "completed" || tournament.status === "archived" ? <li>{t("counted")}</li> : null}
              </ul>
            </div>
          )
        }}
        pending={mutation.isPending}
        onConfirm={() => mutation.mutate()}
      />
    </>
  );
}
