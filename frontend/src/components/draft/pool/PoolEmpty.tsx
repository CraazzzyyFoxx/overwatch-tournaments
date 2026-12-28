"use client";

import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

export function PoolEmpty({
  kind,
  onReset
}: Readonly<{ kind: "filtered" | "shortlist" | "none"; onReset: () => void }>) {
  const t = useTranslations("draftRedesign");
  return (
    <div className="px-5 py-14 text-center">
      <p className="text-ui font-semibold">{t(`pool.empty.${kind}Title`)}</p>
      <p className="mt-1.5 text-body text-[color:var(--aqt-fg-muted)]">{t(`pool.empty.${kind}Text`)}</p>
      {kind === "filtered" && (
        <Button type="button" variant="outline" className="mt-4 min-h-10" onClick={onReset}>
          {t("resetFilters")}
        </Button>
      )}
    </div>
  );
}
