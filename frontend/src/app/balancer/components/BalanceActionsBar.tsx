import { Camera, Check, Copy, Download, Gauge, MoreHorizontal, Upload } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

export type BalanceActionsBarProps = {
  isSavePending: boolean;
  isExportPending: boolean;
  /** The balance on screen is exactly the persisted one — nothing new to save. */
  isBalanceSaved: boolean;
  /** That persisted balance is already exported to tournament teams. */
  isBalanceExported: boolean;
  /** A saved balance exists whose ranks can be pushed onto the exported players. */
  canExportRanks: boolean;
  isExportRanksPending: boolean;
  onSaveBalance: () => void;
  onExportBalance: () => void;
  onExportRanks: () => void;
  onDownloadJson: () => void;
  onCopyNames: () => void;
  onScreenshot: () => void;
};

/**
 * What to do with the balance on screen. One filled button at a time: Save while there is something to save, then the
 * export that turns it into teams. Running the balancer again is the top bar's button and has no twin here.
 */
export function BalanceActionsBar({
  isSavePending,
  isExportPending,
  isBalanceSaved,
  isBalanceExported,
  canExportRanks,
  isExportRanksPending,
  onSaveBalance,
  onExportBalance,
  onExportRanks,
  onDownloadJson,
  onCopyNames,
  onScreenshot
}: Readonly<BalanceActionsBarProps>) {
  const t = useTranslations("balancerTool.actions");
  const exportLabel = isBalanceExported ? t("exported") : t("export");

  return (
    // Wraps within itself too: with the player's card drawn out on a 1024px screen this column is narrower than the three.
    <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        size="sm"
        variant={isBalanceSaved ? "outline" : "default"}
        onClick={onSaveBalance}
        title={isBalanceSaved ? t("savedHint") : undefined}
        disabled={isBalanceSaved || isSavePending || isExportPending}
      >
        {isSavePending ? <Spinner /> : <Check aria-hidden />}
        {isBalanceSaved ? t("saved") : t("save")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={isBalanceSaved && !isBalanceExported ? "default" : "outline"}
        onClick={onExportBalance}
        title={isBalanceExported ? t("exportedHint") : undefined}
        aria-label={exportLabel}
        disabled={isBalanceExported || isExportPending || isSavePending}
      >
        {isExportPending ? <Spinner /> : <Upload aria-hidden />}
        {isBalanceExported ? (
          exportLabel
        ) : (
          <>
            <span className="@[56rem]/balance:hidden">{t("exportShort")}</span>
            <span className="hidden @[56rem]/balance:inline">{exportLabel}</span>
          </>
        )}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="icon-toolbar" title={t("advanced")} aria-label={t("advanced")}>
            {isExportRanksPending ? <Spinner /> : <MoreHorizontal aria-hidden />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuItem
            onSelect={onExportRanks}
            disabled={!canExportRanks || isExportRanksPending || isExportPending || isSavePending}
          >
            <Gauge aria-hidden />
            <div>
              <div>{t("exportRanks")}</div>
              <div className="text-label text-[color:var(--aqt-fg-dim)]">{t("exportRanksHint")}</div>
            </div>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onCopyNames}>
            <Copy aria-hidden />
            {t("copyNames")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onScreenshot}>
            <Camera aria-hidden />
            {t("saveImage")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onDownloadJson}>
            <Download aria-hidden />
            {t("downloadJson")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
