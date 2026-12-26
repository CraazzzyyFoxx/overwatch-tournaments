"use client";

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import workspaceService from "@/services/workspace.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { Workspace } from "@/types/workspace.types";
import {
  useScopedSettingsForm,
  type ScopedSettingsForm
} from "@/components/kit/useScopedSettingsForm";
import {
  formFromWorkspace,
  formIssues,
  sectionPayload,
  type FieldIssue,
  type WorkspaceSettingsFormState
} from "./fields";
import type { WorkspaceRecordSectionKey } from "./sections";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { disciplineQueryKeys } from "@/lib/site/discipline-query-keys";

/**
 * Everything a settings section needs to render and save its own fields:
 * the shared scoped-form contract plus the workspace read this hook owns.
 */
export interface WorkspaceSettingsForm
  extends ScopedSettingsForm<WorkspaceSettingsFormState, Partial<WorkspaceSettingsFormState>> {
  workspace: Workspace | undefined;
  isLoading: boolean;
  /** Why the workspace read failed; `error` is the save's. */
  loadError: Error | null;
  /** Re-runs the workspace read after a failed load. */
  refetch: () => void;
  /** Re-read `admin-workspaces`, `admin-workspace`, the community's game list and the picker store. */
  invalidate: () => void;
}

/** Words for a `FieldIssue`, in the reader's language. */
export function useFieldIssueText(): (issue: FieldIssue) => string {
  const t = useTranslations("adminWorkspace.workspaceSettings.errors");
  return (issue) => ("values" in issue ? t(issue.key, issue.values) : t(issue.key));
}

/**
 * Form state of one workspace settings section, and the scoped diff it saves.
 *
 * Every section shares this hook, so "what changed" is computed once from
 * `FIELD_DEFS` and each page only decides which controls to render.
 */
export function useWorkspaceSettingsForm(
  workspaceId: number | null,
  section: WorkspaceRecordSectionKey
): WorkspaceSettingsForm {
  const queryClient = useQueryClient();
  const fetchWorkspaces = useWorkspaceStore((state) => state.fetchWorkspaces);

  // The `["admin-workspace", id]` key is a cross-module contract, not a local
  // convention: `components/admin/breadcrumb-registry.ts` reads this exact
  // cache entry to name the workspace crumb.
  const query = useQuery({
    queryKey: adminQueryKeys.workspace(workspaceId ?? 0),
    queryFn: () => workspaceService.getById(workspaceId as number),
    enabled: workspaceId !== null && Number.isFinite(workspaceId)
  });
  const workspace = query.data;

  const baseline = useMemo(
    () => (workspace ? formFromWorkspace(workspace) : null),
    [workspace]
  );

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: adminQueryKeys.workspaces() });
    if (workspaceId !== null) {
      queryClient.invalidateQueries({ queryKey: adminQueryKeys.workspace(workspaceId) });
      // The scope pill and every game tab read the community's games in `disciplines_enabled` order.
      queryClient.invalidateQueries({ queryKey: disciplineQueryKeys.list(workspaceId) });
    }
    void fetchWorkspaces();
  }, [queryClient, workspaceId, fetchWorkspaces]);

  const issueText = useFieldIssueText();
  const settings = useScopedSettingsForm({
    baseline,
    toPayload: (form, base) => sectionPayload(section, form, base),
    submit: (payload) => workspaceService.update(workspaceId as number, payload),
    onSaved: invalidate,
    validate: (form) => {
      const messages: Record<string, string> = {};
      for (const [key, issue] of Object.entries(formIssues(form))) messages[key] = issueText(issue);
      return messages;
    }
  });

  return {
    ...settings,
    workspace,
    isLoading: query.isLoading,
    loadError: query.error,
    refetch: () => void query.refetch(),
    invalidate
  };
}
