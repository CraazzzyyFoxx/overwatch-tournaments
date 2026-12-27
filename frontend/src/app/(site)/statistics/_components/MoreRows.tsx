import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";

import { disclosureChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";

/** The tail of a card's list, folded under how many rows it holds. */
export function MoreRows({ count, children }: Readonly<{ count: number; children: ReactNode }>) {
  const t = useTranslations("statistics");
  return (
    <details className="group/disclosure border-t border-[color:var(--aqt-overlay-border)]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-center gap-1.5 px-3.5 text-caption font-medium text-[color:var(--aqt-fg-muted)] transition-colors hover:bg-[color:var(--aqt-overlay-2)] hover:text-[color:var(--aqt-fg)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)] [&::-webkit-details-marker]:hidden">
        {t("more", { count })}
        <ChevronDown aria-hidden className={disclosureChevronClass} />
      </summary>
      {children}
    </details>
  );
}
