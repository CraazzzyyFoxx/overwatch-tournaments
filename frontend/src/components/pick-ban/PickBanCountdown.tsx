"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

interface PickBanCountdownProps {
  /** Epoch-ms deadline of the current turn. */
  deadline: number;
  totalSeconds: number;
  /** `stage`: the room's one big clock, with the time left as a line along the bottom of the card it stands in. */
  size?: "bar" | "stage";
}

/** What a turn's clock shows: the time left, the share of it, and whether it ran out. */
function useCountdown(deadline: number, totalSeconds: number) {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const initialId = window.setTimeout(() => setNow(Date.now()), 0);
    const intervalId = window.setInterval(() => setNow(Date.now()), 250);
    return () => {
      window.clearTimeout(initialId);
      window.clearInterval(intervalId);
    };
  }, [deadline]);

  const ms = now == null ? null : Math.max(0, deadline - now);
  const seconds = ms == null ? null : Math.ceil(ms / 1000);
  return {
    text:
      seconds == null
        ? "--:--"
        : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
    share: ms == null || totalSeconds <= 0 ? 0 : Math.min(1, ms / (totalSeconds * 1000)),
    urgent: seconds != null && seconds <= 10,
    expired: ms === 0
  };
}

/** The clock of the step in play. */
export function PickBanCountdown({
  deadline,
  totalSeconds,
  size = "bar"
}: Readonly<PickBanCountdownProps>) {
  const t = useTranslations("pickBan.room");
  const clock = useCountdown(deadline, totalSeconds);
  const color = clock.expired || clock.urgent ? "var(--aqt-amber)" : "var(--aqt-teal)";

  return (
    <>
      <span
        role="timer"
        aria-label={clock.expired ? t("timer.expired") : t("timer.label")}
        className={cn(
          "shrink-0 font-display font-bold tabular-nums",
          size === "stage" ? "text-display leading-none tracking-tight" : "text-title",
          clock.urgent && "animate-pulse motion-reduce:animate-none"
        )}
        style={{ color }}
      >
        {clock.text}
      </span>
      {size === "stage" ? (
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-[color:var(--aqt-overlay-3)]">
          <span
            className="block h-full transition-[width] duration-200 ease-linear motion-reduce:transition-none"
            style={{ width: `${clock.share * 100}%`, background: color }}
          />
        </span>
      ) : null}
    </>
  );
}
