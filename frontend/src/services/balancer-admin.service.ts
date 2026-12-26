import { apiFetch } from "@/lib/api/fetch";
import { rehydrateHistoryGrids } from "@/services/registration.helpers";
import type { DivisionGridVersion } from "@/types/workspace.types";
import type { BalancerStatus } from "@/types/balancer-admin.types";
import {
  AdminRegistration,
  AdminRegistrationCreateInput,
  BalancerCustomStatus,
  BalancerCustomStatusCreateInput,
  BalancerCustomStatusUpdateInput,
  AdminRegistrationForm,
  AdminRegistrationFormUpsert,
  AdminRegistrationUpdateInput,
  AdminGoogleSheetFeed,
  AdminGoogleSheetFeedSyncResponse,
  AdminGoogleSheetFeedUpsertInput,
  AdminGoogleSheetMappingPreviewInput,
  AdminGoogleSheetMappingPreviewInputV2,
  AdminGoogleSheetMappingPreviewResponse,
  AdminGoogleSheetMappingSuggestInput,
  AdminGoogleSheetMappingSuggestResponse,
  AdminGoogleSheetMappingValidationError,
  MappingCatalog,
  MappingPreviewResponseV2,
  BalanceExportResponse,
  RanksExportResponse,
  BalanceSaveInput,
  BalancerPlayerExportFormat,
  BalancerPlayerExportResponse,
  BalancerRegistrationRankHistoryEntry,
  BalancerTournamentConfig,
  BalancerTournamentConfigUpsertInput,
  BalancerTournamentSummary,
  RegistrationRankAutofillRequest,
  RegistrationRankAutofillResponse,
  SavedBalance,
  WorkspaceBalancerConfig,
  WorkspaceBalancerConfigUpsert,
  WorkspaceRankerRead,
  WorkspaceRankerRebuildResponse,
  WorkspaceRankerUpsert
} from "@/types/balancer-admin.types";
import type {
  StatusScope,
  SubscriptionProviderConfigListResponse,
  SubscriptionProviderConfigRead,
  SubscriptionProviderConfigUpsert,
  WorkspaceSubscriptionRequirementRead,
  WorkspaceSubscriptionRequirementUpsert
} from "@/types/registration.types";

// Endpoints whose response model is `X | None` return HTTP 200 with a `null`
// body from FastAPI, but the Go gateway omits the body for null data. Parse
// defensively so an empty body reads as `null` instead of throwing on `.json()`.
async function readJsonOrNull<T>(response: Response): Promise<T | null> {
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : null;
}

