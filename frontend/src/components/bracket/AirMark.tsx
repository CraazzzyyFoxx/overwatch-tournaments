import { useTranslations } from "next-intl";

import type { AirState } from "@/hooks/cast/useTournamentCast";
import { cn } from "@/lib/utils";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

/** "on air" / "next on air" beside a match: text, with the live dot only for the match being shown. */
export function AirMark({ state, className }: Readonly<{ state: AirState; className?: string }>) {
  const label = useTranslations("bracket")(state);
  return (
    <span
      data-air-mark={state}
      title={label}
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 text-label font-medium",
        state === "onAir" ? "text-[color:var(--aqt-status-live)]" : "text-[color:var(--aqt-fg-muted)]",
        className
      )}
    >
      {state === "onAir" ? <StatusDot pulse className="size-[7px]" /> : null}
      <span className="truncate">{label}</span>
    </span>
  );
}
