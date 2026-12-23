import { cn } from "@/lib/utils";
import type { TimelineSide } from "./timeline";

// Literal class strings, so Tailwind sees them.
export const SEAT_TEXT: Record<TimelineSide, string> = {
  home: "text-[color:var(--aqt-teal)]",
  away: "text-[color:var(--aqt-rose)]"
};
export const FAINT_TEXT = "text-[color:var(--aqt-fg-faint)]";
export const MUTED_TEXT = "text-[color:var(--aqt-fg-muted)]";

export const formatClock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** A small score ("3 : 2", "1 – 5"): tabular, with room around the separator. */
export function Pair({
  home,
  away,
  sep,
  homeClass,
  awayClass
}: Readonly<{
  home: number | string;
  away: number | string;
  sep: string;
  homeClass?: string;
  awayClass?: string;
}>) {
  return (
    <span className="aqt-tnum inline-flex items-baseline gap-[0.35em] whitespace-nowrap">
      <span className={cn("min-w-[1ch] text-center", homeClass)}>{home}</span>
      <span className={FAINT_TEXT}>{sep}</span>
      <span className={cn("min-w-[1ch] text-center", awayClass)}>{away}</span>
    </span>
  );
}
