"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import type { GlossaryTerm } from "@/disciplines/overwatch/analytics/analytics-glossary";

/**
 * The explainer beside a metric: hover, focus or a tap shows its glossary entry.
 * `-my-2` keeps the 28px hit box from growing the line it sits on.
 */
export default function InfoDot({ term }: Readonly<{ term: GlossaryTerm }>) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const label = t(`analytics.glossary.${term}.label`);

  return (
    <TooltipProvider>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            // A tap has no hover or focus to open the tooltip, so the click does (and skips Radix's own close).
            onClick={(event) => {
              event.preventDefault();
              setOpen(true);
            }}
            className="-my-2 align-middle"
          >
            <Info aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent collisionPadding={16}>
          <p className="font-semibold">{label}</p>
          <p className="text-[color:var(--aqt-fg-muted)]">{t(`analytics.glossary.${term}.plain`)}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
