"use client";

import { ArrowDown, ArrowUp, ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { TableHead } from "@craazzzyyfoxx/admin-kit/ui/table";
import { cn } from "@/lib/utils";

import { StatColumnDef, StatKey } from "./stat-columns";

interface StatColumnHeaderProps {
  def: StatColumnDef;
  options: StatColumnDef[];
  /** True when this column drives the single shared row order of the table. */
  isActive: boolean;
  sortDir: "asc" | "desc";
  onSort: () => void;
  onSelect: (key: StatKey) => void;
}

/**
 * One `<th>` of the hero leaderboard: a sort button whose visible label is its
 * accessible name (state lives in the `aria-sort` this cell carries), plus an
 * icon-only picker that swaps which stat the column shows. The column that
 * orders the board is in the accent, wider for its bars, and the only stat a
 * window under `xl` has room for: the toolbar swaps it there.
 */
const StatColumnHeader = ({
  def,
  options,
  isActive,
  sortDir,
  onSort,
  onSelect,
}: StatColumnHeaderProps) => {
  const t = useTranslations();
  const label = t(def.labelKey);
  const SortIcon = sortDir === "asc" ? ArrowUp : ArrowDown;

  return (
    <TableHead
      scope="col"
      aria-sort={isActive ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
      className={cn("px-3 font-normal", isActive ? "w-32 sm:w-56 xl:w-[22%]" : "w-28 max-xl:hidden")}
    >
      <div className={cn("flex items-center gap-0.5", isActive ? "max-sm:justify-end" : "justify-end")}>
        <Button
          type="button"
          variant="ghost"
          size="label"
          onClick={onSort}
          title={def.ascending ? t("users.heroesCompare.table.lowerIsBetter") : undefined}
          className={cn(
            "min-w-0 shrink whitespace-normal text-right",
            isActive
              ? "text-[color:var(--aqt-teal)] hover:text-[color:var(--aqt-teal)]"
              : "text-[color:var(--aqt-fg-muted)] hover:text-[color:var(--aqt-fg)]"
          )}
        >
          <span className="text-balance">{label}</span>
          {isActive ? <SortIcon aria-hidden /> : null}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("users.heroesCompare.table.selectStat", { stat: label })}
              className="-mr-1.5 text-[color:var(--aqt-fg-faint)] hover:text-[color:var(--aqt-fg)] max-xl:hidden"
            >
              <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-[340px] w-52 overflow-y-auto">
            <DropdownMenuRadioGroup value={def.key} onValueChange={onSelect}>
              {options.map((opt) => (
                <DropdownMenuRadioItem key={opt.key} value={opt.key} className="cursor-pointer">
                  {t(opt.labelKey)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </TableHead>
  );
};

export default StatColumnHeader;
