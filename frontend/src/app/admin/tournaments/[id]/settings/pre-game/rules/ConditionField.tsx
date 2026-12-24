"use client";

import { useCallback, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { Filter, RotateCcw } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { GraphCanvasSkeleton } from "@/components/graph-canvas/GraphCanvasSkeleton";
import type { RuleLeafFieldsProps, RulePaletteGroup } from "@/components/rule-builder";
import { LOGICAL_COLORS } from "@/components/rule-builder/rule-tree";
import type {
  PickBanCondition,
  PickBanConditionContext,
  PickBanKind,
  PickBanLeafSpec,
  PickBanRulesCatalog,
} from "@/types/tournament.types";

import type { CatalogueItem } from "../ItemToggles";
import { ParamFields } from "./ParamFields";
import { describeCondition } from "./describeCondition";

// @xyflow/react and its stylesheet only matter once the editor dialog opens,
// so the canvas is a client-only chunk (same split as the public achievement page).
const RuleBuilder = dynamic(
  () => import("@/components/rule-builder").then((m) => m.RuleBuilder),
  { ssr: false, loading: () => <GraphCanvasSkeleton heightClass="h-125" /> }
);

export function ConditionField({
  label,
  description,
  value,
  context,
  kind,
  catalog,
  catalogue,
  /** Only a step with a target may use `target_role_match`. */
  hasTarget,
  disabled,
  onClose,
  onChange,
}: Readonly<{
  label: string;
  description: string;
  value: PickBanCondition;
  context: PickBanConditionContext;
  kind: PickBanKind;
  catalog: PickBanRulesCatalog | undefined;
  catalogue: CatalogueItem[];
  hasTarget?: boolean;
  disabled?: boolean;
  onClose?: () => void;
  onChange: (next: PickBanCondition) => void;
}>) {
  const t = useTranslations("pickBan.rules");
  const [open, setOpen] = useState(false);

  const leaves = useMemo(
    () =>
      (catalog?.leaves ?? []).filter(
        (leaf) =>
          leaf.contexts.includes(context) &&
          leaf.kinds.includes(kind) &&
          (hasTarget === true || !leaf.requires_target)
      ),
    [catalog, context, kind, hasTarget]
  );
  const groups = useMemo(() => catalog?.groups?.[kind] ?? [], [catalog, kind]);

  const leafLabel = useCallback(
    (type: string | undefined) => {
      if (!type) return t("leafUnknown");
      const key = `leaf.${type}` as "leaf.map_index";
      return t.has(key) ? t(key) : type;
    },
    [t]
  );

  const summarize = useCallback(
    (type: string, params: Record<string, unknown>) =>
      describeCondition({ type, params }, t, context, kind, catalogue),
    [t, context, kind, catalogue]
  );

  const specByType = useMemo(() => {
    const table: Record<string, PickBanLeafSpec> = {};
    for (const leaf of leaves) table[leaf.type] = leaf;
    return table;
  }, [leaves]);

  const renderLeafFields = useCallback(
    ({ leafType, params, setParam, controlName }: RuleLeafFieldsProps) => (
      <ParamFields
        specs={leafType == null ? [] : specByType[leafType]?.params ?? []}
        params={params}
        setParam={setParam}
        controlName={controlName}
        kind={kind}
        groups={groups}
        catalogue={catalogue}
        disabled={disabled}
      />
    ),
    [specByType, kind, groups, catalogue, disabled]
  );

  const palette = useMemo<RulePaletteGroup[]>(
    () => [
      {
        label: t("builder.logicGroup"),
        items: [
          { type: "logical", logicalOp: "AND", label: "AND", color: LOGICAL_COLORS.AND },
          { type: "logical", logicalOp: "OR", label: "OR", color: LOGICAL_COLORS.OR },
          { type: "logical", logicalOp: "NOT", label: "NOT", color: LOGICAL_COLORS.NOT },
        ],
      },
      {
        label: t("builder.leafGroup"),
        items: leaves.map((leaf) => ({
          type: "leaf" as const,
          leafType: leaf.type,
          label: leafLabel(leaf.type),
        })),
      },
    ],
    [leaves, leafLabel, t]
  );

  const labels = useMemo(
    () => ({
      outlineTitle: t("builder.outlineTitle"),
      outlineGroup: (path: string, op: string) => t("builder.outlineGroup", { path, op }),
      groupName: (path: string) => t("builder.groupName", { path }),
      operatorLabel: (group: string) => t("builder.operatorLabel", { group }),
      addLeaf: t("builder.addLeaf"),
      addLeafLabel: (group: string) => t("builder.addLeafLabel", { group }),
      addGroup: t("builder.addGroup"),
      addGroupLabel: (group: string) => t("builder.addGroupLabel", { group }),
      deleteGroupLabel: (group: string) => t("builder.deleteGroupLabel", { group }),
      deleteLeafLabel: (leaf: string, path: string) =>
        t("builder.deleteLeafLabel", { leaf, path }),
      leafTypeLabel: (path: string) => t("builder.leafTypeLabel", { path }),
      leafFieldLabel: (field: string, leaf: string, path: string) =>
        t("builder.leafFieldLabel", { field, leaf, path }),
    }),
    [t]
  );

  const summary = describeCondition(value, t, context, kind, catalogue);

  return (
    <>
      {!onClose && <Button
        type="button"
        variant="dashed"
        size="sm"
        className="max-w-full gap-1.5"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Filter aria-hidden className="size-3.5 shrink-0" />
        <span className="text-muted-foreground">{label}</span>
        <span className="truncate">{summary}</span>
      </Button>}

      <Dialog open={onClose ? true : open} onOpenChange={(next) => onClose ? !next && onClose() : setOpen(next)}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-2">
            {leaves.length === 0 ? (
              <span className="text-caption text-muted-foreground">{t("builder.noLeaves")}</span>
            ) : null}
            <div className="flex-1" />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => onChange({})}
            >
              <RotateCcw aria-hidden className="me-2 size-3.5" />
              {t("clearCondition")}
            </Button>
          </div>

          <RuleBuilder
            value={value}
            readOnly={disabled}
            onChange={(tree) => onChange(tree as PickBanCondition)}
            leafOptions={leaves.map((leaf) => ({ value: leaf.type, label: leafLabel(leaf.type) }))}
            defaultLeafType={leaves[0]?.type ?? "item_group"}
            palette={palette}
            renderLeafFields={renderLeafFields}
            labelForLeaf={leafLabel}
            summarizeLeaf={summarize}
            labels={labels}
            heightClass="h-125"
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
