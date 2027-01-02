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
  // The chips that are there only sometimes: with them the commands give way earlier.
  const hasLongStats =
    (activeVariantStats?.unbalanced_count ?? 0) > 0 || (activeVariantStats?.sub_role_collision_count ?? 0) > 0;
  // Whichever of the two is left to do is filled and never loses its words; the other folds to its icon.
  const isExportNext = isBalanceSaved && !isBalanceExported;
  const exportLabel = isBalanceExported ? t("exported") : t("export");
  return (
    // One line at every width: the figures shorten (`BalanceStatsRow`), then the commands.
    <div className="@container/actions flex items-center gap-x-4 whitespace-nowrap p-2.5">
      <BalanceStatsRow stats={activeVariantStats} teams={activeVariant?.payload.teams ?? []} />

      <div className="ml-auto flex shrink-0 items-center gap-2 @max-[45.5rem]/actions:gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          // The narrowest phone leaves it to the same command in the top bar.
          className={cn(
            MUTED_BUTTON_CLASS,
            "@max-[24rem]/actions:hidden",
            hasLongStats ? "@max-[75rem]/actions:px-2.25" : "@max-[68.5rem]/actions:px-2.25"
          )}
          onClick={onRunBalance}
          disabled={!canRunBalance || isExportPending}
          title={t("regenerate")}
        >
          <Sparkles aria-hidden="true" />
          <span className={hasLongStats ? "@max-[75rem]/actions:sr-only" : "@max-[68.5rem]/actions:sr-only"}>
            {t("regenerate")}
          </span>
        </Button>
        {/* One filled button at a time: what is left to do with this balance. */}
        <Button
          type="button"
          variant={isBalanceSaved ? "outline" : "default"}
          size="sm"
          className={cn(isBalanceSaved && "@max-[45.5rem]/actions:px-2.25")}
          onClick={onSaveBalance}
          title={isBalanceSaved ? t("savedHint") : undefined}
          disabled={!activeVariant || isBalanceSaved || isSavePending || isExportPending}
        >
          {isSavePending ? <Spinner /> : <Check aria-hidden="true" />}
          <span className={cn(isBalanceSaved && "@max-[45.5rem]/actions:sr-only")}>
            {isBalanceSaved ? t("saved") : t("save")}
          </span>
        </Button>
        <Button
          type="button"
          variant={isExportNext ? "default" : "outline"}
          size="sm"
          className={cn(!isExportNext && "@max-[45.5rem]/actions:px-2.25")}
          onClick={onExportBalance}
          title={isBalanceExported ? t("exportedHint") : t("export")}
          disabled={!activeVariant || isBalanceExported || isExportPending || isSavePending}
        >
          {isExportPending ? <Spinner /> : <Upload aria-hidden="true" />}
          <span className="@max-[52.5rem]/actions:sr-only">{exportLabel}</span>
          <span
            aria-hidden
            className={cn("hidden @max-[52.5rem]/actions:inline", !isExportNext && "@max-[45.5rem]/actions:hidden")}
          >
            {isBalanceExported ? exportLabel : t("exportShort")}
          </span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(MUTED_BUTTON_CLASS, "@max-[93.5rem]/actions:px-2.25")}
              disabled={!activeVariant}
              title={t("advanced")}
            >
              {isExportRanksPending ? <Spinner /> : <MoreHorizontal aria-hidden="true" />}
              <span className="@max-[93.5rem]/actions:sr-only">{t("advanced")}</span>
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
