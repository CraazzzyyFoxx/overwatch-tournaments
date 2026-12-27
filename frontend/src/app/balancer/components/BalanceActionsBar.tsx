import {
  Camera,
  Check,
  Copy,
  Download,
  Gauge,
  MoreHorizontal,
  Sparkles,
  Upload
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { InternalBalancePayload } from "@/types/balancer-admin.types";
import { MUTED_BUTTON_CLASS } from "@/components/balancer/balancer-page-helpers";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { BalanceStatsRow, type VariantStats } from "./BalanceStatsRow";

type BalanceActionsBarProps = {
  activeVariantStats: VariantStats;
  activeVariant: { payload: InternalBalancePayload } | null;
  canRunBalance: boolean;
  isSavePending: boolean;
  isExportPending: boolean;
  /** Active variant is exactly the persisted balance — nothing new to save. */
  isBalanceSaved: boolean;
  /** That persisted balance is already exported to tournament teams. */
  isBalanceExported: boolean;
  /** A saved balance exists whose ranks can be pushed onto the exported players. */
  canExportRanks: boolean;
  isExportRanksPending: boolean;
  onRunBalance: () => void;
  onSaveBalance: () => void;
  onExportBalance: () => void;
  onExportRanks: () => void;
  onDownloadJson: () => void;
  onCopyNames: () => void;
  onScreenshot: () => void;
};

export function BalanceActionsBar({
  activeVariantStats,
  activeVariant,
  canRunBalance,
  isSavePending,
  isExportPending,
  isBalanceSaved,
  isBalanceExported,
  canExportRanks,
  isExportRanksPending,
  onRunBalance,
  onSaveBalance,
  onExportBalance,
  onExportRanks,
  onDownloadJson,
  onCopyNames,
  onScreenshot
}: Readonly<BalanceActionsBarProps>) {
  const t = useTranslations("balancerTool.actions");
  return (
    // Figures, then commands, each on a line of their own until both fit one: side by side they took three lines each.
    <div className="@container/actions flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 p-3">
      <BalanceStatsRow stats={activeVariantStats} />

      <div className="flex grow flex-wrap gap-2 @max-[40rem]/actions:gap-1.5 @max-[40rem]/actions:*:px-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={MUTED_BUTTON_CLASS}
          onClick={onRunBalance}
          disabled={!canRunBalance || isExportPending}
          title={t("regenerate")}
          aria-label={t("regenerate")}
        >
          <Sparkles aria-hidden="true" />
          <span className="@max-[30rem]/actions:hidden">{t("regenerate")}</span>
        </Button>
        {/* One filled button at a time: what is left to do with this balance. */}
        <Button
          type="button"
          variant={isBalanceSaved ? "outline" : "default"}
          size="sm"
          onClick={onSaveBalance}
          title={isBalanceSaved ? t("savedHint") : undefined}
          disabled={!activeVariant || isBalanceSaved || isSavePending || isExportPending}
        >
          {isSavePending ? <Spinner /> : <Check aria-hidden="true" />}
          {isBalanceSaved ? t("saved") : t("save")}
        </Button>
        <Button
          type="button"
          variant={isBalanceSaved && !isBalanceExported ? "default" : "outline"}
          size="sm"
          onClick={onExportBalance}
          title={isBalanceExported ? t("exportedHint") : undefined}
          disabled={!activeVariant || isBalanceExported || isExportPending || isSavePending}
        >
          {isExportPending ? <Spinner /> : <Upload aria-hidden="true" />}
          {isBalanceExported ? t("exported") : t("export")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(MUTED_BUTTON_CLASS, "ml-auto")}
              disabled={!activeVariant}
              title={t("advanced")}
              aria-label={t("advanced")}
            >
              {isExportRanksPending ? <Spinner /> : <MoreHorizontal aria-hidden="true" />}
              <span className="hidden @[42rem]/actions:inline">{t("advanced")}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuItem
              onSelect={onExportRanks}
              disabled={!canExportRanks || isExportRanksPending || isExportPending || isSavePending}
            >
              <Gauge className="h-4 w-4" aria-hidden="true" />
              <div>
                <div>{t("exportRanks")}</div>
                <div className="text-label text-[color:var(--aqt-fg-dim)]">{t("exportRanksHint")}</div>
              </div>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onDownloadJson}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {t("downloadJson")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onCopyNames}>
              <Copy className="h-4 w-4" aria-hidden="true" />
              {t("copyNames")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onScreenshot}>
              <Camera className="h-4 w-4" aria-hidden="true" />
              {t("saveImage")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
