"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { Download, FolderInput, SlidersHorizontal, Sparkles, WandSparkles, type LucideIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { FileButton } from "@/components/ui/file-button";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@craazzzyyfoxx/admin-kit/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import type { BalancerPlayerExportFormat } from "@/types/balancer-admin.types";
import { TOOLBAR_BUTTON_CLASS } from "@/components/balancer/balancer-page-helpers";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { WorkspaceCounter } from "./WorkspaceCounter";
import type { JobStatus } from "./useBalancerJob";

type CounterItem = {
  label: string;
  value: number;
  icon: LucideIcon;
};

type PresetRunPanelProps = {
  tournamentId: number;
  counters: CounterItem[];
  presetOptions: string[];
  selectedPreset: string;
  onSelectPreset: (preset: string) => void;
  invalidPlayerCount: number;
  excludeInvalidPlayers: boolean;
  onExcludeInvalidPlayersChange: (value: boolean) => void;
  onOpenSettings: () => void;
  settingsDirty: boolean;
  canRunBalance: boolean;
  onRunBalance: () => void;
  isRunPending: boolean;
  onImportBalance: (file: File) => void;
  isImportPending: boolean;
  onExportPlayers: (format: BalancerPlayerExportFormat, includePrivate: boolean) => void;
  isExportPlayersPending: boolean;
  jobStatus: JobStatus | null;
  jobMessage: string | null;
  jobProgress: number | null;
};

const FILE_LABEL_CLASS = "sm:max-xl:hidden";

