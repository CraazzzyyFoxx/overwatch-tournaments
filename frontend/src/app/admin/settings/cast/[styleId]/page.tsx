"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { dropDraft, readDraft, styleSaveKey } from "@/components/admin/cast/drafts";
import { EditorDetour } from "@/components/admin/cast/EditorDetour";
import { PermissionGate } from "@/components/admin/PermissionGate";
import { PageStateCard } from "@/components/ui/page-state-card";
import { useWorkspaceRead } from "@/hooks/useCurrentWorkspace";
import { usePermissions } from "@/hooks/usePermissions";
import { isNotFoundError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import castService from "@/services/cast.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { CastStyle } from "@/types/cast.types";

const loading = () => (
  <div className="h-dvh p-4">
    <Skeleton className="size-full rounded-xl" />
  </div>
);

const StyleEditor = dynamic(
  () => import("@/components/admin/cast/StyleEditor").then((module) => module.StyleEditor),
  { ssr: false, loading }
);

/** The scene editor of one style in the whole window: the admin's and the settings' chrome step aside for it. */
export default function CastStylePage() {
  const t = useTranslations("cast.styles");
  const { isLoaded, canAccessPermission } = usePermissions();
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);
  const styleId = Number(useParams<{ styleId: string }>().styleId);

  if (workspaceId === null) {
    return (
      <EditorDetour>
        <PageStateCard state="empty" headingLevel={1} title={t("noWorkspace")} />
      </EditorDetour>
    );
  }
  if (!isLoaded) return loading();
  if (!canAccessPermission("cast.style", workspaceId)) {
    return (
      <EditorDetour>
        <PermissionGate loaded allowed={false} description={t("noAccess")}>
          {null}
        </PermissionGate>
      </EditorDetour>
    );
  }
  return (
    <LoadedStyle key={`${workspaceId}:${styleId}`} workspaceId={workspaceId} styleId={styleId} />
  );
}

function LoadedStyle({ workspaceId, styleId }: Readonly<{ workspaceId: number; styleId: number }>) {
  const t = useTranslations("cast.styles");
  /**
   * The style the editor stands on. Later reads do not touch it: another tab may
   * change or delete the style, and the scenes drawn here must outlive that.
   */
  const [opened, setOpened] = useState<{ style: CastStyle; epoch: number } | null>(null);
  const workspace = useWorkspaceRead(workspaceId);
  const query = useQuery({
    queryKey: castQueryKeys.style(workspaceId, styleId),
    queryFn: () => castService.getStyle(workspaceId, styleId),
    enabled: Number.isInteger(styleId),
    // The list may have left an older copy behind, and an edit must start from the stored one.
    refetchOnMount: "always"
  });
  const missing = isNotFoundError(query.error);

  // Left with a save on its way and opened again: its answer brings the revision to go on from.
  const saving = useIsMutating({ mutationKey: styleSaveKey(workspaceId, styleId) }) > 0;

  if (opened === null && !saving) {
    // Deleted elsewhere while its edits waited here: they are all that is left of it.
    const left = missing ? readDraft(workspaceId, styleId)?.style : undefined;
    const style = query.isSuccess && query.isFetchedAfterMount ? query.data : left;
    if (style) setOpened({ style, epoch: 0 });
  }

  if (opened) {
    return (
      <StyleEditor
        key={opened.epoch}
        workspaceId={workspaceId}
        workspace={workspace}
        style={opened.style}
        deleted={missing}
        onReload={async () => {
          const { data } = await query.refetch({ throwOnError: true });
          dropDraft(workspaceId, styleId);
          setOpened({ style: data!, epoch: opened.epoch + 1 });
        }}
      />
    );
  }
  if (saving) return loading();
  if (!Number.isInteger(styleId) || missing) {
    return (
      <EditorDetour>
        <PageStateCard
          state="not-found"
          headingLevel={1}
          title={t("missing.title")}
          description={t("missing.description")}
        />
      </EditorDetour>
    );
  }
  if (query.isError) {
    return (
      <EditorDetour>
        <PageStateCard state="error" headingLevel={1} error={query.error} onAction={() => void query.refetch()} />
      </EditorDetour>
    );
  }
  return loading();
}
