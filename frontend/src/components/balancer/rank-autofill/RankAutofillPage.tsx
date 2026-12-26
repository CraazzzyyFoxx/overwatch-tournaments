"use client";

import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import adminService from "@/services/admin.service";

import {
  defaultRankAutofillStages,
  moveStageBySource,
  setStageEnabled,
  setStageLookback,
  setStageOwValue
} from "./rank-autofill-stages";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { cn } from "@/lib/utils";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import balancerAdminService from "@/services/balancer-admin.service";
import type {
  RegistrationRankAutofillRequest,
  RegistrationRankAutofillResponse
} from "@/types/balancer-admin.types";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

import { RankAutofillPreviewTables } from "./_components/RankAutofillPreviewTables";
import { RankAutofillStageList } from "./_components/RankAutofillStageList";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(handle);
  }, [value, delay]);
  return debounced;
}

// D25: rendered by both the hub sub-route (tournament from the path) and the
// legacy balancer route (tournament from the ?tournament query) until T14.
// The registration node (`?node=`) names whose entries are filled.
export default function RankAutofillPage({
  tournamentId,
  registrationNodeId
}: Readonly<{ tournamentId: number | null; registrationNodeId: number | null }>) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const tournamentQuery = useQuery({
    queryKey: adminQueryKeys.tournament(tournamentId),
    queryFn: () => adminService.getTournament(tournamentId!),
    enabled: tournamentId !== null
  });

  const [stages, setStages] = useState(() => defaultRankAutofillStages());
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [addToBalancer, setAddToBalancer] = useState(false);
  const [allowPartial, setAllowPartial] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [chainOpen, setChainOpen] = useState(true);
  const [search, setSearch] = useState("");
  const [mismatchOnly, setMismatchOnly] = useState(false);

  const previewRequest = useMemo<RegistrationRankAutofillRequest>(
    () => ({
      overwrite_existing: overwriteExisting,
      add_to_balancer: addToBalancer,
      allow_partial: allowPartial,
      stages
    }),
    [overwriteExisting, addToBalancer, allowPartial, stages]
  );
  // Debounce so dragging / typing the lookback inputs doesn't fire a preview per keystroke.
  const debouncedRequest = useDebouncedValue(previewRequest, 300);

  const previewQuery = useQuery({
    queryKey: balancerQueryKeys.rankAutofillPreview(tournamentId, registrationNodeId, debouncedRequest),
    queryFn: () =>
      balancerAdminService.previewRegistrationRankAutofill(
        tournamentId as number,
        registrationNodeId as number,
        debouncedRequest
      ),
    enabled: tournamentId !== null && registrationNodeId !== null,
    placeholderData: keepPreviousData
  });

  // Pre-select the actionable players whenever a fresh preview arrives. Done as a render-time
  // sync (guarded by a stored reference) rather than an effect, per the React "adjusting state
  // when data changes" pattern — avoids cascading renders.
  const [syncedPreview, setSyncedPreview] = useState<RegistrationRankAutofillResponse>();
  if (previewQuery.data && previewQuery.data !== syncedPreview) {
    setSyncedPreview(previewQuery.data);
    setSelectedIds(
      new Set(
        previewQuery.data.players
          .filter((player) => player.status === "will_update")
          .map((player) => player.registration_id)
      )
    );
  }

  const applyMutation = useMutation({
    mutationFn: () => {
      if (!tournamentId || registrationNodeId === null) {
        throw new Error(t("rankAutofill.noTournamentTitle"));
      }
      return balancerAdminService.applyRegistrationRankAutofill(tournamentId, registrationNodeId, {
        ...previewRequest,
        registration_ids: Array.from(selectedIds)
      });
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({
        queryKey: balancerQueryKeys.registrations(tournamentId, registrationNodeId)
      });
      await previewQuery.refetch();
      notify.success(t("rankAutofill.successTitle"), {
        description:
          t("rankAutofill.successDescription", {
            applied: result.applied_registrations,
            roles: result.role_updates,
            skipped: result.skipped_registrations
          }) +
          (result.balancer_additions > 0
            ? t("rankAutofill.successBalancerSuffix", { count: result.balancer_additions })
            : "")
      });
    },
    onError: (error: unknown) => notify.apiError(error, { title: t("rankAutofill.errorTitle") })
  });

  const handleToggleStage = (source: Parameters<typeof setStageEnabled>[1], enabled: boolean) =>
    setStages((current) => setStageEnabled(current, source, enabled));
  const handleReorderStage = (
    activeSource: Parameters<typeof moveStageBySource>[1],
    overSource: Parameters<typeof moveStageBySource>[2]
  ) => setStages((current) => moveStageBySource(current, activeSource, overSource));
  const handleLookbackChange = (
    source: Parameters<typeof setStageLookback>[1],
    value: number | null
  ) => setStages((current) => setStageLookback(current, source, value));

  const handleTogglePlayer = (registrationId: number, checked: boolean) =>
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(registrationId);
      } else {
        next.delete(registrationId);
      }
      return next;
    });

  // Toggle the currently-visible (filtered) actionable players, preserving any selection outside
  // the current filter.
  const handleToggleAll = (checked: boolean, ids: number[]) =>
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }
      return next;
    });

  if (!tournamentId) {
    return (
      <Alert>
        <AlertTitle>{t("rankAutofill.noTournamentTitle")}</AlertTitle>
        <AlertDescription>{t("rankAutofill.noTournamentDescription")}</AlertDescription>
      </Alert>
    );
  }

  const preview = previewQuery.data;
  const stats = preview
    ? [
        { label: t("rankAutofill.stats.players"), value: preview.total_registrations, color: "" },
        {
          label: t("rankAutofill.stats.update"),
          value: preview.updatable_registrations,
          color: TONE_TEXT.success
        },
        {
          label: t("rankAutofill.stats.ranks"),
          value: preview.role_updates,
          color: TONE_TEXT.success
        },
        {
          label: t("rankAutofill.stats.toBalancer"),
          value: preview.balancer_additions,
          color: TONE_TEXT.info
        },
        {
          label: t("rankAutofill.stats.unverified"),
          value: preview.unverified_registrations,
          color: preview.unverified_registrations > 0 ? TONE_TEXT.warning : ""
        },
        {
          label: t("rankAutofill.stats.skipped"),
          value: preview.skipped_registrations,
          color: preview.skipped_registrations > 0 ? TONE_TEXT.warning : ""
        }
      ]
    : [];

  const applyDisabled =
    applyMutation.isPending || previewQuery.isFetching || selectedIds.size === 0;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardTitle>{t("rankAutofill.chainTitle")}</CardTitle>
              <CardDescription>{t("rankAutofill.chainDescription")}</CardDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0 rounded-lg border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] text-[color:var(--aqt-fg-muted)] hover:bg-[color:var(--aqt-overlay-3)] hover:text-[color:var(--aqt-fg)]"
              onClick={() => setChainOpen((open) => !open)}
              aria-label={t("rankAutofill.toggleChainAria")}
              aria-expanded={chainOpen}
            >
              {chainOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </Button>
          </div>
        </CardHeader>
        {chainOpen && (
          <CardContent className="flex flex-col gap-4">
            <RankAutofillStageList
              stages={stages}
              disabled={applyMutation.isPending}
              onReorder={handleReorderStage}
              onToggle={handleToggleStage}
              onLookbackChange={handleLookbackChange}
              onOwValueChange={(value) => setStages((current) => setStageOwValue(current, value))}
            />

            <div className="flex flex-wrap items-center gap-4 border-t border-[color:var(--aqt-border-2)] pt-3">
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={overwriteExisting}
                  onCheckedChange={(checked) => setOverwriteExisting(checked === true)}
                  disabled={applyMutation.isPending}
                  aria-label={t("rankAutofill.overwriteAria")}
                />
                <span className="text-xs text-[color:var(--aqt-fg-muted)] select-none">
                  {t("rankAutofill.overwrite")}
                </span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={addToBalancer}
                  onCheckedChange={(checked) => setAddToBalancer(checked === true)}
                  disabled={applyMutation.isPending}
                  aria-label={t("rankAutofill.addToBalancerAria")}
                />
                <span className="text-xs text-[color:var(--aqt-fg-muted)] select-none">
                  {t("rankAutofill.addToBalancer")}
                </span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={allowPartial}
                  onCheckedChange={(checked) => setAllowPartial(checked === true)}
                  disabled={applyMutation.isPending}
                  aria-label={t("rankAutofill.allowPartialAria")}
                />
                <span className="text-xs text-[color:var(--aqt-fg-muted)] select-none">
                  {t("rankAutofill.allowPartial")}
                </span>
              </label>
              {previewQuery.isFetching && (
                <div className="ml-auto flex items-center gap-1.5 text-xs text-[color:var(--aqt-fg-dim)]">
                  <Spinner className="size-3" />
                  {t("rankAutofill.previewUpdating")}
                </div>
              )}
            </div>
          </CardContent>
        )}
      </Card>

      <Card className="flex min-h-0 flex-1 flex-col">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>{t("rankAutofill.previewTitle")}</CardTitle>
            <CardDescription>{t("rankAutofill.previewDescription")}</CardDescription>
          </div>
          {preview && (
            <div className="flex shrink-0 items-center divide-x divide-[color:var(--aqt-border)] rounded-lg border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-overlay-2)]">
              {stats.map(({ label, value, color }) => (
                <div key={label} className="px-3 py-2 text-center">
                  <div className={eyebrowClass("muted")}>{label}</div>
                  <div
                    className={cn(
                      "text-base font-semibold tabular-nums",
                      color || "text-[color:var(--aqt-fg)]"
                    )}
                  >
                    {value}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardHeader>
        <CardContent className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[180px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[color:var(--aqt-fg-dim)]" />
              <Input
                size="sm"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("rankAutofill.searchPlaceholder")}
                className="pl-8"
              />
            </div>
            <label className="flex cursor-pointer items-center gap-2">
              <Checkbox
                checked={mismatchOnly}
                onCheckedChange={(checked) => setMismatchOnly(checked === true)}
                aria-label={t("rankAutofill.mismatchOnlyAria")}
              />
              <span className="text-xs text-[color:var(--aqt-fg-muted)] select-none">
                {t("rankAutofill.mismatchOnly")}
              </span>
            </label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {previewQuery.isError ? (
              <Alert tone="danger">
                <AlertTitle>{t("rankAutofill.previewErrorTitle")}</AlertTitle>
                <AlertDescription>
                  {previewQuery.error instanceof Error
                    ? previewQuery.error.message
                    : t("rankAutofill.previewErrorGeneric")}
                </AlertDescription>
              </Alert>
            ) : (
              <RankAutofillPreviewTables
                discipline={tournamentQuery.data?.discipline}
                workspaceId={tournamentQuery.data?.workspace_id}
                preview={tournamentQuery.data ? previewQuery.data : undefined}
                loading={previewQuery.isFetching || tournamentQuery.isPending}
                search={search}
                mismatchOnly={mismatchOnly}
                selectedIds={selectedIds}
                onToggle={handleTogglePlayer}
                onToggleAll={handleToggleAll}
              />
            )}
          </div>
        </CardContent>
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[color:var(--aqt-border-2)] px-6 py-3">
          <span className="text-xs text-[color:var(--aqt-fg-dim)]">
            {t("rankAutofill.selectedCount", { count: selectedIds.size })}
          </span>
          <Button
            className="rounded-xl bg-primary text-primary-foreground hover:bg-primary/90"
            onClick={() => applyMutation.mutate()}
            disabled={applyDisabled}
          >
            {applyMutation.isPending ? (
              <Spinner className="mr-1.5" />
            ) : (
              <Check className="mr-1.5 h-4 w-4" />
            )}
            {t("rankAutofill.apply", { count: selectedIds.size })}
          </Button>
        </div>
      </Card>
    </div>
  );
}