export default class balancerAdminService {
  static async getTournamentSheet(tournamentId: number): Promise<AdminGoogleSheetFeed | null> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/sheet`);
    return response.json();
  }

  static async upsertTournamentSheet(
    tournamentId: number,
    data: AdminGoogleSheetFeedUpsertInput
  ): Promise<AdminGoogleSheetFeed> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/sheet`,
      {
        method: "PUT",
        body: data
      }
    );
    return response.json();
  }

  static async syncTournamentSheet(
    tournamentId: number
  ): Promise<AdminGoogleSheetFeedSyncResponse> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/sheet/sync`,
      {
        method: "POST",
        body: {}
      }
    );
    return response.json();
  }

  static async suggestTournamentSheetMapping(
    tournamentId: number,
    data: AdminGoogleSheetMappingSuggestInput = {}
  ): Promise<AdminGoogleSheetMappingSuggestResponse> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/sheet/suggest-mapping`,
      {
        method: "POST",
        body: data
      }
    );
    return response.json();
  }

  static async previewTournamentSheetMapping(
    tournamentId: number,
    data: AdminGoogleSheetMappingPreviewInput
  ): Promise<AdminGoogleSheetMappingPreviewResponse> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/sheet/preview`,
      {
        method: "POST",
        body: data
      }
    );
    return response.json();
  }

  /**
   * Multi-row preview (v2). Returns a per-row breakdown with parsed fields,
   * field-level errors/warnings, and create/update/skip dispositions.
   */
  static async previewTournamentSheetMappingRows(
    tournamentId: number,
    data: AdminGoogleSheetMappingPreviewInputV2
  ): Promise<MappingPreviewResponseV2> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/sheet/preview`,
      {
        method: "POST",
        body: data
      }
    );
    return response.json();
  }

  /**
   * Catalog that drives the visual mapper: available targets, parsers, value
   * categories, custom fields, and (optionally) the deduped header keys.
   */
  static async getTournamentSheetMappingCatalog(
    tournamentId: number,
    includeHeaders = true
  ): Promise<MappingCatalog> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/sheet/mapping-catalog`,
      {
        query: { include_headers: includeHeaders }
      }
    );
    return response.json();
  }

  /**
   * Upsert the feed, surfacing the structured HTTP 422 mapping-validation body
   * instead of throwing. Callers map `errors` onto per-target inline messages.
   */
  static async upsertTournamentSheetWithValidation(
    tournamentId: number,
    data: AdminGoogleSheetFeedUpsertInput
  ): Promise<
    | { ok: true; feed: AdminGoogleSheetFeed }
    | { ok: false; status: number; error: AdminGoogleSheetMappingValidationError }
  > {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/sheet`,
      {
        method: "PUT",
        body: data,
        throwOnError: false
      }
    );

    if (response.ok) {
      return { ok: true, feed: (await response.json()) as AdminGoogleSheetFeed };
    }
    if (response.status !== 422) {
      throw new Error(`Failed to save Google Sheets feed (${response.status}).`);
    }

    let error: AdminGoogleSheetMappingValidationError = {
      message: "Mapping validation failed.",
      errors: []
    };
    try {
      // FastAPI wraps a custom `HTTPException(detail=...)` as `{ detail: ... }`.
      // Our mapping validator passes `detail = { message, errors }`, so the
      // structured payload lives under `detail`. Fall back to legacy shapes.
      const body = (await response.json()) as {
        detail?: unknown;
        message?: unknown;
        errors?: unknown;
      };
      const detail = body.detail;
      const source =
        detail && typeof detail === "object" && !Array.isArray(detail)
          ? (detail as { message?: unknown; errors?: unknown })
          : body;
      error = {
        message:
          typeof source.message === "string"
            ? source.message
            : typeof detail === "string"
              ? detail
              : "Mapping validation failed.",
        errors: Array.isArray(source.errors)
          ? (source.errors as AdminGoogleSheetMappingValidationError["errors"])
          : []
      };
    } catch {
      error = { message: "Mapping validation failed.", errors: [] };
    }

    return { ok: false, status: response.status, error };
  }

  static async exportPlayers(
    tournamentId: number,
    registrationNodeId: number,
    format: BalancerPlayerExportFormat = "xv-1",
    includePrivate = false
  ): Promise<BalancerPlayerExportResponse> {
    const query = new URLSearchParams({ format, registration_node_id: String(registrationNodeId) });
    if (includePrivate) query.set("include_private", "1");
    const response = await apiFetch(
      `/api/v1/admin/balancer/tournaments/${tournamentId}/players/export?${query}`
    );
    return response.json();
  }

  /**
   * Tool-context resolver (D29): `team.read`-gated, sees hidden tournaments,
   * resolves the workspace server-side from the tournament — safe to call
   * before the workspace store is aligned.
   */
  static async getTournamentSummary(tournamentId: number): Promise<BalancerTournamentSummary> {
    const response = await apiFetch(`/api/v1/balancer/tournaments/${tournamentId}/summary`);
    return response.json();
  }

  static async getTournamentConfig(
    tournamentId: number,
    formationNodeId: number
  ): Promise<BalancerTournamentConfig | null> {
    const response = await apiFetch(`/api/v1/balancer/tournaments/${tournamentId}/config`, {
      query: { formation_node_id: formationNodeId }
    });
    return readJsonOrNull<BalancerTournamentConfig>(response);
  }

  static async upsertTournamentConfig(
    tournamentId: number,
    formationNodeId: number,
    data: BalancerTournamentConfigUpsertInput
  ): Promise<BalancerTournamentConfig> {
    const response = await apiFetch(`/api/v1/balancer/tournaments/${tournamentId}/config`,
      {
        method: "PUT",
        query: { formation_node_id: formationNodeId },
        body: data
      }
    );
    return response.json();
  }

  static async getWorkspaceBalancerConfig(workspaceId: number): Promise<WorkspaceBalancerConfig> {
    const response = await apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/config`
    );
    return response.json();
  }

  static async upsertWorkspaceBalancerConfig(
    workspaceId: number,
    data: WorkspaceBalancerConfigUpsert
  ): Promise<WorkspaceBalancerConfig> {
    const response = await apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/config`,
      {
        method: "PUT",
        body: data
      }
    );
    return response.json();
  }

  static async getWorkspaceRanker(workspaceId: number): Promise<WorkspaceRankerRead> {
    const response = await apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/ranker`);
    return response.json();
  }

  static async upsertWorkspaceRanker(
    workspaceId: number,
    data: WorkspaceRankerUpsert
  ): Promise<WorkspaceRankerRead> {
    const response = await apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/ranker`,
      {
        method: "PUT",
        body: data
      }
    );
    return response.json();
  }

  /** Replays the workspace's whole mix history; seconds, not milliseconds. */
  static async rebuildWorkspaceRanker(
    workspaceId: number
  ): Promise<WorkspaceRankerRebuildResponse> {
    const response = await apiFetch(`/api/v1/balancer/workspaces/${workspaceId}/ranker/rebuild`,
      { method: "POST" }
    );
    return response.json();
  }

  static async getBalance(tournamentId: number, formationNodeId: number): Promise<SavedBalance | null> {
    const response = await apiFetch(`/api/v1/balancer/tournaments/${tournamentId}/balance`, {
      query: { formation_node_id: formationNodeId }
    });
    return readJsonOrNull<SavedBalance>(response);
  }

  static async saveBalance(
    tournamentId: number,
    formationNodeId: number,
    data: BalanceSaveInput
  ): Promise<SavedBalance> {
    const response = await apiFetch(`/api/v1/balancer/tournaments/${tournamentId}/balance`,
      {
        method: "PUT",
        query: { formation_node_id: formationNodeId },
        body: data
      }
    );
    return response.json();
  }

  static async exportBalance(balanceId: number): Promise<BalanceExportResponse> {
    const response = await apiFetch(`/api/v1/balancer/balances/${balanceId}/export`, {
      method: "POST",
      body: {}
    });
    return response.json();
  }

  /** Refresh exported players' ranks from the saved balance; teams stay as they are. */
  static async exportBalanceRanks(balanceId: number): Promise<RanksExportResponse> {
    const response = await apiFetch(`/api/v1/balancer/balances/${balanceId}/export-ranks`, {
      method: "POST",
      body: {}
    });
    return response.json();
  }

  // -----------------------------------------------------------------------
  // Registration management
  // -----------------------------------------------------------------------

  static async getRegistrationForm(tournamentId: number): Promise<AdminRegistrationForm | null> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registration-form`
    );
    return response.json();
  }

  static async upsertRegistrationForm(
    tournamentId: number,
    data: AdminRegistrationFormUpsert
  ): Promise<AdminRegistrationForm> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registration-form`,
      {
        method: "PUT",
        body: data
      }
    );
    return response.json();
  }

  /** Workspace subscription providers. Codes come back redacted — tier and
   *  expiry only, never the code or its digest. */
  static async listSubscriptionProviders(
    workspaceId: number
  ): Promise<SubscriptionProviderConfigListResponse> {
    const response = await apiFetch(
      `/api/v1/admin/ws/${workspaceId}/subscription-providers`
    );
    return response.json();
  }

  /** Omitting a field keeps the stored value — that is deliberate for `codes`,
   *  which the admin cannot read back. Pass an explicit `[]` to clear them. */
  static async upsertSubscriptionProvider(
    workspaceId: number,
    data: SubscriptionProviderConfigUpsert
  ): Promise<SubscriptionProviderConfigRead> {
    const response = await apiFetch(
      `/api/v1/admin/ws/${workspaceId}/subscription-providers`,
      { method: "PUT", body: data }
    );
    return response.json();
  }

  /** The workspace-wide subscription rule. Workspace-scoped like the provider
   *  config above, and for the same reason: admission is a property of the
   *  workspace, so a new tournament inherits it instead of re-asking. */
  static async getSubscriptionRequirement(
    workspaceId: number
  ): Promise<WorkspaceSubscriptionRequirementRead> {
    const response = await apiFetch(
      `/api/v1/admin/ws/${workspaceId}/subscription-requirement`
    );
    return response.json();
  }

  /** Replaces the rule wholesale — an empty `requirements` list clears it, which
   *  disarms every tournament in the workspace whose toggle is on. */
  static async upsertSubscriptionRequirement(
    workspaceId: number,
    data: WorkspaceSubscriptionRequirementUpsert
  ): Promise<WorkspaceSubscriptionRequirementRead> {
    const response = await apiFetch(
      `/api/v1/admin/ws/${workspaceId}/subscription-requirement`,
      { method: "PUT", body: data }
    );
    return response.json();
  }

  static async listRegistrations(
    tournamentId: number,
    registrationNodeId: number,
    filters?: {
      status_filter?: string;
      inclusion_filter?: string;
      source_filter?: string;
      include_deleted?: boolean;
    }
  ): Promise<AdminRegistration[]> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registrations`,
      {
        query: { ...filters, registration_node_id: registrationNodeId }
      }
    );
    const data: { registrations: AdminRegistration[]; division_grids: Record<string, DivisionGridVersion> } =
      await response.json();
    return rehydrateHistoryGrids(data.registrations, data.division_grids);
  }

  static async createManualRegistration(
    tournamentId: number,
    registrationNodeId: number,
    data: AdminRegistrationCreateInput
  ): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registrations`,
      {
        method: "POST",
        query: { registration_node_id: registrationNodeId },
        body: data
      }
    );
    return response.json();
  }

  static async updateRegistration(
    registrationId: number,
    registrationNodeId: number,
    data: AdminRegistrationUpdateInput
  ): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}`, {
      method: "PATCH",
      query: { registration_node_id: registrationNodeId },
      body: data
    });
    return response.json();
  }

  static async approveRegistration(registrationId: number, registrationNodeId: number): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}/approve`,
      {
        method: "PATCH",
        query: { registration_node_id: registrationNodeId }
      }
    );
    return response.json();
  }

  /** `reason` may be empty; the player reads it. */
  static async rejectRegistration(
    registrationId: number,
    registrationNodeId: number,
    reason: string
  ): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}/reject`,
      {
        method: "PATCH",
        body: { reason },
        query: { registration_node_id: registrationNodeId }
      }
    );
    return response.json();
  }

  static async includeInBalancer(registrationId: number, registrationNodeId: number): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}/include`,
      {
        method: "POST",
        query: { registration_node_id: registrationNodeId }
      }
    );
    return response.json();
  }

  static async bulkSetBalancerStatus(
    tournamentId: number,
    registrationNodeId: number,
    data: {
      registration_ids: number[];
      balancer_status: BalancerStatus;
      exclude_reason?: string | null;
    }
  ): Promise<{ updated: number; skipped: number }> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registrations/bulk-set-balancer-status`,
      {
        method: "POST",
        query: { registration_node_id: registrationNodeId },
        body: data
      }
    );
    return response.json();
  }

  static async withdrawRegistration(registrationId: number, registrationNodeId: number): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}/withdraw`,
      {
        method: "PATCH",
        query: { registration_node_id: registrationNodeId }
      }
    );
    return response.json();
  }

  static async restoreRegistration(registrationId: number, registrationNodeId: number): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}/restore`,
      {
        method: "PATCH",
        query: { registration_node_id: registrationNodeId }
      }
    );
    return response.json();
  }

  static async deleteRegistration(registrationId: number, registrationNodeId: number): Promise<void> {
    await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}`, {
      method: "DELETE",
      query: { registration_node_id: registrationNodeId }
    });
  }

  static async bulkApproveRegistrations(
    tournamentId: number,
    registrationNodeId: number,
    registrationIds: number[]
  ): Promise<{ approved: number; skipped: number }> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registrations/bulk-approve`,
      {
        method: "POST",
        query: { registration_node_id: registrationNodeId },
        body: { registration_ids: registrationIds }
      }
    );
    return response.json();
  }

  // -- Balancer status management ------------------------------------------

  static async setBalancerStatus(
    registrationId: number,
    registrationNodeId: number,
    balancerStatus: BalancerStatus,
    excludeReason?: string | null
  ): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}/balancer-status`,
      {
        method: "PATCH",
        query: { registration_node_id: registrationNodeId },
        body: { balancer_status: balancerStatus, exclude_reason: excludeReason ?? null }
      }
    );
    return response.json();
  }

  static async bulkAddToBalancer(
    tournamentId: number,
    registrationNodeId: number,
    registrationIds: number[]
  ): Promise<{ updated: number; skipped: number }> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registrations/bulk-add-to-balancer`,
      {
        method: "POST",
        query: { registration_node_id: registrationNodeId },
        body: { registration_ids: registrationIds }
      }
    );
    return response.json();
  }

  static async previewRegistrationRankAutofill(
    tournamentId: number,
    registrationNodeId: number,
    data: RegistrationRankAutofillRequest = {}
  ): Promise<RegistrationRankAutofillResponse> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registrations/rank-autofill/preview`,
      {
        method: "POST",
        query: { registration_node_id: registrationNodeId },
        body: data
      }
    );
    return response.json();
  }

  static async applyRegistrationRankAutofill(
    tournamentId: number,
    registrationNodeId: number,
    data: RegistrationRankAutofillRequest = {}
  ): Promise<RegistrationRankAutofillResponse> {
    const response = await apiFetch(`/api/v1/admin/balancer/tournaments/${tournamentId}/registrations/rank-autofill/apply`,
      {
        method: "POST",
        query: { registration_node_id: registrationNodeId },
        body: data
      }
    );
    return response.json();
  }

  /** One game's balancer rank history of a user in a workspace: another game's ranks are never returned. */
  static async getUserBalancerRankHistory(
    userId: number,
    workspaceId: number,
    discipline: string
  ): Promise<BalancerRegistrationRankHistoryEntry[]> {
    const response = await apiFetch(`/api/v1/admin/balancer/users/${userId}/registration-rank-history`,
      {
        query: { workspace_id: workspaceId, discipline }
      }
    );
    const data = await response.json();
    return data.entries ?? [];
  }

  // -- Check-in management -------------------------------------------------

  static async checkInRegistration(
    registrationId: number,
    registrationNodeId: number,
    checkedIn: boolean
  ): Promise<AdminRegistration> {
    const response = await apiFetch(`/api/v1/admin/balancer/registrations/${registrationId}/check-in`,
      {
        method: "PATCH",
        query: { registration_node_id: registrationNodeId },
        body: { checked_in: checkedIn }
      }
    );
    return response.json();
  }

  static async listCustomStatuses(workspaceId: number): Promise<BalancerCustomStatus[]> {
    const response = await apiFetch(`/api/v1/admin/ws/${workspaceId}/balancer-statuses`);
    return response.json();
  }

  static async listStatusCatalog(workspaceId: number): Promise<BalancerCustomStatus[]> {
    const response = await apiFetch(`/api/v1/admin/ws/${workspaceId}/balancer-statuses/catalog`
    );
    return response.json();
  }

  static async createCustomStatus(
    workspaceId: number,
    data: BalancerCustomStatusCreateInput
  ): Promise<BalancerCustomStatus> {
    const response = await apiFetch(`/api/v1/admin/ws/${workspaceId}/balancer-statuses/custom`,
      {
        method: "POST",
        body: data
      }
    );
    return response.json();
  }

  static async updateCustomStatus(
    workspaceId: number,
    statusId: number,
    data: BalancerCustomStatusUpdateInput
  ): Promise<BalancerCustomStatus> {
    const response = await apiFetch(`/api/v1/admin/ws/${workspaceId}/balancer-statuses/custom/${statusId}`,
      {
        method: "PATCH",
        body: data
      }
    );
    return response.json();
  }

  static async deleteCustomStatus(workspaceId: number, statusId: number): Promise<void> {
    await apiFetch(`/api/v1/admin/ws/${workspaceId}/balancer-statuses/custom/${statusId}`, {
      method: "DELETE"
    });
  }

  static async upsertBuiltinStatusOverride(
    workspaceId: number,
    scope: StatusScope,
    slug: string,
    data: BalancerCustomStatusUpdateInput
  ): Promise<BalancerCustomStatus> {
    const response = await apiFetch(`/api/v1/admin/ws/${workspaceId}/balancer-statuses/system/${scope}/${slug}`,
      {
        method: "PUT",
        body: data
      }
    );
    return response.json();
  }

  static async resetBuiltinStatusOverride(
    workspaceId: number,
    scope: StatusScope,
    slug: string
  ): Promise<void> {
    await apiFetch(`/api/v1/admin/ws/${workspaceId}/balancer-statuses/system/${scope}/${slug}`,
      {
        method: "DELETE"
      }
    );
  }
}
