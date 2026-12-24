"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CopyPlus } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Combobox, ComboboxMeta } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { CommandGroup, CommandItem } from "@craazzzyyfoxx/admin-kit/ui/command";
import { useFormatter } from "@/lib/datetime/client";
import type { PickBanRulesSource } from "@/types/tournament.types";

/** The other tournaments of the workspace whose rules and maps can be taken over. */
export function CopyRules({
  sources,
  pending,
  onCopy
}: Readonly<{
  sources: readonly PickBanRulesSource[];
  pending: boolean;
  onCopy: (source: PickBanRulesSource) => void;
}>) {
  const t = useTranslations("pickBan.admin.copy");
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  if (sources.length === 0) return null;

  return (
    <Combobox
      align="end"
      open={open}
      onOpenChange={setOpen}
      searchPlaceholder={t("search")}
      emptyMessage={t("nothing")}
      trigger={
        <Button type="button" variant="outline" size="sm" loading={pending}>
          <CopyPlus aria-hidden />
          {t("action")}
        </Button>
      }
    >
      <CommandGroup>
        {sources.map((source) => (
          <CommandItem
            key={source.tournament_id}
            value={`${source.name} ${source.tournament_id}`}
            onSelect={() => {
              setOpen(false);
              onCopy(source);
            }}
          >
            {/* Whole names: a series of tournaments differs only by the number at the end. */}
            <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
              {source.name}
              {source.start_date == null ? null : (
                <ComboboxMeta>
                  {format.dateTime(new Date(source.start_date), { dateStyle: "medium" })}
                </ComboboxMeta>
              )}
            </span>
          </CommandItem>
        ))}
      </CommandGroup>
    </Combobox>
  );
}
