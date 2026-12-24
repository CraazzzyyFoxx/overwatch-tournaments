"use client";

import { usePermissions } from "@/hooks/usePermissions";
import { adminEntryPermissions } from "@/lib/auth/admin-permissions";
import { useWorkspaceStore } from "@/stores/workspace.store";

/**
 * Whether the viewer gets the site's admin entry. The account menu and the
 * phone's "More" sheet both call this, so the rule exists once instead of being
 * re-derived per surface.
 */
export function useCanAccessAdminEntry(): boolean {
  const currentWorkspaceId = useWorkspaceStore((s) => s.currentWorkspaceId);
  const { isLoaded, canAccessAdminRoute } = usePermissions();

  return (
    isLoaded &&
    canAccessAdminRoute({
      permissions: adminEntryPermissions,
      workspaceId: currentWorkspaceId,
      workspaceAdminVisible: true
    })
  );
}
