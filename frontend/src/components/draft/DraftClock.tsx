"use client";

import { useTranslations } from "next-intl";

import { usePickCountdown } from "@/hooks/usePickCountdown";
import { isUrgent } from "@/lib/draft/logic";
import type { DraftPick } from "@/types/draft.types";

/** The pick clock of the control page. At zero it waits for the server event that will commit the autopick. */
export function DraftClock({ pick, paused }: Readonly<{ pick: DraftPick | null; paused: boolean }>) {
  const t = useTranslations("draft.clock");
  const { ms } = usePickCountdown(pick, paused);

  if (paused) {
    return (
      <span className="tabular-nums text-[color:var(--aqt-amber)]">
        {ms == null ? t("pauseCompact") : `${Math.ceil(ms / 1000)}s`}
      </span>
    );
  }
  if (ms == null) return <span className="tabular-nums text-[color:var(--aqt-fg-muted)]">—</span>;
  if (ms <= 0) return <span className="tabular-nums text-[color:var(--aqt-rose-text)]">{t("autoCompact")}</span>;
  const className = isUrgent(ms)
    ? "tabular-nums text-[color:var(--aqt-rose-text)] animate-pulse motion-reduce:animate-none"
    : "tabular-nums text-[color:var(--aqt-teal)]";
  return <span className={className}>{Math.ceil(ms / 1000)}s</span>;
}
