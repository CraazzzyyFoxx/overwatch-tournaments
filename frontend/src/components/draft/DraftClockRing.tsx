"use client";

import { useTranslations } from "next-intl";

import { formatClock, usePickCountdown } from "@/hooks/usePickCountdown";
import { isUrgent } from "@/lib/draft/logic";
import { cn } from "@/lib/utils";
import type { DraftPick } from "@/types/draft.types";

interface DraftClockRingProps {
  pick: DraftPick | null;
  paused: boolean;
  totalSeconds: number;
  /**
   * Once the main clock expired (`pick.overtime_started_at`), `clock_expires_at`
   * holds the OVERTIME deadline, so the arc is measured against this instead.
   */
  overtimeSeconds?: number;
  /** Arc and digits while the clock runs normally; urgency, overtime and pause override it. */
  color?: string;
  /** `md`: 88px standalone ring; `sm`: the 52px ring of the clock strip. */
  size?: "md" | "sm";
  /**
   * Whether this ring announces its 30/10/5s thresholds. The strip's ring turns
   * it off for viewers the clock does not concern — only the team on the clock
   * needs to hear it count down.
   */
  announce?: boolean;
}

/** Seconds at which the clock announces itself. A 250ms live region is unusable. */
const ANNOUNCE_AT = [30, 10, 5];

/** The pick clock as every face draws it: digits, the share of time left, the colour of the moment, and what is said aloud. */
export function useClockFace({
  pick,
  paused,
  totalSeconds,
  overtimeSeconds = 0,
  color = "var(--aqt-teal)",
  announce = true
}: Readonly<Omit<DraftClockRingProps, "size">>) {
  const t = useTranslations();
  // `ms` stays null for the first render, so SSR and hydration agree on "—".
  const { ms, overtime, text } = usePickCountdown(pick, paused);
  const seconds = ms == null ? null : Math.ceil(ms / 1000);
  // No pick on the clock at all (before the start): the full pick time reads as "this is how long a pick gets", not
  // as a timed-out empty arc. Derived from props only, so SSR and hydration render the same thing.
  const idle = pick == null;
  // In overtime the share measures the grace period, not the pick time it already
  // spent — against `pick_time_seconds` a 15s overtime would render as a sliver.
  const total = overtime ? overtimeSeconds : totalSeconds;
  const urgent = ms != null && isUrgent(ms);
  return {
    text: idle && totalSeconds > 0 ? formatClock(totalSeconds * 1000, false) : (text ?? "—"),
    frac: idle ? 1 : ms == null || total <= 0 ? 0 : Math.min(1, ms / (total * 1000)),
    overtime,
    urgent,
    // Colour, not only the pulse: under prefers-reduced-motion the animation is
    // suppressed, so motion alone would leave no urgency cue at all.
    tone: paused ? "var(--aqt-amber)" : overtime || urgent ? "var(--aqt-live)" : color,
    label: paused
      ? t("draft.clock.paused")
      : seconds == null
        ? t("draft.clock.idle")
        : overtime
          ? `${t("draft.clock.overtime")} · ${t("draft.clock.remaining", { seconds })}`
          : t("draft.clock.remaining", { seconds }),
    // Derived, not stateful: the text only exists while `seconds` sits on a
    // threshold, and React skips identical text writes, so the live region gets
    // exactly one announcement per threshold instead of one every 250ms tick.
    announcement:
      announce && !paused && seconds != null && ANNOUNCE_AT.includes(seconds)
        ? t("draft.clock.remaining", { seconds })
        : "",
    // Its own region: the text flips exactly when the phase does, so screen readers hear "overtime" once
    // per flip instead of after every 30/10/5s tick of the threshold region.
    phase: overtime ? t("draft.clock.overtime") : ""
  };
}

/** The clock's two live regions: a threshold passed, overtime begun. */
export function ClockAnnouncements({
  announcement,
  phase
}: Readonly<{ announcement: string; phase: string }>) {
  return (
    <>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
      <span className="sr-only" aria-live="polite">
        {phase}
      </span>
    </>
  );
}

const GEOMETRY = {
  md: { size: 88, stroke: 6 },
  sm: { size: 52, stroke: 3.5 }
} as const;
export function DraftClockRing({
  pick,
  paused,
  totalSeconds,
  overtimeSeconds = 0,
  color = "var(--aqt-teal)",
  size = "md",
  announce = true
}: Readonly<DraftClockRingProps>) {
  const t = useTranslations();
  const face = useClockFace({ pick, paused, totalSeconds, overtimeSeconds, color, announce });
  const { size: box, stroke } = GEOMETRY[size];
  const radius = (box - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  // 52px holds no word: the small ring stays digits; amber and the label say "paused".
  const digits = paused && size === "md" ? t("draft.clock.pauseCompact") : face.text;

  return (
    <div className="relative grid shrink-0 place-items-center" style={{ width: box, height: box }}>
      <svg width={box} height={box} className="-rotate-90" aria-hidden>
        <circle
          cx={box / 2}
          cy={box / 2}
          r={radius}
          fill="none"
          stroke="var(--aqt-border-2)"
          strokeWidth={stroke}
        />
        <circle
          cx={box / 2}
          cy={box / 2}
          r={radius}
          fill="none"
          stroke={face.tone}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - face.frac)}
          className="transition-[stroke-dashoffset] duration-200 motion-reduce:transition-none"
        />
      </svg>
      <span
        role="timer"
        aria-label={face.label}
        className={cn(
          "absolute flex flex-col items-center font-semibold tabular-nums",
          size === "md" ? "font-onest text-title" : "text-body font-bold",
          face.urgent && "animate-pulse motion-reduce:animate-none"
        )}
        style={{ color: face.tone }}
      >
        {digits}
        {face.overtime && !paused && size === "md" && (
          <span className="text-label font-bold">{t("draft.clock.overtime")}</span>
        )}
      </span>
      <ClockAnnouncements announcement={face.announcement} phase={face.phase} />
    </div>
  );
}
