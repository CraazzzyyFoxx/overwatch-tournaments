import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Table2, Trash2 } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { balanceFigures, type BalanceFigures } from "@/components/balancer/balance-figures";
import type { BalanceVariant } from "@/components/balancer/workspace-helpers";
import { useFormatter } from "@/lib/datetime/client";
import { cn } from "@/lib/utils";

const FIGURES = ["deviation", "spread", "offRole", "collisions", "benched"] as const satisfies readonly (keyof BalanceFigures)[];

type VariantSelectorProps = {
  variants: BalanceVariant[];
  activeVariantId: string | null;
  onSelectVariant: (id: string) => void;
  onDeleteVariant: (id: string) => void;
};

/** A variant's name from where it came from: in full, and as short as a segment has room for. */
function useVariantName(): (variant: BalanceVariant) => { full: string; short: string } {
  const t = useTranslations("balancerTool.page.variant");
  return ({ label, labelSource }) => {
    switch (labelSource?.kind) {
      case "saved":
        return { full: t("saved", { id: String(labelSource.id) }), short: t("savedShort") };
      case "generated":
        return { full: t("generated", { index: labelSource.index }), short: String(labelSource.index) };
      case "imported":
        return { full: t("imported", { fileName: labelSource.fileName }), short: t("importedShort") };
      default:
        return { full: label, short: label };
    }
  };
}

/**
 * Which balance is on screen. Every variant is one press away in one 32px row, and "Compare" sets them side by side
 * in a table; as cards they took the height of a team and showed two and a half at a time on a laptop. A lone balance
 * has nothing to switch to, so it is only named.
 */
export function VariantSelector({
  variants,
  activeVariantId,
  onSelectVariant,
  onDeleteVariant
}: Readonly<VariantSelectorProps>) {
  const t = useTranslations("balancerTool.page.variantSelector");
  const nameOf = useVariantName();
  const [comparing, setComparing] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);

  // Picked in the table, or the first of a new run, the variant may stand past the strip's edge.
  useEffect(() => {
    stripRef.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeVariantId]);

  if (variants.length === 0) return null;
  if (variants.length === 1) {
    const { full } = nameOf(variants[0]);
    return (
      <h2 className="min-w-0 flex-1 basis-40 truncate text-ui font-semibold" title={full}>
        {full}
      </h2>
    );
  }

  const active = variants.find((variant) => variant.id === activeVariantId);
  return (
    <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
      {active ? <h2 className="sr-only">{nameOf(active).full}</h2> : null}
      <ToggleGroup
        ref={stripRef}
        size="sm"
        aria-label={t("label")}
        value={activeVariantId ?? undefined}
        onValueChange={onSelectVariant}
        className="scroll-more min-w-0 overflow-x-auto"
      >
        {variants.map((variant) => {
          const { full, short } = nameOf(variant);
          return (
            <ToggleGroupItem key={variant.id} value={variant.id} aria-label={full} title={full} className="shrink-0 tabular-nums">
              {short}
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
      <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => setComparing(true)}>
        <Table2 aria-hidden />
        {t("compare")}
      </Button>

      <Dialog open={comparing} onOpenChange={setComparing}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("allTitle")}</DialogTitle>
            <DialogDescription>{t("allDescription")}</DialogDescription>
          </DialogHeader>
          <VariantTable
            variants={variants}
            activeVariantId={activeVariantId}
            onSelectVariant={(id) => {
              onSelectVariant(id);
              setComparing(false);
            }}
            onDeleteVariant={(id) => {
              // The strip and its dialog go with the second variant: left open, it would be back on the next run.
              if (variants.length === 2) setComparing(false);
              onDeleteVariant(id);
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The variants as rows, the best figure of each column marked. A press anywhere on a row opens its balance. */
function VariantTable({
  variants,
  activeVariantId,
  onSelectVariant,
  onDeleteVariant
}: Readonly<VariantSelectorProps>) {
  const t = useTranslations("balancerTool.page.variantSelector");
  const format = useFormatter();
  const nameOf = useVariantName();
  const rows = variants.map((variant) => ({ variant, figures: balanceFigures(variant.payload) }));
  // The least of each column, unless every variant has it: then it tells nobody apart.
  const best = Object.fromEntries(
    FIGURES.map((key) => {
      const values = rows.flatMap(({ figures }) => figures[key] ?? []);
      const least = Math.min(...values);
      return [key, values.some((value) => value > least) ? least : null];
    })
  );

  return (
    <Table wrapperClassName="max-h-[60vh]">
      <TableHeader>
        <TableRow>
          <TableHead>{t("columns.variant")}</TableHead>
          {FIGURES.map((key) => (
            <TableHead key={key} className="text-right">
              {t(`columns.${key}`)}
            </TableHead>
          ))}
          <TableHead className="w-10">
            <span className="sr-only">{t("delete")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ variant, figures }) => {
          const { full } = nameOf(variant);
          return (
            <TableRow
              key={variant.id}
              aria-current={variant.id === activeVariantId ? "true" : undefined}
              className="cursor-pointer"
              onClick={() => onSelectVariant(variant.id)}
            >
              <TableCell>
                {/* The row's keyboard way in: its press bubbles to the row. */}
                <Button type="button" variant="link" size="inline" className="text-[color:var(--aqt-fg)]">
                  {full}
                </Button>
              </TableCell>
              {FIGURES.map((key) => {
                const value = figures[key];
                return (
                  <TableCell
                    key={key}
                    className={cn("text-right tabular-nums", value !== null && value === best[key] && ["font-semibold", TONE_TEXT.success])}
                  >
                    {value === null ? null : format.number(value, { maximumFractionDigits: 1, useGrouping: false })}
                  </TableCell>
                );
              })}
              <TableCell className="py-0 text-right">
                <Button
                  type="button"
                  variant="ghost-destructive"
                  size="icon-xs"
                  title={t("delete")}
                  aria-label={t("deleteNamed", { label: full })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDeleteVariant(variant.id);
                  }}
                >
                  <Trash2 aria-hidden />
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
