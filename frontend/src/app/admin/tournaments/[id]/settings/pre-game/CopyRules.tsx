"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CopyPlus } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Combobox } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { TournamentOptions } from "@/components/admin/tournaments/TournamentOptions";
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
      <TournamentOptions
        tournaments={sources.map((source) => ({ ...source, id: source.tournament_id }))}
        onSelect={(id) => {
          setOpen(false);
          onCopy(sources.find((source) => source.tournament_id === id)!);
        }}
      />
    </Combobox>
  );
}