export function PresetRunPanel({
  tournamentId,
  counters,
  presetOptions,
  selectedPreset,
  onSelectPreset,
  invalidPlayerCount,
  excludeInvalidPlayers,
  onExcludeInvalidPlayersChange,
  onOpenSettings,
  settingsDirty,
  canRunBalance,
  onRunBalance,
  isRunPending,
  onImportBalance,
  isImportPending,
  onExportPlayers,
  isExportPlayersPending,
  jobStatus,
  jobMessage,
  jobProgress
}: Readonly<PresetRunPanelProps>) {
  const t = useTranslations("balancerTool.page");
  const tTopBar = useTranslations("balancerTool.topBar");
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const [includePrivate, setIncludePrivate] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect -- The portal target is outside this client component and is only available after hydration. */
  useEffect(() => {
    setHeaderSlot(document.getElementById("balancer-header-slot"));
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const headerControls = (
    <>
      <div className="hidden shrink-0 items-center gap-1.5 md:flex">
        {counters.map((counter) => (
          <WorkspaceCounter key={counter.label} label={counter.label} value={counter.value} icon={counter.icon} />
        ))}
      </div>
      <div className="flex max-w-full grow flex-wrap items-center gap-2">
        <Button
          onClick={onRunBalance}
          disabled={!canRunBalance}
          size="sm"
          className="rounded-lg bg-primary px-3 text-primary-foreground hover:bg-primary/90"
        >
          {isRunPending ? <Spinner className="size-3.5" /> : <Sparkles className="size-3.5" aria-hidden />}
          {t("run.runBalance")}
        </Button>
        <div className="min-w-[140px] sm:w-[170px]">
          <Select value={selectedPreset} onValueChange={onSelectPreset}>
            <SelectTrigger size="sm" aria-label={t("run.presetPlaceholder")}>
              <SelectValue placeholder={t("run.presetPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {presetOptions.map((preset) => {
                // A server preset the catalog does not name reads as its key.
                const presetKey = `presets.${preset}` as "presets.DEFAULT";
                return (
                  <SelectItem key={preset} value={preset}>
                    {t.has(presetKey) ? t(presetKey) : preset}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onOpenSettings} className={TOOLBAR_BUTTON_CLASS}>
          <SlidersHorizontal className="size-3.5" />
          {t("run.settings")}
          {settingsDirty ? "*" : ""}
        </Button>
        {invalidPlayerCount > 0 ? (
          <div className="flex h-8 items-center gap-2 rounded-lg border border-amber-400/25 bg-amber-400/[0.06] px-2.5">
            <Switch
              id="exclude-invalid"
              checked={excludeInvalidPlayers}
              onCheckedChange={onExcludeInvalidPlayersChange}
              className="data-[state=checked]:bg-[color:var(--aqt-amber)]"
            />
            <label htmlFor="exclude-invalid" className="cursor-pointer whitespace-nowrap text-xs text-amber-100/82">
              {t("run.skipInvalid", { count: invalidPlayerCount })}
            </label>
          </div>
        ) : null}
        {/* Between 640 and 1280px the three below are their icons, so the row stays one; the name is in the label. */}
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <Button asChild variant="outline" size="sm" className={TOOLBAR_BUTTON_CLASS}>
            <Link
              href={`/admin/tournaments/${tournamentId}/registration/rank-autofill`}
              title={tTopBar("autofill")}
              aria-label={tTopBar("autofill")}
            >
              <WandSparkles className="size-3.5" aria-hidden />
              <span className={FILE_LABEL_CLASS}>{tTopBar("autofill")}</span>
            </Link>
          </Button>
          <FileButton
            accept="application/json"
            variant="outline"
            size="sm"
            onFiles={([file]) => onImportBalance(file)}
            disabled={isImportPending}
            title={t("run.loadJsonHint")}
            aria-label={t("run.loadJson")}
            className={TOOLBAR_BUTTON_CLASS}
          >
            {isImportPending ? <Spinner className="size-3.5" /> : <FolderInput className="size-3.5" />}
            <span className={FILE_LABEL_CLASS}>{t("run.loadJson")}</span>
          </FileButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isExportPlayersPending}
                className={TOOLBAR_BUTTON_CLASS}
                aria-label={t("run.exportPlayers")}
                title={t("run.exportPlayers")}
              >
                {isExportPlayersPending ? <Spinner className="size-3.5" /> : <Download className="size-3.5" />}
                <span className={FILE_LABEL_CLASS}>{t("run.exportPlayers")}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuLabel>{t("run.exportPlayers")}</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => onExportPlayers("owt-1", includePrivate)}>
                <div>
                  <div>{t("run.fullSnapshot")}</div>
                  <div className="text-xs text-[color:var(--aqt-fg-dim)]">{t("run.fullSnapshotHint")}</div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onExportPlayers("xv-1", false)}>
                <div>
                  <div>{t("run.solverInput")}</div>
                  <div className="text-xs text-[color:var(--aqt-fg-dim)]">{t("run.solverInputHint")}</div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={includePrivate}
                onCheckedChange={(checked) => setIncludePrivate(checked === true)}
                // Kept open so the choice and the export are one interaction.
                onSelect={(event) => event.preventDefault()}
              >
                <span className="text-xs">{t("run.includePrivate")}</span>
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </>
  );

  return (
    <>
      {headerSlot ? createPortal(headerControls, headerSlot) : null}

      {jobStatus === "failed" ? (
        <Alert tone="danger">
          <AlertTitle>{t("job.failed")}</AlertTitle>
          {jobMessage ? <AlertDescription>{jobMessage}</AlertDescription> : null}
        </Alert>
      ) : jobStatus ? (
        <Card className="px-3 py-2">
          <div className="rounded-lg border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium text-[color:var(--aqt-fg)]">{t("run.job")}</div>
                {jobMessage ? <div className="text-xs text-[color:var(--aqt-fg-dim)]">{jobMessage}</div> : null}
              </div>
              <Badge
                shape="pill"
                tone={jobStatus === "succeeded" ? "success" : "neutral"}
                className="px-2.5 py-1 capitalize"
              >
                {t(`job.status.${jobStatus}`)}
              </Badge>
            </div>
            {jobProgress !== null ? (
              <Progress value={jobProgress} aria-label={t("job.running")} className="mt-2.5" />
            ) : null}
          </div>
        </Card>
      ) : null}
    </>
  );
}
