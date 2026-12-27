"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import {
  AlertTriangle,
  Download,
  FolderInput,
  MoreHorizontal,
  SlidersHorizontal,
  Sparkles,
  WandSparkles,
  type LucideIcon
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { useFilePicker } from "@/components/ui/file-button";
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
import { MUTED_BUTTON_CLASS } from "@/components/balancer/balancer-page-helpers";
import { cn } from "@/lib/utils";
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
  /** The formation's status and moves, right after the tournament's name. */
  phase?: ReactNode;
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

/** A tool of the header is its icon on any usual screen; its name is in the title, and in the row on a very wide one. */
const TOOL_BUTTON_CLASS = cn(MUTED_BUTTON_CLASS, "px-2.25");
const TOOL_LABEL_CLASS = "sr-only min-[2560px]:not-sr-only";

export function PresetRunPanel({
  tournamentId,
  phase,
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
  const jsonPicker = useFilePicker({
    accept: "application/json",
    disabled: isImportPending,
    onFiles: ([file]) => onImportBalance(file!)
  });
  const autofillHref = `/admin/tournaments/${tournamentId}/registration/rank-autofill`;

  /* eslint-disable react-hooks/set-state-in-effect -- The portal target is outside this client component and is only available after hydration. */
  useEffect(() => {
    setHeaderSlot(document.getElementById("balancer-header-slot"));
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const presetName = (preset: string) => {
    // A server preset the catalog does not name reads as its key.
    const key = `presets.${preset}` as "presets.DEFAULT";
    return t.has(key) ? t(key) : preset;
  };
  const exportItems = (
    <>
      <DropdownMenuLabel>{t("run.exportPlayers")}</DropdownMenuLabel>
      <DropdownMenuItem disabled={isExportPlayersPending} onSelect={() => onExportPlayers("owt-1", includePrivate)}>
        <div>
          <div>{t("run.fullSnapshot")}</div>
          <div className="text-xs text-[color:var(--aqt-fg-dim)]">{t("run.fullSnapshotHint")}</div>
        </div>
      </DropdownMenuItem>
      <DropdownMenuItem disabled={isExportPlayersPending} onSelect={() => onExportPlayers("xv-1", false)}>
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
    </>
  );

  const headerControls = (
    <>
      {phase}
      <div className="hidden grow lg:block" />
      {/* The switch beside it counts the wrong ones, the pool's filters the rest: on a short row the four go first. */}
      <div
        className={cn(
          "hidden shrink-0 items-center gap-1.5 md:flex",
          invalidPlayerCount > 0 && "lg:max-[1280px]:hidden"
        )}
      >
        {counters.map((counter) => (
          <WorkspaceCounter key={counter.label} label={counter.label} value={counter.value} icon={counter.icon} />
        ))}
      </div>
      <div className="flex max-w-full items-center gap-2 max-sm:w-full max-lg:flex-wrap lg:shrink-0">
        {invalidPlayerCount > 0 ? (
          <label
            title={t("run.skipInvalid", { count: invalidPlayerCount })}
            className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-400/25 bg-amber-400/[0.06] px-2.5 text-caption text-amber-100/82"
          >
            <Switch
              checked={excludeInvalidPlayers}
              onCheckedChange={onExcludeInvalidPlayersChange}
              className="data-[state=checked]:bg-[color:var(--aqt-amber)]"
            />
            <span className="min-[2560px]:not-sr-only sr-only">{t("run.skipInvalid", { count: invalidPlayerCount })}</span>
            <span aria-hidden className="flex items-center gap-1 tabular-nums min-[2560px]:hidden">
              <AlertTriangle className="size-3.5" />
              {invalidPlayerCount}
            </span>
          </label>
        ) : null}
        <Select value={selectedPreset} onValueChange={onSelectPreset}>
          <SelectTrigger size="sm" aria-label={t("run.presetPlaceholder")} className="w-32 max-sm:min-w-0 max-sm:flex-1 max-sm:basis-24 min-[1200px]:w-42">
            <SelectValue placeholder={t("run.presetPlaceholder")}>{presetName(selectedPreset)}</SelectValue>
          </SelectTrigger>
          <SelectContent className="max-w-80">
            {presetOptions.map((preset) => {
              const hintKey = `presetHints.${preset}` as "presetHints.DEFAULT";
              return (
                <SelectItem key={preset} value={preset}>
                  <div>{presetName(preset)}</div>
                  {t.has(hintKey) ? (
                    <div className="text-label text-[color:var(--aqt-fg-dim)]">{t(hintKey)}</div>
                  ) : null}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenSettings}
          title={t("run.settings")}
          className={cn(TOOL_BUTTON_CLASS, "min-[1600px]:px-3")}
        >
          <SlidersHorizontal className="size-3.5" aria-hidden />
          <span className="sr-only min-[1600px]:not-sr-only">{t("run.settings")}</span>
          {settingsDirty ? "*" : ""}
        </Button>
        <Button onClick={onRunBalance} disabled={!canRunBalance} size="sm">
          {isRunPending ? <Spinner className="size-3.5" /> : <Sparkles className="size-3.5" aria-hidden />}
          {t("run.runBalance")}
        </Button>
        {/* Preparing the pool, not running it: three icons after a rule, one menu where the row is short. */}
        <div className="flex items-center gap-2 border-l border-[color:var(--aqt-border-2)] pl-3 max-[1200px]:hidden">
          <Button asChild variant="outline" size="sm" className={TOOL_BUTTON_CLASS}>
            <Link href={autofillHref} title={tTopBar("autofill")}>
              <WandSparkles className="size-3.5" aria-hidden />
              <span className={TOOL_LABEL_CLASS}>{tTopBar("autofill")}</span>
            </Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={jsonPicker.open}
            disabled={isImportPending}
            title={t("run.loadJsonHint")}
            className={TOOL_BUTTON_CLASS}
          >
            {isImportPending ? <Spinner className="size-3.5" /> : <FolderInput className="size-3.5" aria-hidden />}
            <span className={TOOL_LABEL_CLASS}>{t("run.loadJson")}</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isExportPlayersPending}
                className={TOOL_BUTTON_CLASS}
                title={t("run.exportPlayers")}
              >
                {isExportPlayersPending ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <Download className="size-3.5" aria-hidden />
                )}
                <span className={TOOL_LABEL_CLASS}>{t("run.exportPlayers")}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              {exportItems}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-toolbar"
              title={t("run.tools")}
              aria-label={t("run.tools")}
              className={cn(MUTED_BUTTON_CLASS, "min-[1200px]:hidden")}
            >
              {isImportPending || isExportPlayersPending ? (
                <Spinner className="size-3.5" />
              ) : (
                <MoreHorizontal className="size-3.5" aria-hidden />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuItem asChild>
              <Link href={autofillHref}>
                <WandSparkles className="size-4" aria-hidden />
                {tTopBar("autofill")}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={isImportPending} onSelect={jsonPicker.open} title={t("run.loadJsonHint")}>
              <FolderInput className="size-4" aria-hidden />
              {t("run.loadJson")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {exportItems}
          </DropdownMenuContent>
        </DropdownMenu>
        {jsonPicker.input}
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
