"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { ConfirmDialog, type ConfirmIntent } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { SettingsHeaderActions } from "@/components/admin/workspace-settings/WorkspaceSettingsShell";
import { PageStateCard } from "@/components/ui/page-state-card";
import { useSampleCastData } from "@/hooks/cast/useCastData";
import { useWorkspaceRead } from "@/hooks/useCurrentWorkspace";
import { usePermissions } from "@/hooks/usePermissions";
import { ApiError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { castPanelPath } from "@/lib/cast/scenes";
import { WordedError } from "@/lib/worded-error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import castService from "@/services/cast.service";
import type { CastAsset, CastStyleSummary } from "@/types/cast.types";
import { CastFiles } from "./CastFiles";
import { dropDraft } from "./drafts";
import { StyleCard } from "./StyleCard";
import { StyleFormDialog, type StyleForm } from "./StyleFormDialog";
import { hasErrorCode } from "./useCastAssets";

type Doomed = { kind: "style"; style: CastStyleSummary } | { kind: "file"; asset: CastAsset };

const rowOf = (target: Doomed) => (target.kind === "style" ? `style:${target.style.id}` : `file:${target.asset.id}`);

/** The styles that still use a file: the refusal has one detail for each, named in `field`. */
const stylesInRefusal = (error: unknown) =>
  error instanceof ApiError ? error.details.flatMap((detail) => detail.field ?? []).join(", ") : "";

/** Settings › Broadcast styles: the community's styles and the files they are drawn with. */
export function CastStylesSection({ workspaceId }: Readonly<{ workspaceId: number }>) {
  const t = useTranslations("cast.styles");
  const queryClient = useQueryClient();
  const { canAccessPermission } = usePermissions();
  const workspace = useWorkspaceRead(workspaceId);
  const sample = useSampleCastData(workspace ?? null).data;
  const [form, setForm] = useState<StyleForm | null>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);

  const styles = useQuery({
    queryKey: castQueryKeys.styles(workspaceId),
    queryFn: () => castService.listStyles(workspaceId)
  });

  const remove = useMutation({
    mutationFn: (target: Doomed) =>
      target.kind === "style"
        ? castService.deleteStyle(workspaceId, target.style.id)
        : castService.deleteAsset(workspaceId, target.asset.id),
    meta: { suppressErrorToast: true, errorTitle: t("deleteFailed"), errorRow: rowOf },
    onSuccess: async (_, target) => {
      if (target.kind === "style") {
        dropDraft(workspaceId, target.style.id);
        // Its tournaments are back to the style before it.
        void queryClient.invalidateQueries({
          queryKey: castQueryKeys.tournamentStyles(workspaceId)
        });
      }
      await queryClient.invalidateQueries({
        queryKey:
          target.kind === "style"
            ? castQueryKeys.styles(workspaceId)
            : castQueryKeys.assets(workspaceId),
        // A deleted style's own entry has nothing left to read.
        exact: true
      });
    },
    onError: (error, target) => {
      const failure = { title: t("deleteFailed"), row: rowOf(target) };
      if (target.kind === "file" && hasErrorCode(error, "cast_asset_in_use")) {
        notify.apiError(new WordedError(t("files.inUse", { name: target.asset.name })), {
          ...failure,
          description: t("files.inUseBy", { styles: stylesInRefusal(error) })
        });
      } else notify.apiError(error, failure);
    },
    onSettled: () => setDoomed(null)
  });

  const create = <Button onClick={() => setForm({ mode: "create" })}>{t("new")}</Button>;

  return (
    <>
      <SettingsHeaderActions>
        {workspace && canAccessPermission("cast.control", workspaceId) ? (
          <Button asChild variant="outline">
            <Link href={castPanelPath(workspace.slug)} target="_blank">
              {t("panel")}
            </Link>
          </Button>
        ) : null}
        {styles.data?.length ? create : null}
      </SettingsHeaderActions>

      {styles.isPending ? (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          <Skeleton className="h-72 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : styles.isError ? (
        <PageStateCard
          state="error"
          headingLevel={2}
          error={styles.error}
          onAction={() => void styles.refetch()}
        />
      ) : styles.data.length === 0 ? (
        <div className="flex flex-col items-start gap-4">
          <p className="max-w-prose text-body text-[color:var(--aqt-fg-muted)]">{t("empty")}</p>
          {create}
        </div>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {styles.data.map((style) => (
            <li key={style.id} className="grid">
              <StyleCard
                workspaceId={workspaceId}
                style={style}
                data={sample}
                onRename={() => setForm({ mode: "rename", style })}
                onCopy={() => setForm({ mode: "create", copyOf: style })}
                onDelete={() => setDoomed({ kind: "style", style })}
              />
            </li>
          ))}
        </ul>
      )}

      <CastFiles
        workspaceId={workspaceId}
        onDelete={(asset) => setDoomed({ kind: "file", asset })}
      />

      {form ? (
        <StyleFormDialog
          workspaceId={workspaceId}
          form={form}
          styles={styles.data ?? []}
          onClose={() => setForm(null)}
        />
      ) : null}
      <ConfirmDialog
        open={doomed !== null}
        onOpenChange={(open) => !open && setDoomed(null)}
        intent={intentOf(doomed, t)}
        pending={remove.isPending}
        onConfirm={() => {
          if (doomed) remove.mutate(doomed);
        }}
      />
    </>
  );
}

function intentOf(
  doomed: Doomed | null,
  t: ReturnType<typeof useTranslations<"cast.styles">>
): ConfirmIntent {
  if (doomed?.kind === "file") {
    return {
      title: t("files.deleteTitle", { name: doomed.asset.name }),
      description: t("files.deleteDescription"),
      confirmLabel: t("delete"),
      tone: "danger"
    };
  }
  const style = doomed?.style;
  return {
    title: t("deleteTitle", { name: style?.name ?? "" }),
    description: (
      <>
        {style?.tournaments.length ? (
          <p>
            {t("deleteTournaments", {
              count: style.tournaments.length,
              names: style.tournaments.map(({ name }) => name).join(", ")
            })}
          </p>
        ) : null}
        <p>{t(style?.on_air ? "deleteOnAir" : "deleteForever")}</p>
      </>
    ),
    confirmLabel: t("delete"),
    tone: "danger"
  };
}
