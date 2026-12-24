"use client";

import { useTranslations } from "next-intl";

import { CastStylesSection } from "@/components/admin/cast/CastStylesSection";
import { PermissionGate } from "@/components/admin/PermissionGate";
import { PageStateCard } from "@/components/ui/page-state-card";
import { usePermissions } from "@/hooks/usePermissions";
import { useWorkspaceStore } from "@/stores/workspace.store";

export default function CastStylesPage() {
  const t = useTranslations("cast.styles");
  const { isLoaded, canAccessPermission } = usePermissions();
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);

  if (workspaceId === null) {
    return <PageStateCard state="empty" headingLevel={2} title={t("noWorkspace")} />;
  }
  return (
    <PermissionGate
      loaded={isLoaded}
      allowed={canAccessPermission("cast.style", workspaceId)}
      description={t("noAccess")}
      headingLevel={2}
    >
      <CastStylesSection key={workspaceId} workspaceId={workspaceId} />
    </PermissionGate>
  );
}
