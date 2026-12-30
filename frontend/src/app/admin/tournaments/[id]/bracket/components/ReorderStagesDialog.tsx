import { Fragment } from "react";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import type { Advance, ReorderPlan, StageChain, StageDrop } from "@/lib/flow/stageOrder";
import type { Stage } from "@/types/tournament.types";

export type StageMove = {
  drop: StageDrop;
  moved: Stage;
  plan: Extract<ReorderPlan, { kind: "rewire" }>;
  /** `snapshotOf` what the plan was made from. */
  seen: string;
  /** The flow was edited while the question was open: this plan replaces the one asked about. */
  replanned: boolean;
};

/** Asks before a drag that goes against the flow: what the stages' order is, what it becomes and who advances then. */
export function ReorderStagesDialog({
  move,
  pending,
  onConfirm,
  onCancel
}: Readonly<{ move: StageMove | null; pending: boolean; onConfirm: () => void; onCancel: () => void }>) {
  const t = useTranslations("adminBracket.list");

  const chain = ({ fed, waves }: StageChain, emphasised?: Stage) => (
    <>
      {fed ? t(waves[0][0].stage_type === "individual_swiss" ? "chainPlayers" : "chainTeams") : null}
      {waves.map((wave, depth) => (
        <Fragment key={wave[0].id}>
          {fed || depth > 0 ? " → " : null}
          {wave.map((stage, index) => (
            <Fragment key={stage.id}>
              {index > 0 ? ", " : null}
              {stage.id === emphasised?.id ? <strong className="font-semibold">{stage.name}</strong> : stage.name}
            </Fragment>
          ))}
        </Fragment>
      ))}
    </>
  );

  const advances = ({ stage, source, rule }: Advance): string => {
    const names = { stage: stage.name, source: source.name };
    if (rule.mode === "all") return t("advanceAll", names);
    if (rule.mode === "swiss_status") {
      return t(rule.swissStatus === "qualified" ? "advanceQualified" : "advanceEliminated", names);
    }
    const perGroup = rule.mode === "per_item_top" && source.items.length > 1;
    return t(perGroup ? "advancePerGroup" : "advanceTop", { ...names, n: rule.n });
  };

  return (
    <ConfirmDialog
      open={move !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      pending={pending}
      onConfirm={onConfirm}
      intent={{
        title: move
          ? t(move.plan.side === "before" ? "reorderBefore" : "reorderAfter", {
              name: move.moved.name,
              other: move.plan.neighbour.name
            })
          : "",
        description: move ? (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt>{t("chainNow")}</dt>
              <dd>{chain(move.plan.now)}</dd>
              <dt>{t("chainNext")}</dt>
              <dd className="text-foreground">{chain(move.plan.next, move.moved)}</dd>
            </dl>
            {move.replanned ? <p role="status">{t("replanned")}</p> : null}
            {move.plan.advance ? <p>{advances(move.plan.advance)}</p> : null}
          </div>
        ) : null,
        confirmLabel: t("reorderConfirm"),
        tone: "neutral"
      }}
    />
  );
}
