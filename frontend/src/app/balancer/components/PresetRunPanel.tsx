"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { Download, FolderInput, MoreHorizontal, SlidersHorizontal, Sparkles, WandSparkles } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useFilePicker } from "@/components/ui/file-button";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { BalancerPlayerExportFormat } from "@/types/balancer-admin.types";

import type { JobStatus } from "./useBalancerJob";

type PresetRunPanelProps = {
  tournamentId: number;
  /** What stands before the run controls in the top bar: the formation's own status. */
  leading?: ReactNode;
  presetOptions: string[];
  selectedPreset: string;
  onSelectPreset: (preset: string) => void;
  invalidPlayerCount: number;
  excludeInvalidPlayers: boolean;
  onExcludeInvalidPlayersChange: (value: boolean) => void;
  onOpenSettings: () => void;
  settingsDirty: boolean;
  /** A balance is on screen: its Save is the page's main action then, and running again is not. */
  hasBalance: boolean;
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

/**
 * The run controls, drawn into the tool's top bar: what an organizer presses while balancing stays in the open, the
 * once-a-tournament commands (files, rank autofill) are behind "More". A run shows as a line along the bar's foot, so
 * nothing below it moves; only a failed one takes a row of the page.
 */
export function PresetRunPanel({
  tournamentId,
  leading,
  presetOptions,
  selectedPreset,
  onSelectPreset,
  invalidPlayerCount,
  excludeInvalidPlayers,
  onExcludeInvalidPlayersChange,
  onOpenSettings,
  settingsDirty,
  hasBalance,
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
  const balanceFile = useFilePicker({
    accept: "application/json",
    disabled: isImportPending,
    onFiles: ([file]) => onImportBalance(file)
  });
  const isJobRunning = jobStatus === "queued" || jobStatus === "running";
  const settingsLabel = settingsDirty ? t("run.settingsDirty") : t("run.settings");

  /* eslint-disable react-hooks/set-state-in-effect -- The portal target is outside this client component and is only available after hydration. */
  useEffect(() => {
    setHeaderSlot(document.getElementById("balancer-header-slot"));
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const headerControls = (
    <>
      {leading}
      {invalidPlayerCount > 0 ? (
        <label
          htmlFor="exclude-invalid"
          className={cn("flex h-8 cursor-pointer items-center gap-2 whitespace-nowrap text-caption", TONE_TEXT.warning)}
        >
          <Switch
            id="exclude-invalid"
            size="sm"
            checked={excludeInvalidPlayers}
            onCheckedChange={onExcludeInvalidPlayersChange}
          />
          {t("run.skipInvalid", { count: invalidPlayerCount })}
        </label>
      ) : null}
      <Select value={selectedPreset} onValueChange={onSelectPreset}>
        <SelectTrigger size="sm" aria-label={t("run.presetPlaceholder")} className="w-40">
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
      <Button
        type="button"
        variant="outline"
        size="icon-toolbar"
        title={settingsLabel}
        aria-label={settingsLabel}
        onClick={onOpenSettings}
        className="relative"
      >
        <SlidersHorizontal aria-hidden />
        {settingsDirty ? <StatusDot tone="warning" className="absolute right-1 top-1" /> : null}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={hasBalance ? "outline" : "default"}
        onClick={onRunBalance}
        disabled={!canRunBalance}
      >
        {isRunPending || isJobRunning ? <Spinner /> : <Sparkles aria-hidden />}
        {t("run.runBalance")}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="icon-toolbar" title={t("run.more")} aria-label={t("run.more")}>
            {isImportPending || isExportPlayersPending ? <Spinner /> : <MoreHorizontal aria-hidden />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80">
          <DropdownMenuItem asChild>
            <Link href={`/admin/tournaments/${tournamentId}/registration/rank-autofill`}>
              <WandSparkles aria-hidden />
              {tTopBar("autofill")}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={balanceFile.open} disabled={isImportPending}>
            <FolderInput aria-hidden />
            <div>
              <div>{t("run.loadJson")}</div>
              <div className="text-label text-[color:var(--aqt-fg-dim)]">{t("run.loadJsonHint")}</div>
            </div>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t("run.exportPlayers")}</DropdownMenuLabel>
          <DropdownMenuItem
            onSelect={() => onExportPlayers("owt-1", includePrivate)}
            disabled={isExportPlayersPending}
          >
            <Download aria-hidden />
            <div>
              <div>{t("run.fullSnapshot")}</div>
              <div className="text-label text-[color:var(--aqt-fg-dim)]">{t("run.fullSnapshotHint")}</div>
            </div>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onExportPlayers("xv-1", false)} disabled={isExportPlayersPending}>
            <Download aria-hidden />
            <div>
              <div>{t("run.solverInput")}</div>
              <div className="text-label text-[color:var(--aqt-fg-dim)]">{t("run.solverInputHint")}</div>
            </div>
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem
            checked={includePrivate}
            onCheckedChange={(checked) => setIncludePrivate(checked === true)}
            // Kept open so the choice and the export are one interaction.
            onSelect={(event) => event.preventDefault()}
          >
            {t("run.includePrivate")}
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {isJobRunning ? (
        <Progress
          value={jobProgress}
          size="sm"
          aria-label={t("run.job")}
          className="absolute inset-x-0 bottom-0 rounded-none"
        />
      ) : null}
    </>
  );

  return (
    <>
      {balanceFile.input}
      {headerSlot ? createPortal(headerControls, headerSlot) : null}

      <p role="status" className="sr-only">
        {isJobRunning ? (jobMessage ?? t(`job.status.${jobStatus}`)) : ""}
      </p>
      {jobStatus === "failed" ? (
        <Alert tone="danger">
          <AlertDescription>{jobMessage ?? t("job.failed")}</AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}
