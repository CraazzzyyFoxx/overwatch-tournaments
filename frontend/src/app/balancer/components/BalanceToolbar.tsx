import { useTranslations } from "next-intl";

import type { BalanceVariant } from "@/components/balancer/workspace-helpers";

import { BalanceActionsBar, type BalanceActionsBarProps } from "./BalanceActionsBar";
import { BalanceStatsRow } from "./BalanceStatsRow";
import { VariantSelector } from "./VariantSelector";

/**
 * Everything about the balance over its teams, in two lines: which one it is and what to do with it, then how good it
 * is. The teams below keep the rest of the window.
 */
export function BalanceToolbar({
  variants,
  activeVariant,
  onSelectVariant,
  onDeleteVariant,
  ...actions
}: Readonly<
  BalanceActionsBarProps & {
    variants: BalanceVariant[];
    activeVariant: BalanceVariant;
    onSelectVariant: (id: string) => void;
    onDeleteVariant: (id: string) => void;
  }
>) {
  const t = useTranslations("balancerTool.page");

  return (
    <section aria-label={t("balance")} className="@container/balance space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <VariantSelector
          variants={variants}
          activeVariantId={activeVariant.id}
          onSelectVariant={onSelectVariant}
          onDeleteVariant={onDeleteVariant}
        />
        <BalanceActionsBar {...actions} />
      </div>
      <BalanceStatsRow payload={activeVariant.payload} edited={activeVariant.dirty === true} />
    </section>
  );
}
